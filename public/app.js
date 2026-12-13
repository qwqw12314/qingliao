// 轻聊 前端 — 单文件应用
'use strict';
const $ = s => document.querySelector(s);
const S = {
  token: localStorage.getItem('ql_token') || null,
  me: null,
  friends: [],
  groups: [],
  online: new Set(),
  users: new Map(),       // uid -> user pub
  conv: null,             // {id, kind:'dm'|'group', title, peer?}
  msgs: [],
  unread: JSON.parse(localStorage.getItem('ql_unread') || '{}'),
  sent: new Set(),
  ws: null,
  payEnabled: null,       // 是否设置支付密码
  call: null,
};
const dmKey = (a, b) => a < b ? `u:${a}:${b}` : `u:${b}:${a}`;
const fileUrl = id => `/files/${id}?token=${encodeURIComponent(S.token)}`;
const av = (u, big) => {
  const el = document.createElement('div');
  el.className = 'avatar' + (big ? ' big' : '');
  if (u.isAI) el.textContent = '🤖';
  else if (u.avatar) el.innerHTML = `<img src="${fileUrl(u.avatar)}" alt="">`;
  else el.textContent = (u.nickname || '👤').slice(0, 1);
  return el;
};

// ---------- 日志上报 ----------
function reportLog(level, msg, extra) {
  try {
    const payload = {
      level: level || 'info',
      msg: String(msg || '').slice(0, 2000),
      extra: extra || {},
      ua: navigator.userAgent,
      url: location.href,
      time: Date.now(),
      user: S.me ? S.me.username : null,
    };
    fetch('/api/log', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + (S.token || '') },
      body: JSON.stringify(payload),
      keepalive: true,
    }).catch(() => {});
  } catch (e) {}
}
window.addEventListener('error', e => {
  reportLog('error', (e.message || 'window error') + ' @ ' + (e.filename || '') + ':' + (e.lineno || 0), { stack: (e.error && e.error.stack) ? e.error.stack.slice(0, 1000) : '' });
});
window.addEventListener('unhandledrejection', e => {
  let m = 'unhandledrejection';
  try { m = String(e.reason && e.reason.message ? e.reason.message : e.reason); } catch (e2) {}
  reportLog('promise', m, {});
});

// ---------- 网络 ----------
async function api(path, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  if (S.token) headers.Authorization = 'Bearer ' + S.token;
  if (opts.body !== undefined && typeof opts.body === 'string') headers['Content-Type'] = 'application/json';
  let r;
  try {
    r = await fetch(path, { ...opts, headers });
  } catch (e) {
    reportLog('network', '请求失败 ' + path + ': ' + e.message, {});
    throw e;
  }
  if (r.status === 401) { doLogout(); throw new Error('登录已失效'); }
  let j = {};
  try { j = await r.json(); } catch {}
  if (!r.ok) {
    reportLog('api-error', '接口 ' + path + ' 返回 ' + r.status + ': ' + (j.error || ''), {});
    throw new Error(j.error || `HTTP ${r.status}`);
  }
  return j;
}
const get = p => api(p);
const post = (p, b) => api(p, { method: 'POST', body: JSON.stringify(b) });

// ---------- 服务器状态 ----------
let serverOnline = null;
function setServerStatus(on) {
  serverOnline = on;
  const loginDot = document.querySelector('#srvStatus .sdot');
  const loginText = document.getElementById('srvText');
  const topDot = document.getElementById('srvDot');
  const cls = on === null ? '' : (on ? ' on' : ' off');
  if (loginDot) loginDot.className = 'sdot' + cls;
  if (topDot) topDot.className = 'sdot sdot-top' + cls;
  if (loginText) loginText.textContent = on === null ? '服务器检测中…' : (on ? '服务器在线' : '服务器离线');
  if (topDot) topDot.title = on === null ? '检测中' : (on ? '服务器在线' : '服务器离线');
}
async function checkHealth() {
  try {
    const r = await fetch('/api/health', { cache: 'no-store' });
    if (r.ok) { setServerStatus(true); return; }
  } catch {}
  setServerStatus(false);
}
setInterval(checkHealth, 10000);

function noteUsers(arr) { for (const u of arr || []) if (u?.id != null) S.users.set(u.id, u); }
const uname = id => S.users.get(+id)?.nickname || '用户' + id;

// ---------- 界面切换 ----------
function show(id) {
  for (const s of document.querySelectorAll('.screen')) s.hidden = s.id !== id;
  if (id === 's-main') refreshMain();
}

// ---------- 认证 ----------
$('#authTabs').onclick = e => {
  const t = e.target.dataset?.t; if (!t) return;
  document.querySelectorAll('#authTabs .tab').forEach(b => b.classList.toggle('on', b.dataset.t === t));
  $('#f-login').hidden = t !== 'login';
  $('#f-reg').hidden = t !== 'reg';
  $('#authErr').textContent = '';
};
$('#f-login').onsubmit = async e => {
  e.preventDefault(); $('#authErr').textContent = '';
  try {
    const j = await post('/api/login', { username: $('#li-user').value, password: $('#li-pass').value });
    S.token = j.token; localStorage.setItem('ql_token', j.token);
    S.me = j.user; noteUsers([j.user]);
    await enter();
  } catch (err) { $('#authErr').textContent = err.message; }
};
$('#f-reg').onsubmit = async e => {
  e.preventDefault(); $('#authErr').textContent = '';
  try {
    const j = await post('/api/register', {
      username: $('#rg-user').value, nickname: $('#rg-nick').value, password: $('#rg-pass').value,
    });
    S.token = j.token; localStorage.setItem('ql_token', j.token);
    S.me = j.user; noteUsers([j.user]);
    await enter();
  } catch (err) { $('#authErr').textContent = err.message; }
};
async function enter() {
  reportLog('login', '登录成功 user=' + (S.me ? S.me.username : '?'));
  get('/api/paypass/status').then(j => { S.payEnabled = j.enabled; }).catch(() => {});
  connectWS();
  show('s-main');
}
function doLogout() {
  S.token = null; localStorage.removeItem('ql_token'); localStorage.removeItem('ql_unread');
  S.me = null; S.conv = null;
  S.ws?.close(); S.ws = null;
  show('s-auth');
}

// ---------- WebSocket ----------
function connectWS() {
  if (!S.token) return;
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  S.ws = new WebSocket(`${proto}://${location.host}/ws?token=${encodeURIComponent(S.token)}`);
  S.ws.onopen = () => setServerStatus(true);
  S.ws.onmessage = e => handleWS(JSON.parse(e.data));
  S.ws.onclose = () => { setServerStatus(false); if (S.token) setTimeout(connectWS, 2000); };
  S.ws.onerror = () => setServerStatus(false);
}
function relay(to, data) { if (S.ws?.readyState === 1) S.ws.send(JSON.stringify({ t: 'relay', to, data })); }

function handleWS(m) {
  if (m.t === 'hello') { S.online = new Set(m.online.filter(x => x !== m.me)); return; }
  if (m.t === 'presence') {
    if (m.on) S.online.add(m.uid); else S.online.delete(m.uid);
    if (!$('#s-main').hidden && !$('#page-contacts').hidden) renderContacts();
    return;
  }
  if (m.t === 'group-updated') { if (!$('#s-main').hidden) refreshMain(); return; }
  if (m.t === 'msg') { onIncoming(m.msg); return; }
  if (m.t === 'relay') { onRelay(m.from, m.data); return; }
}
function onIncoming(msg) {
  if (S.sent.has(msg.id)) return;
  if (S.conv?.id === msg.conv) {
    S.msgs.push(msg); appendMsgEl(msg);
    scrollBottom();
  } else {
    S.unread[msg.conv] = (S.unread[msg.conv] || 0) + 1;
    persistUnread();
    if (!$('#s-main').hidden) refreshMain();
  }
}
function persistUnread() { localStorage.setItem('ql_unread', JSON.stringify(S.unread)); }

// ---------- 主列表 ----------
async function refreshMain() {
  try {
    const [f, g, o] = await Promise.all([get('/api/friends'), get('/api/groups'), get('/api/online')]);
    S.friends = f.friends; S.groups = g.groups;
    noteUsers([...S.friends, ...o.users]);
    for (const gr of S.groups) noteUsers(gr.members);
    S.online = new Set(o.users.map(u => u.id));
    renderChat();
  } catch (e) { console.error(e); }
}
function lastPreview(last) {
  if (!last) return null;
  const who = last.senderName ? (last.sender === S.me?.id ? '我' : last.senderName) + '：' : '';
  if (last.type === 'text') return who + last.text;
  return who + (last.type === 'image' ? '[图片]' : '[文件] ' + (last.file?.name || ''));
}
function fmtTime(ts) {
  const d = new Date(ts), n = new Date();
  const hm = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  if (d.toDateString() === n.toDateString()) return hm;
  return `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
}
function renderChat() {
  const box = $('#listChat'); box.innerHTML = '';
  const items = [];
  for (const g of S.groups) {
    const cid = g.id;
    const a = document.createElement('div'); a.className = 'avatar'; a.textContent = '👥';
    items.push({
      key: cid, kind: 'group', id: cid, name: g.name,
      sub: lastPreview(g.last) || `👥 ${g.members.length} 人`, ts: g.last?.ts || 0,
      unread: S.unread[cid] || 0, avatarEl: a,
    });
  }
  for (const f of S.friends) {
    const c = dmKey(S.me.id, f.id);
    const a = av(f);
    const d = document.createElement('span'); d.className = 'dot ' + (f.online ? '' : 'off');
    a.append(d);
    items.push({ kind: 'dm', id: c, name: f.nickname, sub: lastPreview(f.last) || '开始聊天吧', ts: f.last?.ts || 0, unread: S.unread[c] || 0, avatarEl: a, peer: f });
  }
  items.sort((a, b) => (b.ts || 0) - (a.ts || 0));
  if (!items.length) { box.innerHTML = '<div class="sec">还没有会话，点右下角 ＋ 开始</div>'; return; }
  for (const it of items) {
    const row = document.createElement('div'); row.className = 'row-item';
    const mid = document.createElement('div'); mid.className = 'ri-mid';
    const nm = document.createElement('div'); nm.className = 'ri-name'; nm.textContent = it.name;
    const ls = document.createElement('div'); ls.className = 'ri-last'; ls.textContent = it.sub;
    mid.append(nm, ls);
    const right = document.createElement('div'); right.className = 'ri-right';
    const tm = document.createElement('span'); tm.textContent = it.ts ? fmtTime(it.ts) : '';
    right.append(tm);
    if (it.unread) { const b = document.createElement('span'); b.className = 'badge'; b.textContent = it.unread; right.append(b); }
    row.append(it.avatarEl, mid, right);
    row.onclick = () => openConv(it);
    box.append(row);
  }
}
function renderContacts() {
  const box = $('#listContacts'); box.innerHTML = '';
  if (S.groups.length) {
    const gsec = document.createElement('div'); gsec.className = 'sec'; gsec.textContent = '群聊';
    box.append(gsec);
    for (const g of S.groups) {
      const row = document.createElement('div'); row.className = 'row-item';
      const a = document.createElement('div'); a.className = 'avatar'; a.textContent = '👥';
      const mid = document.createElement('div'); mid.className = 'ri-mid';
      mid.innerHTML = `<div class="ri-name"></div><div class="ri-last">${g.members.length} 人</div>`;
      mid.querySelector('.ri-name').textContent = g.name;
      row.append(a, mid);
      row.onclick = () => openConv({ kind: 'group', id: g.id, name: g.name, title: g.name, group: g });
      box.append(row);
    }
  }
  const fsec = document.createElement('div'); fsec.className = 'sec'; fsec.textContent = '好友';
  box.append(fsec);
  if (!S.friends.length) { box.append(Object.assign(document.createElement('div'), { className: 'sec', textContent: '还没有好友，点右上角＋添加' })); return; }
  for (const f of S.friends) {
    const row = document.createElement('div'); row.className = 'row-item';
    const a = av(f);
    const d = document.createElement('span'); d.className = 'dot ' + (f.online ? '' : 'off'); a.append(d);
    const mid = document.createElement('div'); mid.className = 'ri-mid';
    mid.innerHTML = `<div class="ri-name"></div><div class="ri-last">${f.online ? '在线' : '离线'}</div>`;
    mid.querySelector('.ri-name').textContent = f.nickname;
    row.append(a, mid);
    row.onclick = () => openDM(f);
    box.append(row);
  }
}
function renderMe() {
  const box = $('#mePage'); box.innerHTML = '';
  const me = S.me;
  const isAdmin = me.isAdmin === true;
  const balText = me.balance === -1 ? '∞ 无限' : ((me.balance || 0) + ' 元');
  const head = document.createElement('div'); head.className = 'me-head';
  const a = av(me); a.style.cssText = 'width:60px;height:60px;font-size:26px';
  const info = document.createElement('div'); info.className = 'me-info';
  info.innerHTML = `<div class="ri-name" style="font-size:18px"></div><div class="ri-last">@${escapeHtml(me.username)}</div><div class="me-balance">💰 ${balText}</div>`;
  info.querySelector('.ri-name').textContent = me.nickname;
  head.append(a, info);
  box.append(head);
  const ppRow = document.createElement('div'); ppRow.className = 'me-item';
  ppRow.innerHTML = `<span class="me-ico">🔐</span><span class="me-label">支付密码</span><span class="me-arrow pp-status">查询中…</span>`;
  ppRow.onclick = () => payPassModal();
  box.append(ppRow);
  get('/api/paypass/status').then(j => { ppRow.querySelector('.pp-status').textContent = j.enabled ? '已设置 ›' : '未设置 ›'; }).catch(() => { ppRow.querySelector('.pp-status').textContent = '›'; });
  const items = [
    { icon: '💳', label: '我的收款码', fn: () => showQrModal() },
    { icon: '📷', label: '扫一扫', fn: () => scanQrModal() },
    { icon: '✍️', label: '发动态', fn: () => composeModal() },
    { icon: '✨', label: '界面外观（液态玻璃）', fn: () => askLiquidGlass(() => renderMe()) },
    { icon: '👤', label: '个人设置', fn: () => profileModal() },
  ];
  if (isAdmin) items.splice(0, 0, { icon: '👑', label: '管理员发钱', fn: () => profileModal() });
  for (const it of items) {
    const row = document.createElement('div'); row.className = 'me-item';
    row.innerHTML = `<span class="me-ico">${it.icon}</span><span class="me-label">${it.label}</span><span class="me-arrow">›</span>`;
    row.onclick = it.fn;
    box.append(row);
  }
  const logout = document.createElement('div'); logout.className = 'me-item';
  logout.innerHTML = `<span class="me-ico">🚪</span><span class="me-label">退出登录</span><span class="me-arrow">›</span>`;
  logout.onclick = () => doLogout();
  box.append(logout);
}
function openDM(user) {
  noteUsers([user]);
  openConv({ kind: 'dm', id: dmKey(S.me.id, user.id), title: user.nickname, peer: user });
}
async function openConv(it) {
  S.conv = {
    id: it.id, kind: it.kind, title: it.name || it.title, peer: it.peer || null,
    group: it.kind === 'group' ? S.groups.find(g => g.id === it.id) : null,
  };
  if (S.conv.kind === 'dm' && !S.conv.title) S.conv.title = S.conv.peer?.nickname || uname(S.conv.id.split(':').find(x => +x !== S.me.id));
  S.unread[it.id] = 0; persistUnread();
  show('s-chat');
  renderChatHead();
  const msgsEl = $('#msgs');
  msgsEl.innerHTML = ''; delete msgsEl.dataset.lastday;
  S.msgs = [];
  try {
    const j = await get(`/api/messages/${encodeURIComponent(it.id)}?limit=50`);
    S.msgs = j.messages;
    for (const msg of j.messages) appendMsgEl(msg, true);
    scrollBottom(true);
  } catch (e) {
    reportLog('conv-error', '打开会话失败 conv=' + it.id + ' kind=' + it.kind + ' err=' + e.message, {});
    $('#msgs').innerHTML = `<div class="sec">加载失败：${e.message}</div>`;
  }
  refreshMain();
}
function renderChatHead() {
  $('#chatTitle').textContent = S.conv.title;
  const acts = $('#chatActions'); acts.innerHTML = '';
  if (S.conv.kind === 'dm' && S.conv.peer) {
    const bt = document.createElement('button'); bt.textContent = '💰'; bt.title = '转账'; bt.onclick = () => transferModal();
    const br = document.createElement('button'); br.textContent = '🧧'; br.title = '发红包'; br.onclick = () => redpacketModal();
    const b1 = document.createElement('button'); b1.textContent = '📞'; b1.title = '语音通话'; b1.onclick = () => startCall(S.conv.peer, 'audio');
    const b2 = document.createElement('button'); b2.textContent = '📹'; b2.title = '视频通话'; b2.onclick = () => startCall(S.conv.peer, 'video');
    acts.append(bt, br, b1, b2);
  } else if (S.conv.kind === 'group') {
    const br = document.createElement('button'); br.textContent = '🧧'; br.title = '发红包'; br.onclick = () => redpacketModal();
    const b = document.createElement('button'); b.textContent = '👥'; b.title = '群管理'; b.onclick = () => groupModal();
    acts.append(br, b);
  }
}

// ---------- 消息 ----------
function appendMsgEl(msg, initial) {
  const box = $('#msgs');
  const d = new Date(msg.ts);
  if (!box.dataset.lastday || box.dataset.lastday !== d.toDateString()) {
    const sep = document.createElement('div'); sep.className = 'day';
    sep.textContent = d.toDateString() === new Date().toDateString() ? '今天' : `${d.getMonth() + 1}月${d.getDate()}日`;
    box.append(sep); box.dataset.lastday = d.toDateString();
  }
  const wrap = document.createElement('div');
  wrap.className = 'm ' + (msg.sender === S.me?.id ? 'me' : '');
  if (msg.sender !== S.me?.id && S.conv.kind === 'group' && !initial) {
    const who = document.createElement('div'); who.className = 'who'; who.textContent = msg.senderName;
    wrap.append(who);
  }
  let body;
  if (msg.type === 'text') {
    body = document.createElement('div'); body.className = 'bub'; body.textContent = msg.text;
  } else if (msg.type === 'image') {
    body = document.createElement('a'); body.className = 'fichip'; body.href = fileUrl(msg.file.id); body.target = '_blank';
    body.innerHTML = `<img class="img" src="${fileUrl(msg.file.id)}" alt="" loading="lazy">`;
  } else if (msg.type === 'audio') {
    body = document.createElement('div'); body.className = 'bub';
    body.innerHTML = `<button class="play-audio" data-url="${fileUrl(msg.file.id)}">🔊 语音消息</button>`;
  } else if (msg.type === 'transfer') {
    let d = {}; try { d = JSON.parse(msg.text || '{}'); } catch {}
    body = document.createElement('div'); body.className = 'bub transfer-bub';
    body.innerHTML = `<div class="transfer-card">💰 转账 <b>${d.amount || 0} 元</b>${d.note ? '<div class="tr-note">' + escapeHtml(d.note) + '</div>' : ''}</div>`;
  } else if (msg.type === 'redpacket') {
    let d = {}; try { d = JSON.parse(msg.text || '{}'); } catch {}
    body = document.createElement('div'); body.className = 'bub redpacket-bub';
    body.innerHTML = `<button class="redpacket-card" data-rid="${d.redpacketId || ''}">🧧 ${escapeHtml(d.senderName || '')} 的红包</button>`;
  } else {
    body = document.createElement('a'); body.className = 'fichip'; body.href = fileUrl(msg.file.id);
    body.setAttribute('download', msg.file?.name || 'file');
    const ic = document.createElement('span'); ic.className = 'ic'; ic.textContent = '📄';
    const fn = document.createElement('span'); fn.className = 'fn'; fn.textContent = msg.file?.name || '文件';
    const sz = document.createElement('span'); sz.className = 'sz'; sz.textContent = fmtSize(msg.file?.size || 0);
    body.append(ic, fn, sz);
  }
  wrap.append(body);
  const ts = document.createElement('div'); ts.className = 'ts'; ts.textContent = fmtTime(msg.ts);
  wrap.append(ts);
  box.append(wrap);
}
function scrollBottom(instant) {
  const m = $('#msgs');
  requestAnimationFrame(() => m.scrollTo({ top: m.scrollHeight, behavior: instant ? 'auto' : 'smooth' }));
}
// 语音播放 & 抢红包
$('#msgs').addEventListener('click', e => {
  const playBtn = e.target.closest('.play-audio');
  if (playBtn) {
    const audio = new Audio(playBtn.dataset.url);
    playBtn.textContent = '🔊 播放中…';
    audio.onended = audio.onerror = () => { playBtn.textContent = '🔊 语音消息'; };
    audio.play().catch(() => { playBtn.textContent = '🔊 语音消息'; });
    return;
  }
  const rpBtn = e.target.closest('.redpacket-card');
  if (rpBtn) {
    post('/api/redpacket/grab', { redpacketId: rpBtn.dataset.rid })
      .then(j => { alert(`🎉 抢到 ${j.amount} 元！`); refreshMe(); })
      .catch(err => alert(err.message));
  }
});
function fmtSize(n) {
  if (n < 1024) return n + ' B';
  if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
  return (n / 1048576).toFixed(1) + ' MB';
}
function sendText() {
  const t = $('#msgInput').value.trim();
  if (!t || !S.conv) return;
  $('#msgInput').value = '';
  const msgId = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  post('/api/messages/send', { conv: S.conv.id, type: 'text', text: t, _id: msgId })
    .then(j => { S.sent.add(j.msg.id); onIncoming(j.msg); })
    .catch(e => alert('发送失败：' + e.message));
}
$('#btnSend').onclick = sendText;
$('#msgInput').onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) sendText(); };
$('#filePick').onchange = async e => {
  const f = e.target.files?.[0]; e.target.value = '';
  if (!f) return;
  try {
    const r = await fetch(`/api/files?name=${encodeURIComponent(f.name)}`, {
      method: 'POST', headers: { Authorization: 'Bearer ' + S.token, 'Content-Type': f.type || 'application/octet-stream' }, body: f,
    });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || String(r.status));
    const type = (j.mime || '').startsWith('image/') ? 'image' : 'file';
    const mj = await post('/api/messages/send', { conv: S.conv.id, type, fileId: j.id });
    S.sent.add(mj.msg.id); onIncoming(mj.msg);
  } catch (err) { alert('上传失败：' + err.message); }
};
// 表情
const EMOJIS = ['😀','😂','🥲','😍','🤔','😎','🥺','😭','😅','🙂','😉','🤗','🙄','😤','🤡','👻','💀','👍','👎','👏','🙏','💪','🤝','👀','❤️','🔥','✨','🎉','💯','☕','🍜','🎂','⚽','🌙','☀️','🍀','🎵'];
const epan = $('#emojiPanel');
for (const em of EMOJIS) {
  const b = document.createElement('button'); b.textContent = em;
  b.onclick = () => { $('#msgInput').value += em; $('#msgInput').focus(); };
  epan.append(b);
}
$('#btnEmoji').onclick = () => epan.hidden = !epan.hidden;
$('#btnAttach').onclick = () => $('#filePick').click();
// 语音
let mediaRecorder = null, audioChunks = [], isRecording = false;
async function startRecording() {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    mediaRecorder = new MediaRecorder(stream);
    audioChunks = [];
    mediaRecorder.ondataavailable = e => { if (e.data.size > 0) audioChunks.push(e.data); };
    mediaRecorder.onstop = async () => {
      const blob = new Blob(audioChunks, { type: mediaRecorder.mimeType || 'audio/webm' });
      stream.getTracks().forEach(t => t.stop());
      if (blob.size > 0) await sendAudio(blob);
    };
    mediaRecorder.start();
    isRecording = true;
    $('#btnVoice').textContent = '🔴';
    $('#btnVoice').style.background = 'rgba(229,72,77,.2)';
  } catch (e) { alert('无法录音：' + e.message + '（需要麦克风权限）'); }
}
function stopRecording() {
  if (mediaRecorder && isRecording) {
    mediaRecorder.stop();
    isRecording = false;
    $('#btnVoice').textContent = '🎤';
    $('#btnVoice').style.background = '';
  }
}
async function sendAudio(blob) {
  try {
    const r = await fetch('/api/files?name=语音.webm', {
      method: 'POST', headers: { Authorization: 'Bearer ' + S.token, 'Content-Type': blob.type || 'audio/webm' }, body: blob,
    });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || '上传失败');
    const mj = await post('/api/messages/send', { conv: S.conv.id, type: 'audio', fileId: j.id });
    S.sent.add(mj.msg.id); onIncoming(mj.msg);
  } catch (e) { alert('发送语音失败：' + e.message); }
}
$('#btnVoice').onclick = () => { isRecording ? stopRecording() : startRecording(); };
$('#chatBack').onclick = () => { show('s-main'); S.conv = null; };

// ---------- 主界面按钮 ----------
$('#btnAddFriend').onclick = () => addFriendModal();
function moveTabSlider() {
  if (typeof tabDragging !== 'undefined' && tabDragging) return; // 拖动中由 touchmove 控制滑块
  const items = [...document.querySelectorAll('.tabbar .tbitem')];
  const idx = items.findIndex(b => b.classList.contains('on'));
  const slider = document.querySelector('.tab-slider');
  if (slider && idx >= 0) slider.style.transform = `translateX(${idx * 100}%)`;
}
function switchTab(t) {
  document.querySelectorAll('.tabbar .tbitem').forEach(b => b.classList.toggle('on', b.dataset.t === t));
  moveTabSlider();
  $('#page-chat').hidden = t !== 'chat';
  $('#page-contacts').hidden = t !== 'contacts';
  $('#page-discover').hidden = t !== 'discover';
  $('#page-me').hidden = t !== 'me';
  $('#mainTitle').textContent = { chat: '微信', contacts: '通讯录', discover: '发现', me: '我' }[t] || '微信';
  if (t === 'chat') refreshMain();
  if (t === 'contacts') renderContacts();
  if (t === 'discover') renderMoments();
  if (t === 'me') renderMe();
}
document.querySelector('.tabbar').onclick = e => {
  if (tabDragMoved) { tabDragMoved = false; return; }
  const btn = e.target.closest('.tbitem');
  if (btn) switchTab(btn.dataset.t);
};

// ---- 滑块拖动切换页面（iOS 风格）----
let tabDragging = false, tabDragMoved = false, tabDragStartX = 0, tabDragCurX = 0, tabDragStartIdx = 0;
document.querySelector('.tabbar').onclick = e => {
  if (tabDragMoved) { tabDragMoved = false; return; }
  const btn = e.target.closest('.tbitem');
  if (btn) switchTab(btn.dataset.t);
};
function tabIndexFromX(x) {
  const bar = document.querySelector('.tabbar');
  const items = [...bar.querySelectorAll('.tbitem')];
  let best = 0, bestD = Infinity;
  items.forEach((it, i) => { const r = it.getBoundingClientRect(); const d = Math.abs(x - (r.left + r.width / 2)); if (d < bestD) { bestD = d; best = i; } });
  return best;
}
function initTabDrag() {
  const bar = document.querySelector('.tabbar');
  const slider = document.querySelector('.tab-slider');
  const barRect = () => bar.getBoundingClientRect();
  const setSliderPx = px => { slider.style.transition = 'none'; slider.style.transform = `translateX(${px}px)`; };
  const releaseSlider = () => { slider.style.transition = ''; };

  bar.addEventListener('touchstart', e => {
    const touch = e.touches[0];
    tabDragging = true; tabDragMoved = false;
    tabDragStartX = touch.clientX; tabDragCurX = touch.clientX;
    const items = [...bar.querySelectorAll('.tbitem')];
    tabDragStartIdx = items.findIndex(b => b.classList.contains('on'));
    if (tabDragStartIdx < 0) tabDragStartIdx = 0;
  }, { passive: true });

  bar.addEventListener('touchmove', e => {
    if (!tabDragging) return;
    e.preventDefault();
    tabDragMoved = true;
    const touch = e.touches[0];
    tabDragCurX = touch.clientX;
    const r = barRect();
    const slotW = (r.width - 10) / 4;
    // 滑块相对初始位置的像素偏移，限制在两端之间
    let offset = tabDragCurX - tabDragStartX;
    const basePx = 5 + tabDragStartIdx * slotW;
    let px = basePx + offset;
    px = Math.max(5, Math.min(5 + 3 * slotW, px));
    setSliderPx(px);
    // 实时切换页面
    const idx = tabIndexFromX(tabDragCurX);
    const items = [...bar.querySelectorAll('.tbitem')];
    const target = items[idx];
    if (target && !target.classList.contains('on')) switchTab(target.dataset.t);
  }, { passive: false });

  const endDrag = () => {
    if (!tabDragging) return;
    tabDragging = false;
    releaseSlider();
    const idx = tabIndexFromX(tabDragCurX);
    const items = [...bar.querySelectorAll('.tbitem')];
    if (items[idx]) switchTab(items[idx].dataset.t);
    moveTabSlider();
    if (tabDragMoved) setTimeout(() => { tabDragMoved = false; }, 50);
  };
  bar.addEventListener('touchend', endDrag);
  bar.addEventListener('touchcancel', endDrag);
}
addEventListener('DOMContentLoaded', initTabDrag);

// ---------- 朋友圈 ----------
async function renderMoments() {
  const box = $('#listMoments');
  try {
    const j = await get('/api/posts');
    box.innerHTML = '';
    const compose = document.createElement('button');
    compose.className = 'moment-compose';
    compose.textContent = '✍️ 发动态';
    compose.onclick = () => composeModal();
    box.append(compose);
    if (!j.posts.length) box.append(Object.assign(document.createElement('div'), { className: 'sec', textContent: '还没有动态，发一条吧' }));
    for (const p of j.posts) box.append(postEl(p));
  } catch (e) { box.innerHTML = '<div class="sec">加载失败</div>'; }
}
function postEl(post) {
  const el = document.createElement('div'); el.className = 'moment';
  const head = document.createElement('div'); head.className = 'moment-head';
  const av = document.createElement('div'); av.className = 'avatar';
  if (post.avatar) av.innerHTML = `<img src="${fileUrl(post.avatar)}">`; else av.textContent = (post.userName || '?').slice(0, 1);
  const info = document.createElement('div'); info.className = 'moment-info';
  info.innerHTML = `<div class="ri-name">${escapeHtml(post.userName)}</div><div class="ri-last">${fmtTime(post.created)}</div>`;
  head.append(av, info);
  el.append(head);
  if (post.text) { const t = document.createElement('div'); t.className = 'moment-text'; t.textContent = post.text; el.append(t); }
  if (post.images && post.images.length) {
    const imgs = document.createElement('div'); imgs.className = 'moment-imgs';
    for (const img of post.images) { const a = document.createElement('a'); a.href = fileUrl(img); a.target = '_blank'; a.innerHTML = `<img src="${fileUrl(img)}" loading="lazy">`; imgs.append(a); }
    el.append(imgs);
  }
  const actions = document.createElement('div'); actions.className = 'moment-actions';
  const likeBtn = document.createElement('button'); likeBtn.textContent = (post.liked ? '❤️' : '🤍') + ' ' + post.likes;
  likeBtn.onclick = async () => {
    reportLog('debug', '点赞按钮点击 postId=' + post.id);
    try { const j = await api('/api/posts/like', { method: 'POST', body: JSON.stringify({ postId: post.id }) }); post.liked = j.liked; post.likes = j.likes; likeBtn.textContent = (j.liked ? '❤️' : '🤍') + ' ' + j.likes; }
    catch (e) { reportLog('error', '点赞失败: ' + e.message, {}); alert('点赞失败：' + e.message); }
  };
  const cmBtn = document.createElement('button'); cmBtn.textContent = '💬 ' + (post.comments ? post.comments.length : 0);
  const cmBox = document.createElement('div'); cmBox.className = 'moment-comment-box';
  cmBox.innerHTML = `<input type="text" class="cm-inline" placeholder="写评论…" autocomplete="off"><button class="cm-send">发送</button>`;
  const cmInput = cmBox.querySelector('.cm-inline');
  const cmSend = cmBox.querySelector('.cm-send');
  cmSend.onclick = async () => {
    const text = cmInput.value.trim();
    reportLog('debug', '评论发送点击 postId=' + post.id + ' text=' + text);
    if (!text) { alert('评论不能为空'); return; }
    try { await api('/api/posts/comment', { method: 'POST', body: JSON.stringify({ postId: post.id, text }) }); renderMoments(); }
    catch (e) { reportLog('error', '评论失败: ' + e.message, {}); alert('评论失败：' + e.message); }
  };
  cmInput.onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) cmSend.click(); };
  cmBtn.onclick = () => { const show = cmBox.style.display !== 'flex'; cmBox.style.display = show ? 'flex' : 'none'; if (show) cmInput.focus(); };
  actions.append(likeBtn, cmBtn);
  el.append(actions);
  el.append(cmBox);
  if (post.comments && post.comments.length) {
    const cs = document.createElement('div'); cs.className = 'moment-comments';
    for (const c of post.comments) { const line = document.createElement('div'); line.className = 'moment-comment'; line.textContent = c.userName + '：' + c.text; cs.append(line); }
    el.append(cs);
  }
  return el;
}
function composeModal() {
  const c = openModal(`<h3>发动态</h3>
    <textarea id="mo-text" placeholder="说点什么…" style="width:100%;background:var(--panel2);border:1px solid var(--line);border-radius:10px;color:var(--text);padding:10px;min-height:80px;resize:vertical;font:inherit"></textarea>
    <input type="file" id="mo-images" accept="image/*" multiple hidden>
    <div class="sec" style="padding:4px 0"><label class="ghost" id="mo-pick" style="display:inline-block;padding:6px 10px;font-size:13px">📷 添加图片</label></div>
    <div id="mo-preview" style="display:flex;gap:6px;flex-wrap:wrap"></div>`);
  const picked = [];
  $('#mo-pick').onclick = () => $('#mo-images').click();
  $('#mo-images').onchange = async e => {
    for (const f of [...e.target.files]) {
      try {
        const r = await fetch('/api/files?name=' + encodeURIComponent(f.name), { method: 'POST', headers: { Authorization: 'Bearer ' + S.token, 'Content-Type': f.type || 'image/jpeg' }, body: f });
        const j = await r.json(); if (!r.ok) continue;
        picked.push(j.id);
        const img = document.createElement('img'); img.src = fileUrl(j.id); img.style.cssText = 'width:56px;height:56px;object-fit:cover;border-radius:8px';
        $('#mo-preview').append(img);
      } catch (e) {}
    }
  };
  const [row, ok] = btnsRow('发布', true);
  c.append(row);
  ok.onclick = async () => {
    const text = $('#mo-text').value.trim();
    if (!text && !picked.length) { alert('写点什么或加张图'); return; }
    try { await post('/api/posts/create', { text, images: picked }); closeModal(); renderMoments(); } catch (e) { alert(e.message); }
  };
}
function commentModal(post) {
  const c = openModal(`<h3>评论</h3><input type="text" id="cm-text" placeholder="写评论…" autocomplete="off">`);
  const [row, ok] = btnsRow('发送', true);
  c.append(row);
  setTimeout(() => { const t = $('#cm-text'); if (t) t.focus(); }, 100);
  ok.onclick = async () => {
    const text = $('#cm-text').value.trim();
    if (!text) { alert('评论不能为空'); return; }
    try { await api('/api/posts/comment', { method: 'POST', body: JSON.stringify({ postId: post.id, text }) }); closeModal(); renderMoments(); } catch (e) { alert('评论失败：' + e.message); }
  };
}

// ---------- 收款码 & 扫码 ----------
function showQrModal() {
  const me = S.me;
  const c = openModal(`<h3>我的收款码</h3>
    <div style="text-align:center">
      <div id="qr-box" style="display:inline-block;background:#fff;padding:10px;border-radius:10px"></div>
      <div class="ri-last" style="margin-top:8px">转账给 @${escapeHtml(me.username)}</div>
    </div>`);
  const [row, ok] = btnsRow('关闭', false);
  c.append(row);
  const payload = 'qlpay:' + me.username;
  const box = $('#qr-box');
  if (typeof QRCode !== 'undefined') {
    try {
      if (typeof QRCode.toCanvas === 'function') {
        QRCode.toCanvas(payload, { width: 180, margin: 1 }, (err, canvas) => { if (!err) box.append(canvas); else box.innerHTML = '<div class="sec">二维码生成失败</div>'; });
      } else {
        // qrcodejs（本地库）：new QRCode(el, {text, width, height, colorDark, colorLight})
        new QRCode(box, { text: payload, width: 180, height: 180, colorDark: '#111', colorLight: '#fff', correctLevel: QRCode.CorrectLevel ? QRCode.CorrectLevel.M : undefined });
      }
    } catch (e) { box.innerHTML = '<div class="sec">二维码生成失败：' + escapeHtml(e.message) + '</div>'; }
  } else {
    box.innerHTML = '<div class="sec">二维码库加载失败，请让对方直接输入用户名 @' + escapeHtml(me.username) + ' 转账</div>';
  }
}
let scanStream = null;
async function scanQrModal() {
  const c = openModal(`<h3>扫一扫</h3><div style="text-align:center"><video id="scan-video" autoplay playsinline muted style="width:100%;max-height:300px;border-radius:10px;background:#000"></video><div id="scan-result" class="sec" style="padding:10px;text-align:center">对准收款码…</div></div>`);
  const [row, ok] = btnsRow('取消', false);
  c.append(row);
  let stopped = false;
  const stopStream = () => { stopped = true; if (scanStream) { scanStream.getTracks().forEach(t => t.stop()); scanStream = null; } };
  ok.onclick = () => { stopStream(); closeModal(); };
  try {
    scanStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
    const video = $('#scan-video');
    video.srcObject = scanStream;
    await video.play();
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    const tick = () => {
      if (stopped) return;
      if (video.videoWidth) {
        canvas.width = video.videoWidth; canvas.height = video.videoHeight;
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
        if (typeof jsQR !== 'undefined') {
          try {
            const code = jsQR(img.data, img.width, img.height);
            if (code && code.data && code.data.indexOf('qlpay:') === 0) {
              const username = code.data.slice(6);
              stopStream(); closeModal(); payByUsername(username);
              return;
            }
          } catch (e) {}
        }
      }
      requestAnimationFrame(tick);
    };
    tick();
  } catch (e) {
    $('#scan-result').textContent = '无法打开摄像头：' + e.message;
  }
}
function payPassField() {
  return S.payEnabled ? '<input type="password" id="pay-pass" placeholder="支付密码（6位）" inputmode="numeric" maxlength="6" style="letter-spacing:4px">' : '';
}
function payPassValue() { const el = $('#pay-pass'); return el ? el.value.trim() : ''; }

function payPassModal() {
  const isSet = S.payEnabled === true;
  const c = openModal(`<h3>${isSet ? '修改支付密码' : '设置支付密码'}</h3>
    <div class="sec" style="padding:2px 0">${isSet ? '设置后，转账、发红包、扫码付款都需要输入支付密码。' : '设置 6 位数字支付密码，保护你的钱包安全。'}</div>
    ${isSet ? '<input type="password" id="pp-old" placeholder="原支付密码" inputmode="numeric" maxlength="6">' : ''}
    <input type="password" id="pp-new" placeholder="新支付密码（6位数字）" inputmode="numeric" maxlength="6">
    <input type="password" id="pp-new2" placeholder="确认新密码" inputmode="numeric" maxlength="6">`);
  const [row, ok] = btnsRow('确 定', true);
  c.append(row);
  ok.onclick = async () => {
    const np = $('#pp-new').value.trim(), np2 = $('#pp-new2').value.trim(), old = isSet ? ($('#pp-old') ? $('#pp-old').value.trim() : '') : '';
    if (!/^\d{6}$/.test(np)) { alert('新密码需 6 位数字'); return; }
    if (np !== np2) { alert('两次输入的密码不一致'); return; }
    try {
      await post('/api/paypass/set', { oldPass: old, newPass: np });
      S.payEnabled = true;
      closeModal(); renderMe(); alert('支付密码设置成功');
    } catch (e) { alert(e.message); }
  };
}

function payByUsername(username) {
  const c = openModal(`<h3>转账给 @${escapeHtml(username)}</h3>
    <input type="number" id="pay-amount" placeholder="金额（元）" inputmode="numeric">
    <input type="text" id="pay-note" placeholder="备注（可选）">
    ${payPassField()}`);
  const [row, ok] = btnsRow('转 账', true);
  c.append(row);
  ok.onclick = async () => {
    const amount = Math.floor(+$('#pay-amount').value);
    if (!amount || amount <= 0) { alert('请输入正确金额'); return; }
    try {
      const j = await post('/api/transfer/byusername', { username, amount, note: $('#pay-note').value, payPass: payPassValue() });
      closeModal(); refreshMe(); alert(`已转账 ${amount} 元给 ${j.toName || username}`);
    } catch (e) { alert(e.message); }
  };
}

// ---------- 弹窗 ----------
function openModal(html) { const c = $('#modalCard'); c.innerHTML = html; c.classList.add('liquid'); $('#modal').hidden = false; return c; }
function closeModal() { $('#modal').hidden = true; }
$('#modal').onclick = e => { if (e.target.id === 'modal') closeModal(); };
function btnsRow(okText = '确定', ghost = true) {
  const row = document.createElement('div'); row.className = 'row';
  if (ghost) { const g = document.createElement('button'); g.className = 'ghost'; g.textContent = '取消'; g.onclick = closeModal; row.append(g); }
  const ok = document.createElement('button'); ok.className = 'primary'; ok.textContent = okText; row.append(ok);
  return [row, ok];
}
function addFriendModal() {
  const c = openModal('<h3>添加好友</h3><input type="text" id="mf-u" placeholder="输入对方用户名">');
  const [row, ok] = btnsRow('添加');
  c.append(row);
  ok.onclick = async () => {
    try {
      const j = await post('/api/friends/add', { username: $('#mf-u').value.trim() });
      noteUsers([j.user]); closeModal(); refreshMain();
    } catch (e) { alert(e.message); }
  };
}
function groupModal() {
  const isGroup = S.conv?.kind === 'group' && S.conv.group;
  if (isGroup) return groupInfoModal();
  const c = openModal(`<h3>新建群组</h3><input type="text" id="ng-name" placeholder="群名称" maxlength="30"><div class="invite-list" id="ng-list"></div>`);
  const list = $('#ng-list');
  for (const f of S.friends) {
    const lb = document.createElement('label');
    lb.innerHTML = `<input type="checkbox" value="${f.id}"><span class="avatar" style="width:30px;height:30px;font-size:13px"></span>`;
    lb.querySelector('.avatar').innerHTML = f.avatar ? `<img src="${fileUrl(f.avatar)}">` : f.nickname.slice(0, 1);
    const sp = document.createElement('span'); sp.textContent = f.nickname;
    lb.append(sp); list.append(lb);
  }
  if (!S.friends.length) list.innerHTML = '<div class="sec">还没有好友，先添加好友再拉群</div>';
  const [row, ok] = btnsRow('创建'); c.append(row);
  ok.onclick = async () => {
    const sel = [...list.querySelectorAll('input:checked')].map(i => +i.value);
    try {
      await post('/api/groups/create', { name: $('#ng-name').value, memberIds: sel });
      closeModal(); refreshMain();
    } catch (e) { alert(e.message); }
  };
}
function groupInfoModal() {
  const g = S.conv.group;
  const c = openModal(`<h3>${g.name}</h3><div class="sec">成员（${g.members.length}）</div><div id="gm-list"></div>`);
  const ml = $('#gm-list');
  for (const m of g.members) {
    const r = document.createElement('div'); r.className = 'row-item';
    r.style.cursor = 'default';
    const a = av(m); const nm = document.createElement('div'); nm.className = 'ri-name';
    nm.textContent = m.nickname + (m.id === g.owner ? '（群主）' : m.id === S.me.id ? '（我）' : '');
    r.append(a, nm); ml.append(r);
  }
  const iv = document.createElement('input'); iv.type = 'text'; iv.id = 'gm-inv'; iv.placeholder = '邀请：输入用户名';
  ml.append(iv);
  const [row, ok] = btnsRow('邀请', false);
  const lv = document.createElement('button'); lv.className = 'ghost'; lv.textContent = '退出群'; lv.style.marginRight = 'auto';
  row.append(lv);
  lv.onclick = async () => {
    if (!confirm('确定退出「' + g.name + '」？')) return;
    await post('/api/groups/leave', { groupId: g.id });
    closeModal(); S.conv = null; show('s-main'); refreshMain();
  };
  c.append(row);
  ok.onclick = async () => {
    try { await post('/api/groups/invite', { groupId: g.id, userId: null, username: iv.value.trim() }); alert('已发送邀请'); iv.value = ''; }
    catch (e) { alert(e.message); }
  };
}

function refreshMe() {
  get('/api/me').then(j => { S.me = j.user; S.users.set(j.user.id, j.user); }).catch(() => {});
}
function transferModal() {
  if (S.conv.kind !== 'dm' || !S.conv.peer) return;
  const peer = S.conv.peer;
  const c = openModal(`<h3>转账给 ${escapeHtml(peer.nickname)}</h3>
    <input type="number" id="tr-amount" placeholder="金额（元）" inputmode="numeric">
    <input type="text" id="tr-note" placeholder="备注（可选）">
    ${payPassField()}
    <div class="sec" style="padding:2px 0;text-align:right"><label class="ghost" id="tr-scan" style="display:inline-block;padding:6px 10px;font-size:13px">📷 扫一扫转账</label></div>`);
  const [row, ok] = btnsRow('转 账', true);
  c.append(row);
  $('#tr-scan').onclick = () => { closeModal(); scanQrModal(); };
  ok.onclick = async () => {
    const amount = Math.floor(+$('#tr-amount').value);
    if (!amount || amount <= 0) { alert('请输入正确金额'); return; }
    try {
      await post('/api/transfer/create', { to: peer.id, amount, note: $('#tr-note').value, payPass: payPassValue() });
      closeModal(); refreshMe();
    } catch (e) { alert(e.message); }
  };
}
function redpacketModal() {
  const c = openModal(`<h3>发红包</h3>
    <input type="number" id="rp-amount" placeholder="总金额（元）" inputmode="numeric">
    <input type="number" id="rp-count" placeholder="红包个数（默认1）" inputmode="numeric">
    <div style="display:flex;gap:16px;margin:4px 0 8px;font-size:14px">
      <label><input type="radio" name="rp-type" value="random" checked> 拼手气</label>
      <label><input type="radio" name="rp-type" value="fixed"> 均分</label>
    </div>
    ${payPassField()}`);
  const [row, ok] = btnsRow('发红包', true);
  c.append(row);
  ok.onclick = async () => {
    const amount = Math.floor(+$('#rp-amount').value);
    const count = Math.floor(+$('#rp-count').value || 1);
    const type = (document.querySelector('input[name=rp-type]:checked') || {}).value || 'random';
    if (!amount || amount <= 0) { alert('请输入正确金额'); return; }
    try {
      await post('/api/redpacket/create', { conv: S.conv.id, amount, count, type, payPass: payPassValue() });
      closeModal(); refreshMe();
    } catch (e) { alert(e.message); }
  };
}

function profileModal() {
  const me = S.me;
  const isAdmin = me.isAdmin === true;
  const balText = me.balance === -1 ? '∞ 无限' : ((me.balance || 0) + ' 元');
  const c = openModal(`<h3>我的</h3>
    <div style="display:flex;gap:12px;align-items:center;margin-bottom:12px">
      <div class="avatar" id="pf-av" style="width:56px;height:56px;font-size:22px">${me.avatar ? `<img src="${fileUrl(me.avatar)}">` : '👤'}</div>
      <div style="flex:1">
        <div class="ri-name"></div>
        <div class="ri-last" id="pf-uname"></div>
        <div style="margin-top:4px;font-size:14px;color:var(--accent)">💰 余额：<span id="pf-balance">${balText}</span></div>
      </div>
    </div>
    <input type="text" id="pf-nick" value="${(me.nickname || '').replace(/"/g, '&quot;')}" placeholder="昵称">
    <input type="file" id="pf-file" accept="image/*" hidden>
    <div class="sec" style="padding:2px 0"><label class="ghost" id="pf-pick" style="display:inline-block;padding:6px 10px;font-size:13px">更换头像</label></div>
    <div class="sec" style="padding:2px 0;display:flex;gap:8px">
      <label class="ghost" id="pf-qr" style="display:inline-block;padding:6px 10px;font-size:13px">💳 我的收款码</label>
      <label class="ghost" id="pf-scan" style="display:inline-block;padding:6px 10px;font-size:13px">📷 扫一扫</label>
    </div>
    ${isAdmin ? `
    <div style="margin-top:14px;border-top:1px solid var(--line);padding-top:12px">
      <div style="font-size:15px;font-weight:600;margin-bottom:8px">💰 给用户发钱（管理员）</div>
      <input type="text" id="grant-user" placeholder="对方用户名">
      <input type="number" id="grant-amount" placeholder="金额（填负数=扣钱）">
      <button class="primary" id="grant-btn" style="width:100%;margin-top:4px">发 放</button>
    </div>` : ''}`);
  c.querySelector('.ri-name').textContent = me.nickname;
  $('#pf-uname').textContent = '@' + me.username;
  $('#pf-pick').onclick = () => $('#pf-file').click();
  $('#pf-qr').onclick = () => showQrModal();
  $('#pf-scan').onclick = () => scanQrModal();
  $('#pf-file').onchange = async e => {
    const f = e.target.files?.[0]; if (!f) return;
    try {
      const r = await fetch('/api/avatar', { method: 'POST', headers: { Authorization: 'Bearer ' + S.token, 'Content-Type': f.type }, body: f });
      const j = await r.json(); if (!r.ok) throw new Error(j.error);
      me.avatar = j.avatar;
      $('#pf-av').innerHTML = `<img src="${fileUrl(j.avatar)}">`;
      refreshMain();
    } catch (err) { alert('上传失败：' + err.message); }
  };
  if (isAdmin) {
    $('#grant-btn').onclick = async () => {
      const username = $('#grant-user').value.trim();
      const amount = $('#grant-amount').value;
      if (!username || amount === '') { alert('请填写用户名和金额'); return; }
      try {
        const j = await post('/api/admin/grant', { username, amount: +amount });
        alert(`已发放，「${username}」当前余额：${j.balance === -1 ? '∞' : j.balance + ' 元'}`);
      } catch (e) { alert(e.message); }
    };
  }
  const [row, ok] = btnsRow('保存昵称', true);
  row.prepend(Object.assign(document.createElement('button'), { className: 'ghost', textContent: '退出登录', style: { marginRight: 'auto' } }));
  row.firstChild.onclick = () => { closeModal(); doLogout(); };
  c.append(row);
  ok.onclick = async () => {
    try {
      await post('/api/profile', { nickname: $('#pf-nick').value.trim() });
      me.nickname = $('#pf-nick').value.trim() || me.username;
      S.users.set(me.id, me);
      closeModal(); refreshMain();
    } catch (e) { alert(e.message); }
  };
}

// ---------- WebRTC 通话 ----------
// STUN 帮助 NAT 穿透；TURN 在直连失败时中继媒体（Open Relay 免费 TURN）
const ICE = {
  iceServers: [
    { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
    { urls: 'stun:stun.cloudflare.com:3478' },
    { urls: 'turn:openrelay.metered.ca:80', username: 'openrelayproject', credential: 'openrelayproject' },
    { urls: 'turn:openrelay.metered.ca:443', username: 'openrelayproject', credential: 'openrelayproject' },
    { urls: 'turns:openrelay.metered.ca:443', username: 'openrelayproject', credential: 'openrelayproject' },
  ],
  iceTransportPolicy: 'all',
};
let incomingTimer = null;

function getMedia(video) {
  return navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true }, video: video ? { width: { ideal: 1280 }, height: { ideal: 720 } } : false });
}
function attachLocal() { $('#vLocal').srcObject = S.call.local; }
function attachRemote() { if (S.call?.remote) $('#vRemote').srcObject = S.call.remote; }
function setCallStatus(t) { $('#callStatus').textContent = t; }
function showCallUI(media) {
  $('#callName').textContent = S.call.peerName;
  $('#vRemote').classList.toggle('hidden', media !== 'video');
  $('#vLocal').classList.toggle('hidden', media !== 'video');
  $('#btnCam').style.display = media === 'video' ? '' : 'none';
  $('#btnMute').classList.remove('on'); $('#btnCam').classList.remove('on');
  $('#s-call').hidden = false;
}
async function startCall(peer, media) {
  if (S.call) return;
  S.call = { peer: peer.id, peerName: peer.nickname, media, role: 'caller', pc: null, local: null, remote: null };
  try {
    S.call.local = await getMedia(media === 'video');
    attachLocal();
    const pc = S.call.pc = new RTCPeerConnection(ICE);
    S.call.local.getTracks().forEach(t => pc.addTrack(t, S.call.local));
    pc.onicecandidate = e => { if (e.candidate) relay(S.call.peer, { kind: 'ice', cand: e.candidate }); };
    pc.ontrack = e => { S.call.remote = e.streams[0]; attachRemote(); setCallStatus('通话中'); };
    pc.onconnectionstatechange = () => { if (['failed', 'closed'].includes(pc.connectionState)) hangup(); };
    showCallUI(media);
    setCallStatus('呼叫中…');
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    relay(S.call.peer, { kind: 'call', media });
    relay(S.call.peer, { kind: 'sdp', sdp: offer });
  } catch (e) {
    hangup(false);
    alert('无法开启通话：' + e.message + '（需要麦克风/摄像头权限）');
  }
}
async function onRelay(from, d) {
  const c = S.call;
  if (d.kind === 'call') {
    if (c) { relay(from, { kind: 'busy' }); return; }
    S.call = { peer: from, peerName: uname(from), media: d.media, role: 'callee', pc: null, local: null, remote: null };
    $('#inName').textContent = S.call.peerName;
    $('#inAvatar').textContent = S.call.media === 'video' ? '📹' : '📞';
    $('#inKind').textContent = S.call.media === 'video' ? '视频通话邀请' : '语音通话邀请';
    $('#incoming').hidden = false;
    clearTimeout(incomingTimer);
    incomingTimer = setTimeout(() => { relay(from, { kind: 'reject' }); $('#incoming').hidden = true; S.call = null; }, 30000);
    return;
  }
  if (!c) return;
  if (from !== c.peer && c.role === 'callee') return;
  if (d.kind === 'busy' || d.kind === 'reject') {
    setCallStatus(d.kind === 'busy' ? '对方正忙' : '对方已拒绝');
    setTimeout(() => hangup(false), 900); return;
  }
  if (d.kind === 'hangup') { setCallStatus('通话结束'); setTimeout(() => hangup(false), 600); return; }
  if (d.kind === 'sdp' && c.role === 'callee') {
    if (!c.accepted) { c.pendingOffer = d.sdp; return; } // 未接听前先存着
    await processCalleeSdp(d.sdp);
    return;
  }
  if (d.kind === 'sdp' && c.role === 'caller') {
    try { await c.pc.setRemoteDescription(d.sdp); flushIce(c.pc); } catch (e) { console.error(e); }
    return;
  }
  if (d.kind === 'ice') {
    if (c.pc) {
      if (c.pc.remoteDescription) c.pc.addIceCandidate(d.cand).catch(() => {});
      else (c.pc.__iceq = c.pc.__iceq || []).push(d.cand);
    } else (c.iceq = c.iceq || []).push(d.cand);
    return;
  }
}
function flushIce(pc) {
  for (const cand of pc.__iceq || []) pc.addIceCandidate(cand).catch(() => {});
  pc.__iceq = [];
}
async function processCalleeSdp(sdp) {
  const c = S.call; if (!c || c.role !== 'callee') return;
  try {
    if (!c.pc) {
      c.local = await getMedia(c.media === 'video');
      attachLocal();
      c.pc = new RTCPeerConnection(ICE);
      c.local.getTracks().forEach(t => c.pc.addTrack(t, c.local));
      c.pc.onicecandidate = e => { if (e.candidate) relay(c.peer, { kind: 'ice', cand: e.candidate }); };
      c.pc.ontrack = e => { c.remote = e.streams[0]; attachRemote(); setCallStatus('通话中'); };
      c.pc.onconnectionstatechange = () => { if (['failed', 'closed'].includes(c.pc.connectionState)) hangup(); };
      c.pc.__iceq = (c.iceq || []).concat(c.pc.__iceq || []);
      c.iceq = [];
    }
    await c.pc.setRemoteDescription(sdp);
    flushIce(c.pc);
    if (sdp.type === 'offer') {
      const ans = await c.pc.createAnswer();
      await c.pc.setLocalDescription(ans);
      relay(c.peer, { kind: 'sdp', sdp: ans });
      $('#incoming').hidden = true; clearTimeout(incomingTimer);
      showCallUI(c.media); setCallStatus('通话中');
    }
  } catch (e) { console.error(e); hangup(false); }
}
function hangup(signal = true) {
  const c = S.call; if (!c) return;
  if (signal && c.peer) relay(c.peer, { kind: 'hangup' });
  c.local?.getTracks().forEach(t => t.stop());
  try { c.pc?.close(); } catch {}
  clearTimeout(incomingTimer);
  $('#incoming').hidden = true;
  $('#s-call').hidden = true;
  $('#vRemote').srcObject = null; $('#vLocal').srcObject = null;
  S.call = null;
}
$('#inAccept').onclick = async () => {
  const c = S.call; if (!c || c.role !== 'callee') return;
  c.accepted = true;
  $('#incoming').hidden = true; clearTimeout(incomingTimer);
  showCallUI(c.media); setCallStatus('接通中…');
  if (c.pendingOffer) { const p = c.pendingOffer; c.pendingOffer = null; await processCalleeSdp(p); }
};
$('#inReject').onclick = () => {
  const c = S.call; if (c) relay(c.peer, { kind: 'reject' });
  clearTimeout(incomingTimer); $('#incoming').hidden = true; S.call = null;
};
$('#btnHangup').onclick = () => hangup(true);
$('#btnMute').onclick = e => {
  const t = S.call?.local?.getAudioTracks()[0]; if (!t) return;
  t.enabled = !t.enabled; e.currentTarget.classList.toggle('on', !t.enabled);
  e.currentTarget.textContent = t.enabled ? '🎤' : '🔇';
};
$('#btnCam').onclick = e => {
  const t = S.call?.local?.getVideoTracks()[0]; if (!t) return;
  t.enabled = !t.enabled; e.currentTarget.classList.toggle('on', !t.enabled);
  e.currentTarget.textContent = t.enabled ? '📷' : '📷';
};

// ---------- PWA ----------
// 给关键界面套上液态玻璃（透明 + 彩虹折射 + 流动高光）
function applyLiquidGlass() {
  const sels = ['.topbar', '.inputbar', '.auth', '.me-head'];
  for (const sel of sels) document.querySelectorAll(sel).forEach(el => el.classList.add('liquid'));
  moveTabSlider();
}
addEventListener('DOMContentLoaded', applyLiquidGlass);
// 浏览器里注册 SW 做离线缓存；APK（qingliao-app UA）里则禁用并清缓存，保证总是加载最新代码
if ('serviceWorker' in navigator) {
  if (/qingliao-app/i.test(navigator.userAgent)) {
    navigator.serviceWorker.getRegistrations().then(rs => { for (const r of rs) r.unregister(); }).catch(() => {});
    if (window.caches && caches.keys) caches.keys().then(ks => { for (const k of ks) caches.delete(k); }).catch(() => {});
  } else {
    addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
  }
}

// ---------- 液态玻璃开关 ----------
function applyGlassChoice(on) {
  if (on) document.body.classList.add('glass-on');
  else document.body.classList.remove('glass-on');
}
function askLiquidGlass(callback) {
  const cur = document.body.classList.contains('glass-on');
  const c = openModal(`<h3>✨ 界面外观</h3>
    <div class="sec" style="padding:2px 0">要不要开启「液态玻璃」效果？<br>开启后界面会有透明玻璃、彩虹折射和流动高光；关闭则是简洁的普通样式。<br><span style="color:var(--accent)">当前：${cur ? '已开启液态玻璃' : '简洁模式'}</span></div>
    <div style="display:flex;gap:10px;margin-top:10px">
      <button class="ghost" id="lg-off" style="flex:1">🙂 不要，简洁点</button>
      <button class="primary" id="lg-on" style="flex:1">✨ 开启液态玻璃</button>
    </div>`);
  const choose = on => {
    localStorage.setItem('ql_glass', on ? '1' : '0');
    applyGlassChoice(on);
    closeModal();
    if (callback) callback();
  };
  $('#lg-on').onclick = () => choose(true);
  $('#lg-off').onclick = () => choose(false);
}

// ---------- 公告 & 更新 ----------
const escapeHtml = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

function showNoticeModal(notice, onClose) {
  const c = openModal(`<h3>${escapeHtml(notice.title || '公告')}</h3><div class="notice-body">${escapeHtml(notice.content || '')}</div>`);
  const [row, ok] = btnsRow('我知道了', false);
  c.append(row);
  ok.onclick = () => {
    localStorage.setItem('ql_notice_read', notice.id);
    closeModal();
    if (onClose) setTimeout(onClose, 250);
  };
}

function showUpdateModal(v) {
  const c = openModal(`<h3>发现新版本 v${escapeHtml(v.version)}</h3><div class="notice-body">${escapeHtml(v.note || '')}</div>`);
  const row = document.createElement('div'); row.className = 'row';
  const later = document.createElement('button'); later.className = 'ghost'; later.textContent = '稍后再说';
  const update = document.createElement('button'); update.className = 'primary'; update.textContent = '立即更新';
  row.append(later, update);
  c.append(row);
  later.onclick = () => { localStorage.setItem('ql_app_version', v.version); closeModal(); };
  update.onclick = () => {
    localStorage.setItem('ql_app_version', v.version);
    closeModal();
    location.href = v.url || '/qingliao.apk';
  };
}

async function checkNoticeAndUpdate() {
  let notice = null, ver = null;
  try { notice = (await get('/api/notice')).notice; } catch {}
  try { ver = await get('/api/version'); } catch {}
  const showUpdate = () => {
    if (ver && localStorage.getItem('ql_app_version') !== ver.version) showUpdateModal(ver);
  };
  const showNoticeOrUpdate = () => {
    if (notice && localStorage.getItem('ql_notice_read') !== notice.id) showNoticeModal(notice, showUpdate);
    else showUpdate();
  };
  // 首次打开先问要不要液态玻璃，之后再走公告/更新
  if (localStorage.getItem('ql_glass') === null) {
    askLiquidGlass(showNoticeOrUpdate);
  } else {
    showNoticeOrUpdate();
  }
}

// ---------- 启动 ----------
(async function boot() {
  // 应用已保存的外观选择（默认开启）
  applyGlassChoice(localStorage.getItem('ql_glass') !== '0');
  checkHealth();
  checkNoticeAndUpdate();
  if (!S.token) { show('s-auth'); return; }
  try {
    const j = await get('/api/me');
    S.me = j.user; S.users.set(j.user.id, j.user);
    enter();
  } catch { show('s-auth'); }
})();
