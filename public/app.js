// 轻聊 前端 — 单文件应用
'use strict';
const SERVER_VERSION = '1.7.0'; // 与 config.json app_version 同步；变更时更新此值触发老用户更新提示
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
  nativeScreen: false,    // APK 原生屏幕共享进行中
};
const dmKey = (a, b) => a < b ? `u:${a}:${b}` : `u:${b}:${a}`;
const fileUrl = id => `/files/${id}?token=${encodeURIComponent(S.token)}`;
const av = (u, big) => {
  const el = document.createElement('div');
  el.className = 'avatar' + (big ? ' big' : '');
  if (u.isOfficial) { el.textContent = '📢'; el.style.background = '#07c160'; }
  else if (u.isAIAssist) { el.textContent = '🤖'; el.style.background = '#4f8cff'; }
  else if (u.isAI) { el.textContent = '📢'; el.style.background = '#07c160'; }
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
  let stack = '';
  try { m = String(e.reason && e.reason.message ? e.reason.message : e.reason); stack = (e.reason && e.reason.stack) ? String(e.reason.stack).slice(0, 1000) : ''; } catch (e2) {}
  reportLog('promise', m, { stack });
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
    if (j.user.activated) await enter(); else startActivation();
  } catch (err) { $('#authErr').textContent = err.message; }
};
async function enter(opts) {
  reportLog('login', '登录成功 user=' + (S.me ? S.me.username : '?'));
  get('/api/paypass/status').then(j => { S.payEnabled = j.enabled; }).catch(() => {});
  connectWS();
  // 老用户：每个新版本首次登录显示全屏更新提示
  if (!(opts && opts.skipUpdate) && S.me && S.me.activated) {
    const seen = localStorage.getItem('ql_upd_seen') || '';
    if (seen !== String(SERVER_VERSION)) { startUpdatePrompt(); return; }
  }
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

function qtoast(msg, ms) {
  let t = document.getElementById('qtoast');
  if (!t) { t = document.createElement('div'); t.id = 'qtoast'; t.className = 'qtoast'; document.body.append(t); }
  t.textContent = msg;
  requestAnimationFrame(() => t.classList.add('show'));
  clearTimeout(t.__timer);
  t.__timer = setTimeout(() => t.classList.remove('show'), ms || 3000);
}
function handleWS(m) {
  if (m.t === 'hello') { S.online = new Set(m.online.filter(x => x !== m.me)); return; }
  if (m.t === 'presence') {
    if (m.on) S.online.add(m.uid); else S.online.delete(m.uid);
    if (!$('#s-main').hidden && !$('#page-contacts').hidden) renderContacts();
    return;
  }
  if (m.t === 'group-updated') { if (!$('#s-main').hidden) refreshMain(); return; }
  if (m.t === 'msg') { onIncoming(m.msg); return; }
  if (m.t === 'recall') {
    const msg = S.msgs.find(x => x.id === m.id);
    if (msg) msg.deleted = true;
    if (S.conv?.id === m.conv) {
      const el = document.querySelector(`#msgs .m[data-id="${m.id}"]`);
      if (el) {
        const who = msg?.sender === S.me?.id ? '你' : (msg?.senderName || '对方');
        el.innerHTML = '';
        const bub = document.createElement('div'); bub.className = 'bub recalled';
        bub.textContent = who + '撤回了一条消息';
        el.append(bub);
      }
    }
    if (!$('#s-main').hidden) refreshMain();
    return;
  }
  if (m.t === 'money') {
    // 实时到账：立即刷新余额并提示，无需退出重进
    refreshMe().then(() => {
      if (!$('#page-me').hidden) renderMe();
      if (!$('#s-service').hidden) renderService();
    });
    if (!$('#s-main').hidden) refreshMain();
    qtoast(`💰 收到 ${m.fromName || '好友'} 转账 ${m.amount} 元，已到账`, 4000);
    return;
  }
  if (m.t === 'friendreq') {
    qtoast(`👤 ${m.fromName || '有人'} 想加你为好友`, 4000);
    if (!$('#page-contacts').hidden) renderContacts();
    return;
  }
  if (m.t === 'friendreq-result') {
    qtoast(m.ok ? `✅ ${m.byName || '对方'} 同意了你的好友申请` : `❌ ${m.byName || '对方'} 拒绝了好友申请`, 4000);
    if (m.ok) refreshMain();
    return;
  }
  // 多人通话房间信令
  if (m.t === 'room-peers' && roomCall) {
    for (const pid of m.peers) if (pid !== S.me.id) makeRoomPeer(pid, true);
    return;
  }
  if (m.t === 'room-joined' && roomCall) {
    makeRoomPeer(m.uid, false); // 等对方发起 offer
    setCallStatus('通话中 · 有人加入');
    return;
  }
  if (m.t === 'room-left' && roomCall) {
    const pc = roomCall.pcs.get(m.uid);
    if (pc) { try { pc.close(); } catch (e) {} roomCall.pcs.delete(m.uid); }
    const tile = document.querySelector(`#roomGrid [data-uid="${m.uid}"]`);
    if (tile) tile.remove();
    return;
  }
  if (m.t === 'room-relay' && roomCall) { onRoomSignal(m.from, m.data); return; }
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
  if (last.deleted) return (last.sender === S.me?.id ? '你' : last.senderName) + '撤回了一条消息';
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
    if (it.peer && it.peer.isOfficial) {
      const tag = document.createElement('span'); tag.className = 'off-tag'; tag.textContent = '公众号';
      nm.append(tag);
    } else if (it.peer && it.peer.isAIAssist) {
      const tag = document.createElement('span'); tag.className = 'ai-tag'; tag.textContent = 'AI';
      nm.append(tag);
    }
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
  // 新的朋友入口
  const frRow = document.createElement('div'); frRow.className = 'row-item';
  frRow.innerHTML = `<div class="avatar" style="background:#07c160">👤</div><div class="ri-mid"><div class="ri-name">新的朋友</div><div class="ri-last">查看好友申请</div></div><span class="me-arrow">›</span>`;
  frRow.onclick = () => friendReqModal();
  box.append(frRow);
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
    const subText = f.isOfficial ? '官方公众号' : (f.isAIAssist ? 'AI 助手 · 可查账号信息' : (f.status ? escapeHtml(f.status) : (f.online ? '在线' : '离线')));
    mid.innerHTML = `<div class="ri-name"></div><div class="ri-last">${subText}</div>`;
    mid.querySelector('.ri-name').textContent = f.nickname;
    if (f.isOfficial) {
      const tag = document.createElement('span'); tag.className = 'off-tag'; tag.textContent = '公众号';
      mid.querySelector('.ri-name').append(tag);
    } else if (f.isAIAssist) {
      const tag = document.createElement('span'); tag.className = 'ai-tag'; tag.textContent = 'AI';
      mid.querySelector('.ri-name').append(tag);
    }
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
  const statusHtml = me.status ? `<span class="me-status-tag">${escapeHtml(me.status)}</span>` : '';
  info.innerHTML = `<div class="ri-name" style="font-size:18px">${statusHtml}</div><div class="ri-last">微信号：${escapeHtml(me.username)}</div><div class="me-balance">💰 ${balText}</div>`;
  info.querySelector('.ri-name').appendChild(document.createTextNode(me.nickname || ''));
  const stBtn = document.createElement('button'); stBtn.className = 'me-status-btn';
  stBtn.textContent = me.status ? '✏️ 改状态' : '＋ 状态';
  stBtn.onclick = () => statusModal();
  head.append(a, info, stBtn);
  box.append(head);
  const ppRow = document.createElement('div'); ppRow.className = 'me-item';
  ppRow.innerHTML = `<span class="me-ico">🔐</span><span class="me-label">支付密码</span><span class="me-arrow pp-status">查询中…</span>`;
  ppRow.onclick = () => payPassModal();
  box.append(ppRow);
  get('/api/paypass/status').then(j => { ppRow.querySelector('.pp-status').textContent = j.enabled ? '已设置 ›' : '未设置 ›'; }).catch(() => { ppRow.querySelector('.pp-status').textContent = '›'; });
  const items = [
    { icon: '🏢', label: '企业版（工作台/通讯录）', fn: () => openEnterprise() },
    { icon: '🟢', label: '服务', fn: () => openService('home') },
    { icon: '📶', label: '连接设置（局域网/公网）', fn: () => networkModal() },
    { icon: '🔵', label: '蓝牙聊天（免网络）', fn: () => openBluetooth() },
    { icon: '💳', label: '我的收款码', fn: () => showQrModal() },
    { icon: '📷', label: '扫一扫', fn: () => scanQrModal() },
    { icon: '✍️', label: '发动态', fn: () => composeModal() },
    { icon: '✨', label: '界面外观（液态玻璃）', fn: () => askLiquidGlass(() => renderMe()) },
    { icon: '👤', label: '个人设置', fn: () => profileModal() },
    { icon: '🔐', label: '好友申请设置', fn: () => friendReqSettingsModal() },
  ];
  if (isAdmin) {
    items.splice(0, 0, { icon: '👑', label: '管理员发钱', fn: () => profileModal() });
    items.splice(1, 0, { icon: '📢', label: '公众号群发', fn: () => broadcastModal() });
  }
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

// ===== 微信风格服务页 =====
let svcPage = 'home';
function openService(page) {
  svcPage = page || 'home';
  show('s-service');
  renderService();
}
function svcHeader(title, right) {
  $('#svcTitle').textContent = title;
  $('#svcActions').innerHTML = right || '';
}
function renderService() {
  const body = $('#svcBody');
  body.innerHTML = '';
  if (svcPage === 'home') return svcHome(body);
  if (svcPage === 'wallet') return svcWallet(body);
  if (svcPage === 'recharge') return svcRecharge(body);
  if (svcPage === 'bills') return svcBills(body);
  if (svcPage === 'utilities') return svcUtilities(body);
  if (svcPage === 'balance') return svcBalance(body);
  if (svcPage === 'lqt') return svcLqt(body);
}
function svcHome(body) {
  svcHeader('服务', '···');
  const head = document.createElement('div'); head.className = 'svc-head';
  head.innerHTML = `<div class="svc-head-row">
    <button class="svc-head-btn" id="svc-pay"><span class="ic">▣</span><span>收付款</span></button>
    <button class="svc-head-btn" id="svc-wallet"><span class="ic">▤</span><span>钱包</span></button>
  </div>`;
  body.append(head);
  $('#svc-pay').onclick = () => showQrModal();
  $('#svc-wallet').onclick = () => openService('wallet');

  const card1 = document.createElement('div'); card1.className = 'svc-card';
  card1.innerHTML = `<div class="svc-sec-title">生活服务</div>
    <div class="svc-grid" id="grid-life"></div>`;
  body.append(card1);
  const life = [
    { ic: '📱', t: '手机充值', p: 'recharge' }, { ic: '✅', t: '生活缴费', p: 'utilities' },
    { ic: '🏙️', t: '城市服务', p: 'utilities' }, { ic: '🏥', t: '医疗健康', p: 'utilities' },
  ];
  fillGrid($('#grid-life'), life);

  const card2 = document.createElement('div'); card2.className = 'svc-card';
  card2.innerHTML = `<div class="svc-sec-title">交通出行</div><div class="svc-grid" id="grid-traffic"></div>`;
  body.append(card2);
  fillGrid($('#grid-traffic'), [{ ic: '🚄', t: '出行服务', p: 'utilities' }]);

  const card3 = document.createElement('div'); card3.className = 'svc-card';
  card3.innerHTML = `<div class="svc-sec-title">购物消费</div><div class="svc-grid" id="grid-shop"></div>`;
  body.append(card3);
  fillGrid($('#grid-shop'), [{ ic: '🛒', t: '京东购物', p: 'utilities' }, { ic: '🧧', t: '拼多多', p: 'utilities' }]);
}
function fillGrid(el, items) {
  for (const it of items) {
    const b = document.createElement('button'); b.className = 'svc-item';
    b.innerHTML = `<span class="ic">${it.ic}</span><span>${it.t}</span>`;
    b.onclick = () => openService(it.p);
    el.append(b);
  }
}
function svcWallet(body) {
  svcHeader('钱包', '<button id="w-bills" style="color:#333;font-size:15px">账单</button>');
  $('#w-bills').onclick = () => openService('bills');
  const rows = [
    { ic: '💰', t: '零钱', sub: true, p: 'balance' }, { ic: '📈', t: '零钱通', p: 'lqt' },
    { ic: '💳', t: '银行卡', p: null },
    { ic: '👨‍👩‍👧', t: '亲属卡', p: null }, { ic: '🛡️', t: '支付分', p: null },
    { ic: '🎧', t: '客服中心', p: null },
  ];
  const card = document.createElement('div'); card.className = 'svc-card'; card.style.marginTop = '12px';
  rows.forEach((r, i) => {
    if (i === 3) { const gap = document.createElement('div'); gap.style.height = '10px'; card.append(gap); }
    const row = document.createElement('div'); row.className = 'svc-list-row';
    row.innerHTML = `<span class="ic">${r.ic}</span><span class="val">${r.t}</span><span class="arrow">›</span>`;
    if (r.p) row.onclick = () => openService(r.p);
    card.append(row);
  });
  body.append(card);
  const info = document.createElement('div'); info.style.cssText = 'text-align:center;color:#576b95;font-size:14px;padding:24px'; info.textContent = '身份信息';
  body.append(info);
}
function svcBalance(body) {
  svcHeader('零钱', '');
  const me = S.me;
  const bal = me.balance === -1 ? '∞ 无限' : ((me.balance || 0) + ' 元');
  const card = document.createElement('div'); card.className = 'svc-card'; card.style.textAlign = 'center';
  card.innerHTML = `<div style="font-size:14px;color:#888;padding:20px 0 8px">零钱余额</div><div style="font-size:38px;color:#07c160;font-weight:700;padding-bottom:24px">${bal}</div>`;
  body.append(card);
  const c2 = document.createElement('div'); c2.className = 'svc-card';
  c2.innerHTML = `<div class="svc-list-row" id="bf-pay"><span class="ic">🔐</span><span class="val">支付密码</span><span class="arrow">›</span></div>`;
  body.append(c2);
  $('#bf-pay').onclick = () => payPassModal();
}
async function svcLqt(body) {
  svcHeader('零钱通', '');
  let d = {};
  try { d = await get('/api/lqt'); } catch (e) { body.innerHTML = '<div class="sec">加载失败：' + escapeHtml(e.message) + '</div>'; return; }
  const bal = d.balance || 0;
  const wrap = document.createElement('div');
  wrap.innerHTML = `
    <div class="svc-green-hero" style="min-height:auto;padding:26px 18px 30px">
      <div style="text-align:center;font-size:14px;color:rgba(255,255,255,.85)">总金额（元）</div>
      <div style="text-align:center;font-size:40px;font-weight:700;padding:6px 0">${bal}</div>
      <div style="text-align:center;font-size:13px;color:rgba(255,255,255,.85)">昨日收益 +${d.yesterday || 0} 元 · 累计收益 ${d.totalIncome || 0} 元</div>
    </div>
    <div class="svc-bill-panel" style="margin-top:-14px">
      <div style="display:flex;gap:12px">
        <button class="primary" id="lqt-in" style="flex:1">存入</button>
        <button class="ghost" id="lqt-out" style="flex:1">取出</button>
      </div>
      <div class="svc-sec-title" style="margin-top:22px">收益明细</div>
      <div id="lqt-logs"></div>
    </div>`;
  body.append(wrap);
  const doChange = async dir => {
    const amount = prompt(dir === 'in' ? '存入金额（元）：' : '取出金额（元）：');
    if (!amount || !/^\d+$/.test(amount) || +amount <= 0) { alert('请输入正确金额'); return; }
    let payPass = '';
    if (S.payEnabled) { payPass = prompt('请输入支付密码（6位）') || ''; }
    try {
      await post('/api/lqt/change', { dir, amount: +amount, payPass });
      refreshMe(); openService('lqt'); alert((dir === 'in' ? '存入' : '取出') + '成功 ' + amount + ' 元');
    } catch (e) { alert(e.message); }
  };
  $('#lqt-in').onclick = () => doChange('in');
  $('#lqt-out').onclick = () => doChange('out');
  const logsBox = $('#lqt-logs');
  if (!d.logs || !d.logs.length) logsBox.innerHTML = '<div style="text-align:center;color:#aaa;padding:20px">暂无明细，先存点钱吧</div>';
  else for (const l of d.logs) {
    const row = document.createElement('div'); row.className = 'svc-list-row';
    row.innerHTML = `<span class="ic">${l.type === 'in' ? '📥' : '📤'}</span><span class="val">${l.note || (l.type === 'in' ? '存入' : '取出')}<div class="ri-last" style="font-size:12px">${fmtTime(l.created)}</div></span><span style="color:${l.type === 'in' ? '#07c160' : '#fa5151'}">${l.type === 'in' ? '+' : '-'}${l.amount}</span>`;
    logsBox.append(row);
  }
}
function svcBills(body) {
  svcHeader('账单', '');
  const card = document.createElement('div'); card.className = 'svc-card';
  card.innerHTML = `<div style="text-align:center;color:#888;padding:40px 0">暂无账单记录</div>`;
  body.append(card);
}
function svcRecharge(body) {
  svcHeader('手机充值', '');
  const hero = document.createElement('div'); hero.className = 'svc-green-hero';
  hero.innerHTML = `<div class="hero-title">手机充值</div>`;
  body.append(hero);
  const panel = document.createElement('div'); panel.className = 'svc-bill-panel';
  panel.innerHTML = `<div style="background:#fff;border-radius:12px;border:1px solid #eee;padding:16px;display:flex;align-items:center;gap:10px">
      <input type="tel" id="rc-phone" class="svc-input" style="border:0;background:transparent;padding:0;flex:1" placeholder="请输入手机号码" maxlength="11">
      <span style="font-size:22px;color:#aaa">✏️</span>
    </div>
    <div class="svc-sec-title" style="margin-top:22px">充话费</div>
    <div class="svc-amounts" id="rc-amounts"></div>
    <button class="svc-pay-btn" id="rc-pay" disabled>确认充值</button>
    <div style="text-align:center;color:#576b95;font-size:14px;padding:6px">更多服务</div>`;
  body.append(panel);
  const amounts = [50, 100, 200, 300, 500];
  let selected = 0;
  const box = $('#rc-amounts');
  amounts.forEach(a => {
    const b = document.createElement('button'); b.className = 'svc-amount'; b.textContent = a + '元';
    b.onclick = () => { selected = a; box.querySelectorAll('.svc-amount').forEach(x => x.classList.remove('sel')); b.classList.add('sel'); $('#rc-pay').disabled = false; };
    box.append(b);
  });
  $('#rc-pay').onclick = async () => {
    const phone = $('#rc-phone').value.trim();
    if (!/^1\d{10}$/.test(phone)) { alert('请输入正确的 11 位手机号'); return; }
    if (!selected) { alert('请选择充值金额'); return; }
    let payPass = '';
    if (S.payEnabled) { payPass = prompt('请输入支付密码（6位）') || ''; }
    try {
      await post('/api/recharge', { phone, amount: selected, payPass });
      refreshMe(); alert('充值成功：' + phone + ' 充值 ' + selected + ' 元');
      openService('home');
    } catch (e) { alert(e.message); }
  };
}
function svcUtilities(body) {
  svcHeader('生活缴费', '');
  const hero = document.createElement('div'); hero.className = 'svc-green-hero';
  hero.innerHTML = `<div class="hero-title">生活缴费</div><div style="text-align:center;color:rgba(255,255,255,.6);font-size:60px">🛋️</div>`;
  body.append(hero);
  const panel = document.createElement('div'); panel.className = 'svc-bill-panel';
  panel.innerHTML = `<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px">
      <span style="font-size:18px">新增缴费</span><span style="color:#576b95">肇庆市 ∨</span>
    </div>
    <div class="svc-grid g3" id="ut-grid"></div>`;
  body.append(panel);
  const items = [
    { ic: '🚗', t: '车险', badge: '双12优惠' }, { ic: '⚡', t: '电费' }, { ic: '💧', t: '水费' },
    { ic: '🔥', t: '燃气费' }, { ic: '☎️', t: '固话费' }, { ic: '🌐', t: '宽带费' },
    { ic: '📺', t: '有线电视' },
  ];
  const grid = $('#ut-grid');
  for (const it of items) {
    const b = document.createElement('button'); b.className = 'svc-item';
    b.innerHTML = (it.badge ? `<span class="svc-badge">${it.badge}</span>` : '') + `<span class="ic">${it.ic}</span><span>${it.t}</span>`;
    b.onclick = () => alert(it.t + '：演示功能，暂未开通');
    grid.append(b);
  }
}
$('#svcBack').onclick = () => { if (svcPage === 'home') { show('s-main'); renderMe(); } else openService('home'); };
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
  const convId = it.id; // 记录本次会话 id，防止加载期间用户返回/切换导致错乱
  try {
    const j = await get(`/api/messages/${encodeURIComponent(it.id)}?limit=50`);
    if (!S.conv || S.conv.id !== convId) return; // 用户已返回或切换会话，丢弃结果
    S.msgs = j.messages;
    for (const msg of j.messages) appendMsgEl(msg, true);
    scrollBottom(true);
  } catch (e) {
    reportLog('conv-error', '打开会话失败 conv=' + it.id + ' kind=' + it.kind + ' err=' + e.message, {});
    if (S.conv && S.conv.id === convId) $('#msgs').innerHTML = `<div class="sec">加载失败：${e.message}</div>`;
  }
  if (S.conv && S.conv.id === convId) refreshMain();
}
function renderChatHead() {
  $('#chatTitle').textContent = S.conv.title;
  $('#btnAt').style.display = S.conv.kind === 'group' ? '' : 'none';
  const acts = $('#chatActions'); acts.innerHTML = '';
  const peer = S.conv.peer;
  if (peer && peer.isOfficial) {
    const tag = document.createElement('span'); tag.className = 'off-tag'; tag.textContent = '公众号';
    $('#chatTitle').append(tag);
    renderOffMenu();
    return;
  }
  $('#offMenu').hidden = true;
  if (peer && peer.isAIAssist) {
    const tag = document.createElement('span'); tag.className = 'ai-tag'; tag.textContent = 'AI';
    $('#chatTitle').append(tag);
    return;
  }
  if (S.conv.kind === 'dm' && S.conv.peer) {
    const bt = document.createElement('button'); bt.textContent = '💰'; bt.title = '转账'; bt.onclick = () => transferModal();
    const br = document.createElement('button'); br.textContent = '🧧'; br.title = '发红包'; br.onclick = () => redpacketModal();
    const b1 = document.createElement('button'); b1.textContent = '📞'; b1.title = '语音通话'; b1.onclick = () => startCall(S.conv.peer, 'audio');
    const b2 = document.createElement('button'); b2.textContent = '📹'; b2.title = '视频通话'; b2.onclick = () => startCall(S.conv.peer, 'video');
    acts.append(bt, br, b1, b2);
  } else if (S.conv.kind === 'group') {
    const bc = document.createElement('button'); bc.textContent = '📞'; bc.title = '群语音通话'; bc.onclick = () => startRoomCall(S.conv.id, S.conv.title, false);
    const bv = document.createElement('button'); bv.textContent = '📹'; bv.title = '群视频通话'; bv.onclick = () => startRoomCall(S.conv.id, S.conv.title, true);
    const bm = document.createElement('button'); bm.textContent = '🗣️'; bm.title = '群会议（默认静音，摄像头手动开）'; bm.onclick = () => startRoomCall(S.conv.id, S.conv.title, false, true);
    const br = document.createElement('button'); br.textContent = '🧧'; br.title = '发红包'; br.onclick = () => redpacketModal();
    const b = document.createElement('button'); b.textContent = '👥'; b.title = '群管理'; b.onclick = () => groupModal();
    acts.append(bc, bv, bm, br, b);
  }
}
// 公众号底部菜单
async function renderOffMenu() {
  const bar = $('#offMenu');
  bar.hidden = false; bar.innerHTML = '';
  let menu = [
    { key: '最新公告', text: '最新公告' },
    { key: '使用帮助', text: '使用帮助' },
    { key: '联系客服', text: '联系客服' },
  ];
  try { const j = await get('/api/official/menu'); if (j.menu && j.menu.length) menu = j.menu; } catch {}
  for (const m of menu) {
    const b = document.createElement('button'); b.className = 'off-menu-btn'; b.textContent = m.text;
    b.onclick = () => { $('#msgInput').value = m.text; sendText(); };
    bar.append(b);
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
  wrap.dataset.id = msg.id;
  if (msg.sender !== S.me?.id && S.conv && S.conv.kind === 'group' && !initial) {
    const who = document.createElement('div'); who.className = 'who'; who.textContent = msg.senderName;
    wrap.append(who);
  }
  let body;
  if (msg.deleted) {
    body = document.createElement('div'); body.className = 'bub recalled';
    body.textContent = (msg.sender === S.me?.id ? '你' : (msg.senderName || '对方')) + '撤回了一条消息';
    wrap.append(body);
    const ts = document.createElement('div'); ts.className = 'ts'; ts.textContent = fmtTime(msg.ts);
    wrap.append(ts);
    box.append(wrap);
    return;
  }
  if (msg.type === 'text') {
    body = document.createElement('div'); body.className = 'bub'; body.innerHTML = renderRichText(msg.text);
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
  } else if (msg.type === 'vote') {
    let d = {}; try { d = JSON.parse(msg.text || '{}'); } catch {}
    body = document.createElement('div'); body.className = 'bub';
    const vb = document.createElement('button'); vb.className = 'vote-msg'; vb.dataset.vid = d.voteId || '';
    vb.textContent = '🗳️ ' + (d.question || '投票') + ' · 点击查看';
    body.append(vb);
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
  bindMsgMenu(wrap, msg);
  box.append(wrap);
}
// 消息长按 / 右键菜单
function bindMsgMenu(wrap, msg) {
  const show = e => { e.preventDefault(); showMsgMenu(msg); };
  wrap.addEventListener('contextmenu', show);
  let timer = null;
  wrap.addEventListener('touchstart', () => { timer = setTimeout(() => showMsgMenu(msg), 500); });
  wrap.addEventListener('touchend', () => clearTimeout(timer));
  wrap.addEventListener('touchmove', () => clearTimeout(timer));
}
function showMsgMenu(msg) {
  const isMine = msg.sender === S.me?.id;
  const canRecall = isMine && !msg.deleted && (Date.now() - msg.ts < 120000);
  const rows = [];
  if (msg.type === 'text' && !msg.deleted) rows.push(`<button id="mm-copy" class="wx-row">📋 复制</button>`);
  if (canRecall) rows.push(`<button id="mm-recall" class="wx-row">↩️ 撤回</button>`);
  if (!rows.length) { qtoast('没有可用的操作'); return; }
  const c = openModal(`<h3>消息操作</h3><div class="wx-group">${rows.join('')}</div>`);
  const cp = $('#mm-copy'); if (cp) cp.onclick = () => { closeModal(); copyText(msg.text); };
  const rc = $('#mm-recall'); if (rc) rc.onclick = () => { closeModal(); recallMsg(msg.id); };
}
function copyText(t) {
  try { navigator.clipboard.writeText(t).then(() => qtoast('已复制')).catch(() => qtoast('复制失败')); }
  catch (e) { qtoast('复制失败'); }
}
async function recallMsg(id) {
  try { await post('/api/messages/recall', { id }); qtoast('已撤回'); }
  catch (e) { alert(e.message || '撤回失败'); }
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
    return;
  }
  const vBtn = e.target.closest('.vote-msg');
  if (vBtn) {
    location.hash = 'vote=' + vBtn.dataset.vid;
    openMiniApps('vote');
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
$('#btnAt').onclick = atMember;
// @ 群成员：弹选人，插入 @昵称
function atMember() {
  const members = S.conv?.group?.members || [];
  if (!members.length) { qtoast('暂无群成员'); return; }
  const rows = members.map(u => `<button class="wx-row at-item" data-name="${escapeHtml(u.nickname || '')}">👤 ${escapeHtml(u.nickname || '')}</button>`).join('');
  const c = openModal(`<h3>提到成员</h3><div class="wx-group" style="max-height:50vh;overflow-y:auto">${rows}</div>`);
  c.querySelectorAll('.at-item').forEach(b => b.onclick = () => {
    closeModal();
    const inp = $('#msgInput');
    inp.value += '@' + b.dataset.name + ' ';
    inp.focus();
  });
}
// 富文本：高亮 @昵称
function renderRichText(text) {
  return escapeHtml(text).replace(/@([\w\u4e00-\u9fa5]+)/g, '<span class="at-mention">@$1</span>');
}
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
// 表情 / 表情包
const EMOJIS = ['😀','😂','🥲','😍','🤔','😎','🥺','😭','😅','🙂','😉','🤗','🙄','😤','🤡','👻','💀','👍','👎','👏','🙏','💪','🤝','👀','❤️','🔥','✨','🎉','💯','☕','🍜','🎂','⚽','🌙','☀️','🍀','🎵'];
const epan = $('#emojiPanel');
let stickerList = [], stickerLoaded = false;
function renderEmojiPanel(mode) {
  const body = $('#epBody'); body.innerHTML = '';
  if (mode === 'emoji') {
    for (const em of EMOJIS) {
      const b = document.createElement('button'); b.textContent = em;
      b.onclick = () => { $('#msgInput').value += em; $('#msgInput').focus(); };
      body.append(b);
    }
  } else {
    body.className = 'ep-body stickers';
    if (!stickerLoaded) {
      get('/api/stickers').then(j => { stickerList = j.stickers || []; stickerLoaded = true; renderEmojiPanel('sticker'); }).catch(() => { stickerLoaded = true; });
      body.innerHTML = '<div class="sec">加载中…</div>';
      return;
    }
    if (!stickerList.length) body.innerHTML = '<div class="sec">还没有表情包，点右上角 ＋ 添加图片</div>';
    for (const s of stickerList) {
      const b = document.createElement('button');
      b.innerHTML = `<img src="${fileUrl(s.url.split('/').pop())}" alt="${escapeHtml(s.name)}">`;
      b.onclick = () => sendSticker(s);
      body.append(b);
    }
  }
  if (mode !== 'sticker') body.className = 'ep-body';
}
async function sendSticker(s) {
  if (!S.conv) return;
  try {
    const imgId = s.url.split('/').pop();
    const mj = await post('/api/messages/send', { conv: S.conv.id, type: 'image', fileId: imgId });
    S.sent.add(mj.msg.id); onIncoming(mj.msg);
  } catch (e) { alert('发送表情失败：' + e.message); }
}
epan.querySelector('.ep-tabs').onclick = e => {
  const b = e.target.closest('.ept'); if (!b) return;
  epan.querySelectorAll('.ept').forEach(x => x.classList.toggle('on', x === b));
  renderEmojiPanel(b.dataset.t);
};
$('#stickerAdd').onclick = () => $('#stickerPick').click();
$('#stickerPick').onchange = async e => {
  const f = e.target.files?.[0]; e.target.value = '';
  if (!f) return;
  try {
    const r = await fetch('/api/files?name=' + encodeURIComponent(f.name) + '&kind=image', { method: 'POST', headers: { Authorization: 'Bearer ' + S.token, 'Content-Type': f.type || 'image/png' }, body: f });
    const j = await r.json(); if (!r.ok) throw new Error(j.error || '上传失败');
    const name = (f.name || '表情').replace(/\.[^.]+$/, '');
    await post('/api/stickers/add', { fileId: j.id, name });
    stickerLoaded = false; renderEmojiPanel('sticker'); alert('表情已添加');
  } catch (err) { alert('添加失败：' + err.message); }
};
$('#btnEmoji').onclick = () => { epan.hidden = !epan.hidden; if (!epan.hidden) renderEmojiPanel('emoji'); };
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
    const r = await fetch('/api/files?name=语音.webm&kind=voice', {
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
// 微信式「＋」下拉菜单
function closePlusMenu() { $('#plusMenu').hidden = true; }
$('#btnAddFriend').onclick = e => {
  e.stopPropagation();
  const m = $('#plusMenu'); m.hidden = !m.hidden;
};
$('#plusMenu').onclick = e => {
  e.stopPropagation();
  const btn = e.target.closest('button'); if (!btn) return;
  closePlusMenu();
  const a = btn.dataset.a;
  if (a === 'group') groupModal();
  else if (a === 'friend') addFriendModal();
  else if (a === 'scan') scanQrModal();
  else if (a === 'pay') openService('home');
};
document.addEventListener('click', e => {
  const m = $('#plusMenu');
  if (m && !m.hidden && !e.target.closest('#plusMenu') && !e.target.closest('#btnAddFriend')) closePlusMenu();
});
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
    const vcard = document.createElement('button'); vcard.className = 'video-entry';
    vcard.innerHTML = `<span class="ve-ic">▶️</span><span class="ve-txt"><b>视频号</b><small>刷视频 · 看世界</small></span><span class="ve-arrow">›</span>`;
    vcard.onclick = () => openVideoFeed();
    box.append(vcard);
    const musicCard = document.createElement('button'); musicCard.className = 'video-entry';
    musicCard.style.background = 'linear-gradient(135deg,#2a1a3a,#1a2a3a)';
    musicCard.innerHTML = `<span class="ve-ic">🎵</span><span class="ve-txt"><b>67音乐</b><small>听歌 · 收藏</small></span><span class="ve-arrow">›</span>`;
    musicCard.onclick = () => openMusic();
    box.append(musicCard);
    const miniCard = document.createElement('button'); miniCard.className = 'video-entry';
    miniCard.style.background = 'linear-gradient(135deg,#ff6b35,#c44d1f)';
    miniCard.innerHTML = `<span class="ve-ic">🧩</span><span class="ve-txt"><b>小程序</b><small>投票 · 记账 · 天气 · 游戏 · 待办</small></span><span class="ve-arrow">›</span>`;
    miniCard.onclick = () => openMiniApps();
    box.append(miniCard);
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
// ===== 视频号 =====
let videoList = [];
// ===== 连接设置（局域网 / 公网）=====
function networkModal() {
  const hasBridge = typeof NetworkBridge !== 'undefined';
  const cur = hasBridge ? NetworkBridge.getServerUrl() : location.origin + '/';
  const myIp = hasBridge ? NetworkBridge.getLocalIp() : '';
  const lanUrl = myIp ? 'http://' + myIp + ':3210/' : '';
  const c = openModal(`<h3>连接设置</h3>
    <div class="sec" style="padding:2px 0">公网：外部网络访问（ngrok）<br>局域网：同一 Wi-Fi 下直连，速度更快、不依赖外网</div>
    <div style="display:flex;gap:8px;margin:12px 0">
      <button class="ghost" id="net-public" style="flex:1">🌐 公网</button>
      <button class="ghost" id="net-lan" style="flex:1" ${lanUrl ? '' : 'disabled'}>🏠 局域网</button>
    </div>
    <input type="text" id="net-url" placeholder="或手动输入服务器地址" value="${escapeHtml(cur)}">
    <div class="ri-last" style="font-size:12px;margin-top:6px">${lanUrl ? '检测到本机 IP：' + myIp + '，局域网地址 ' + lanUrl : '未检测到局域网 IP'}</div>`);
  const [row, ok] = btnsRow('保存并重启', true);
  c.append(row);
  const setUrl = url => {
    if (!hasBridge) { alert('请在 APK 内使用连接设置'); return; }
    NetworkBridge.setServerUrl(url);
    NetworkBridge.reload();
  };
  $('#net-public').onclick = () => { if (hasBridge) $('#net-url').value = NetworkBridge.getPublicUrl(); };
  $('#net-lan').onclick = () => { if (lanUrl) $('#net-url').value = lanUrl; };
  ok.onclick = () => {
    let url = $('#net-url').value.trim();
    if (!/^https?:\/\//.test(url)) url = 'http://' + url;
    if (!url.endsWith('/')) url += '/';
    setUrl(url);
  };
}

// ===== 蓝牙聊天（免网络）=====
let btConnected = false;
function openBluetooth() {
  show('s-bluetooth');
  const has = typeof BluetoothBridge !== 'undefined';
  if (!has) { $('#btStatus').textContent = '当前环境不支持蓝牙，请在 APK 内使用'; return; }
  window.__btCb = (type, data) => {
    if (type === 'connected') { btConnected = true; setBtStatus('已连接，可以聊天了'); }
    else if (type === 'message') { appendBtMsg(data, false); }
    else if (type === 'disconnected') { btConnected = false; setBtStatus('对方已断开'); }
    else if (type === 'error') { setBtStatus('连接失败：' + data); }
  };
  BluetoothBridge.setCallback('window.__btCb');
  BluetoothBridge.requestPerms();
  setTimeout(() => {
    const ok = BluetoothBridge.hasPerm();
    setBtStatus(ok ? (BluetoothBridge.isEnabled() ? '蓝牙已就绪，点「等待」或选择设备' : '蓝牙未开启，点「等待」开启') : '请允许蓝牙/位置权限');
  }, 500);
  renderBtDevices();
}
function setBtStatus(t) { $('#btStatus').textContent = '状态：' + t; }
function renderBtDevices() {
  const box = $('#btPairList'); box.innerHTML = '';
  if (typeof BluetoothBridge === 'undefined') return;
  const list = BluetoothBridge.listPaired();
  if (!list) { box.innerHTML = '<div class="sec">没有已配对设备，请先在系统蓝牙设置里配对对方手机</div>'; return; }
  const title = document.createElement('div'); title.className = 'sec'; title.textContent = '已配对设备（点连接）'; box.append(title);
  for (const item of list.split(';')) {
    const [name, addr] = item.split('|');
    const b = document.createElement('button'); b.className = 'moment-compose'; b.style.cssText = 'width:calc(100% - 28px);margin:4px 14px;text-align:center';
    b.textContent = '🔗 ' + (name || addr);
    b.onclick = () => { BluetoothBridge.connect(addr); setBtStatus('正在连接 ' + name + '…'); };
    box.append(b);
  }
}
function appendBtMsg(text, mine) {
  const wrap = document.createElement('div'); wrap.className = 'm ' + (mine ? 'me' : '');
  const bub = document.createElement('div'); bub.className = 'bub'; bub.textContent = text;
  wrap.append(bub); $('#btMsgs').append(wrap);
  $('#btMsgs').scrollTop = $('#btMsgs').scrollHeight;
}
$('#btListen').onclick = () => {
  if (typeof BluetoothBridge === 'undefined') return;
  BluetoothBridge.enable(); BluetoothBridge.listen();
  setBtStatus('等待对方连接…（对方需在蓝牙聊天页点你的设备连接）');
};
$('#btBack').onclick = () => show('s-main');
$('#btSend').onclick = () => {
  const t = $('#btInput').value.trim(); if (!t) return;
  if (typeof BluetoothBridge !== 'undefined' && btConnected) { BluetoothBridge.send(t); appendBtMsg(t, true); }
  else alert('尚未连接蓝牙设备');
  $('#btInput').value = '';
};

// ===== 企业版 =====
let entInfo = null, entPage = 'work';
function openEnterprise(page) {
  entPage = page || 'work';
  show('s-enterprise');
  renderEnterprise();
}
async function renderEnterprise() {
  const body = $('#entBody'); body.innerHTML = '';
  try { entInfo = await get('/api/enterprise/info'); } catch (e) { body.innerHTML = '<div class="sec">加载失败：' + escapeHtml(e.message) + '</div>'; return; }
  const isAdmin = S.me && S.me.isAdmin;
  $('#entTitle').textContent = ({ work: '企业版 · 工作台', contacts: '企业通讯录', manage: '管理后台' })[entPage] || '企业版';
  $('#entActions').innerHTML = entPage === 'work' ? '<button id="ent-switch">通讯录</button>' : '<button id="ent-home">工作台</button>';
  if ($('#ent-switch')) $('#ent-switch').onclick = () => openEnterprise('contacts');
  if ($('#ent-home')) $('#ent-home').onclick = () => openEnterprise('work');

  if (entPage === 'work') {
    const hero = document.createElement('div'); hero.className = 'ent-hero';
    hero.innerHTML = `<div class="eh-name">🏢 ${escapeHtml(entInfo.company)}</div><div class="eh-sub">${entInfo.isEnterprise ? (entInfo.me ? escapeHtml(entInfo.me.title || '员工') + ' · 已认证' : '企业成员') : '欢迎使用企业版'}</div>`;
    body.append(hero);
    const panel = document.createElement('div'); panel.className = 'ent-panel';
    panel.innerHTML = `<div class="ent-grid" id="ent-grid"></div>`;
    body.append(panel);
    const items = [
      { ic: '📍', t: '打卡', fn: () => entCheckin() },
      { ic: '📝', t: '审批', fn: () => entApproval() },
      { ic: '📢', t: '公告', fn: () => entAnnouncement() },
      { ic: '👥', t: '通讯录', fn: () => openEnterprise('contacts') },
    ];
    if (isAdmin) items.push({ ic: '⚙️', t: '管理后台', fn: () => openEnterprise('manage') });
    const grid = $('#ent-grid');
    for (const it of items) {
      const b = document.createElement('button'); b.className = 'ent-item';
      b.innerHTML = `<span class="ic">${it.ic}</span><span>${it.t}</span>`;
      b.onclick = it.fn; grid.append(b);
    }
    return;
  }
  if (entPage === 'contacts') {
    const panel = document.createElement('div'); panel.className = 'ent-panel';
    let html = '<div class="ent-dept"><div class="dt">组织架构</div>';
    for (const d of entInfo.departments || []) html += `<div class="ent-emp">📁 ${escapeHtml(d.name)}</div>`;
    html += '</div><div class="ent-dept"><div class="dt">成员</div>';
    for (const e of entInfo.employees || []) {
      const dept = (entInfo.departments || []).find(d => d.id === e.dept);
      html += `<div class="ent-emp"><div class="avatar" style="width:34px;height:34px;font-size:14px">${escapeHtml((e.nickname || '?').slice(0, 1))}</div><span style="flex:1">${escapeHtml(e.nickname)}${e.verified ? '<span class="ent-verified">认证</span>' : ''}<div class="ri-last" style="font-size:12px">${escapeHtml(e.title || '')} · ${escapeHtml(dept ? dept.name : '')}</div></span></div>`;
    }
    if (!(entInfo.employees || []).length) html += '<div class="sec">暂无企业成员</div>';
    html += '</div>';
    panel.innerHTML = html; body.append(panel);
    return;
  }
  if (entPage === 'manage') {
    if (!isAdmin) { body.innerHTML = '<div class="sec">无管理权限</div>'; return; }
    try {
      const st = await get('/api/enterprise/stats');
      const panel = document.createElement('div'); panel.className = 'ent-panel';
      panel.innerHTML = `<div class="ent-stat">
        <div class="st"><div class="v">${st.users}</div><div class="l">用户数</div></div>
        <div class="st"><div class="v">${st.groups}</div><div class="l">群聊数</div></div>
        <div class="st"><div class="v">${st.messages}</div><div class="l">消息数</div></div>
        <div class="st"><div class="v">${st.online}</div><div class="l">在线</div></div>
        <div class="st"><div class="v">${st.money}</div><div class="l">总余额</div></div>
        <div class="st"><div class="v" style="font-size:15px;padding-top:8px">管理</div><div class="l"><button id="ent-users" style="color:#1e6fd9">用户列表</button></div></div>
      </div>`;
      body.append(panel);
      $('#ent-users').onclick = () => entUserList();
      const apBtn = document.createElement('button'); apBtn.className = 'moment-compose';
      apBtn.style.cssText = 'width:calc(100% - 32px);margin:0 16px 12px';
      apBtn.textContent = '📝 待处理审批';
      apBtn.onclick = () => entApprovalList();
      body.append(apBtn);
    } catch (e) { body.innerHTML = '<div class="sec">加载失败</div>'; }
  }
}
async function entApprovalList() {
  try {
    const j = await get('/api/enterprise/approval/list');
    const c = openModal(`<h3>审批列表（${j.approvals.length}）</h3><div id="al" style="max-height:50vh;overflow-y:auto"></div>`);
    const box = c.querySelector('#al');
    if (!j.approvals.length) box.innerHTML = '<div class="sec">暂无审批</div>';
    for (const a of j.approvals) {
      const d = document.createElement('div'); d.className = 'svc-list-row';
      d.innerHTML = `<span class="val" style="font-size:13px"><b>${escapeHtml(a.type)}</b> · ${escapeHtml(a.nickname || '')}<div class="ri-last" style="font-size:12px">${escapeHtml(a.reason || '')} · ${a.status === 'pending' ? '待处理' : (a.status === 'approved' ? '已通过' : '已拒绝')}</div></span>`;
      if (a.status === 'pending' && S.me.isAdmin) {
        const yes = document.createElement('button'); yes.className = 'ghost'; yes.style.cssText = 'padding:4px 8px;font-size:12px;color:#07c160'; yes.textContent = '通过';
        const no = document.createElement('button'); no.className = 'ghost'; no.style.cssText = 'padding:4px 8px;font-size:12px;color:#e5484d'; no.textContent = '拒绝';
        yes.onclick = async () => { await post('/api/enterprise/approval/handle', { id: a.id, status: 'approved' }); closeModal(); entApprovalList(); };
        no.onclick = async () => { await post('/api/enterprise/approval/handle', { id: a.id, status: 'rejected' }); closeModal(); entApprovalList(); };
        d.append(yes, no);
      }
      box.append(d);
    }
  } catch (e) { alert(e.message); }
}
async function entCheckin() {
  try {
    const j = await post('/api/enterprise/checkin', { note: '' });
    alert('✅ 打卡成功 ' + new Date(j.time).toLocaleTimeString());
  } catch (e) { alert(e.message); }
}
function entApproval() {
  const c = openModal(`<h3>发起审批</h3>
    <input type="text" id="ap-type" placeholder="类型（请假/报销/出差）" value="请假">
    <textarea id="ap-reason" placeholder="事由…" style="width:100%;min-height:80px;background:var(--panel2);border:1px solid var(--line);border-radius:10px;color:var(--text);padding:10px;font:inherit"></textarea>`);
  const [row, ok] = btnsRow('提交', true); c.append(row);
  ok.onclick = async () => {
    try { await post('/api/enterprise/approval/create', { type: $('#ap-type').value.trim() || '请假', reason: $('#ap-reason').value.trim() }); closeModal(); alert('审批已提交'); }
    catch (e) { alert(e.message); }
  };
}
function entAnnouncement() {
  get('/api/notice').then(j => {
    const n = j.notice || {};
    openModal(`<h3>${escapeHtml(n.title || '企业公告')}</h3><div class="notice-body">${escapeHtml(n.content || '暂无公告')}</div>`);
  });
}
async function entUserList() {
  try {
    const j = await get('/api/enterprise/users');
    const c = openModal(`<h3>用户列表（${j.users.length}）</h3><div id="ul" style="max-height:50vh;overflow-y:auto"></div>`);
    const box = c.querySelector('#ul');
    for (const u of j.users) {
      const d = document.createElement('div'); d.className = 'svc-list-row';
      d.innerHTML = `<span class="val">${escapeHtml(u.nickname)} <small style="color:#999">@${escapeHtml(u.username)}</small></span><span style="color:var(--accent)">${u.balance === -1 ? '∞' : u.balance}元</span>`;
      box.append(d);
    }
  } catch (e) { alert(e.message); }
}
$('#entBack').onclick = () => show('s-main');

// ===== 67音乐 =====
let musicData = [], currentSong = 0, musicMode = 'all';
const musicAudio = new Audio();
function fileUrlById(id) { return fileUrl(id); }
function openMusic() {
  show('s-music');
  loadMusic();
}
async function loadMusic() {
  const box = $('#musicList');
  try {
    musicData = (await get('/api/music/list')).music || [];
    renderMusic();
  } catch (e) { box.innerHTML = '<div class="sec">加载失败：' + escapeHtml(e.message) + '</div>'; }
}
function renderMusic() {
  const box = $('#musicList'); box.innerHTML = '';
  const list = musicMode === 'mine' ? musicData.filter(m => m.liked) : musicData;
  if (!list.length) {
    box.innerHTML = `<div class="sec">${musicMode === 'mine' ? '还没有收藏的歌曲，去「推荐」点 ♥ 收藏' : '还没有音乐，点右上角「＋ 上传」添加歌曲'}</div>`;
    return;
  }
  list.forEach((m, i) => {
    const row = document.createElement('div'); row.className = 'song';
    row.innerHTML = `<div class="song-cover">🎵</div>
      <div class="song-mid"><div class="song-name">${escapeHtml(m.name)}</div><div class="song-by">${escapeHtml(m.userName)} · ${fmtSize(m.size || 0)}</div></div>
      <button class="song-like" style="color:${m.liked ? '#e5484d' : '#bbb'}">${m.liked ? '❤️' : '🤍'}</button>`;
    row.querySelector('.song-like').onclick = async e => {
      e.stopPropagation();
      try { const j = await post('/api/music/like', { fileId: m.id }); m.liked = j.liked; m.likes = j.likes; e.target.textContent = j.liked ? '❤️' : '🤍'; e.target.style.color = j.liked ? '#e5484d' : '#bbb'; } catch (err) {}
    };
    row.onclick = () => playSong(musicData.indexOf(m));
    box.append(row);
  });
}
let musicLoadToken = 0;
function playSong(idx) {
  if (!musicData.length) return;
  currentSong = (idx + musicData.length) % musicData.length;
  const m = musicData[currentSong];
  const token = ++musicLoadToken;
  try { musicAudio.pause(); } catch (e) {}
  $('#mpName').textContent = m.name; $('#mpBy').textContent = m.userName;
  $('#mpPlay').textContent = '⏸'; $('#musicPlayer').hidden = false;
  musicAudio.src = fileUrlById(m.id);
  musicAudio.load();
  const onReady = () => {
    if (token !== musicLoadToken) return;
    musicAudio.removeEventListener('canplay', onReady);
    const p = musicAudio.play();
    if (p && p.catch) p.catch(() => {}); // 忽略中断错误，不弹窗
  };
  musicAudio.addEventListener('canplay', onReady);
  setTimeout(() => { if (token === musicLoadToken) { const p = musicAudio.play(); if (p && p.catch) p.catch(() => {}); } }, 400);
}
musicAudio.onended = () => playSong(currentSong + 1);
musicAudio.ontimeupdate = () => {
  if (musicAudio.duration) $('#mpSeek').value = Math.round(musicAudio.currentTime / musicAudio.duration * 100);
};
$('#mpPlay').onclick = () => {
  if (musicAudio.paused) {
    const p = musicAudio.play();
    if (p && p.catch) p.catch(() => {});
    $('#mpPlay').textContent = '⏸';
  } else { musicAudio.pause(); $('#mpPlay').textContent = '▶️'; }
};
$('#mpPrev').onclick = () => playSong(currentSong - 1);
$('#mpNext').onclick = () => playSong(currentSong + 1);
$('#mpClose').onclick = () => { musicAudio.pause(); $('#musicPlayer').hidden = true; };
$('#mpSeek').oninput = e => { if (musicAudio.duration) musicAudio.currentTime = e.target.value / 100 * musicAudio.duration; };
$('#musicTabs').onclick = e => {
  const b = e.target.closest('.mt'); if (!b) return;
  musicMode = b.dataset.t;
  document.querySelectorAll('#musicTabs .mt').forEach(x => x.classList.toggle('on', x === b));
  renderMusic();
};
$('#musicUpload').onclick = () => $('#musicPick').click();
$('#musicPick').onchange = async e => {
  const f = e.target.files?.[0]; e.target.value = '';
  if (!f) return;
  try {
    const r = await fetch('/api/files?name=' + encodeURIComponent(f.name) + '&kind=music', { method: 'POST', headers: { Authorization: 'Bearer ' + S.token, 'Content-Type': f.type || 'audio/mpeg' }, body: f });
    const j = await r.json(); if (!r.ok) throw new Error(j.error || '上传失败');
    alert('上传成功：' + f.name); loadMusic();
  } catch (err) { alert('上传失败：' + err.message); }
};
$('#musicBack').onclick = () => { musicAudio.pause(); show('s-main'); renderMoments(); };

// ===== 小程序中心 =====
let miniPage = 'home';
const MINI_APPS = [
  { id: 'vote', ic: '🗳️', name: '群投票', color: 'linear-gradient(135deg,#07c160,#06ad56)' },
  { id: 'ledger', ic: '📒', name: '记账本', color: 'linear-gradient(135deg,#4f8cff,#2f6fd9)' },
  { id: 'weather', ic: '☀️', name: '天气', color: 'linear-gradient(135deg,#ffb03a,#ff7b3a)' },
  { id: 'game', ic: '🎮', name: '小游戏', color: 'linear-gradient(135deg,#a855f7,#7b3fd9)' },
  { id: 'todo', ic: '✅', name: '待办', color: 'linear-gradient(135deg,#f0568a,#c33d6a)' },
];
function openMiniApps(page) {
  miniPage = page || 'home';
  show('s-mini');
  renderMini();
}
function renderMini() {
  const body = $('#miniBody'); body.innerHTML = '';
  const titles = { home: '🧩 小程序', vote: '群投票', ledger: '记账本', weather: '天气', game: '小游戏', todo: '待办' };
  $('#miniTitle').textContent = titles[miniPage] || '小程序';
  $('#miniActions').innerHTML = miniPage === 'home' ? '' : '<button id="mini-home">🏠</button>';
  if ($('#mini-home')) $('#mini-home').onclick = () => openMiniApps('home');
  if (miniPage === 'home') {
    const grid = document.createElement('div'); grid.className = 'mini-grid'; grid.style.cssText = 'margin:12px;padding:12px 0';
    for (const a of MINI_APPS) {
      const b = document.createElement('button'); b.className = 'mini-app';
      b.innerHTML = `<span class="ma-ic" style="background:${a.color}">${a.ic}</span><span class="ma-name">${a.name}</span>`;
      b.onclick = () => openMiniApps(a.id);
      grid.append(b);
    }
    body.append(grid);
    return;
  }
  if (miniPage === 'vote') return miniVote(body);
  if (miniPage === 'ledger') return miniLedger(body);
  if (miniPage === 'weather') return miniWeather(body);
  if (miniPage === 'game') return miniGame(body);
  if (miniPage === 'todo') return miniTodo(body);
}

// --- 群投票 ---
async function miniVote(body) {
  const hash = location.hash.match(/vote=([^&]+)/);
  if (hash) {
    // 查看投票
    try {
      const v = await get('/api/vote/view?id=' + encodeURIComponent(hash[1]));
      const card = document.createElement('div'); card.className = 'svc-card';
      let html = `<h3>${escapeHtml(v.question)}</h3><div class="ri-last" style="margin:6px 0 14px">发起人：${escapeHtml(v.creatorName)} · ${v.total} 人参与</div>`;
      v.options.forEach((o, i) => {
        const cnt = v.counts[i] || 0;
        const pct = v.total ? Math.round(cnt / v.total * 100) : 0;
        html += `<div class="vote-opt ${v.myVote === i ? 'sel' : ''}" data-i="${i}"><span style="flex:1">${escapeHtml(o)}${v.myVote === i ? ' ✅' : ''}</span><b>${cnt} 票 ${pct}%</b><div class="vote-bar" style="width:100%"><i style="width:${pct}%"></i></div></div>`;
      });
      card.innerHTML = html; body.append(card);
      card.querySelectorAll('.vote-opt').forEach(el => {
        el.onclick = async () => {
          if (v.closed) { alert('投票已结束'); return; }
          try { await post('/api/vote/pick', { id: v.id, opt: +el.dataset.i }); miniVote(body); }
          catch (e) { alert(e.message); }
        };
      });
      const back = document.createElement('button'); back.className = 'moment-compose';
      back.style.cssText = 'width:calc(100% - 32px);margin:8px 16px'; back.textContent = '返回投票列表';
      back.onclick = () => { location.hash = ''; miniVote(body); };
      body.append(back);
    } catch (e) { body.innerHTML = '<div class="sec">投票加载失败：' + escapeHtml(e.message) + '</div>'; }
    return;
  }
  // 发起投票
  const card = document.createElement('div'); card.className = 'svc-card';
  card.innerHTML = `<h3>发起投票</h3>
    <input type="text" id="v-q" placeholder="投票问题（如：今晚吃啥？）">
    <div id="v-opts"></div>
    <button class="ghost" id="v-add" style="margin:6px 0">＋ 添加选项</button>
    <button class="primary" id="v-create" style="width:100%">发起投票</button>`;
  body.append(card);
  const optsBox = $('#v-opts');
  const addOpt = (val) => { const i = optsBox.children.length; const inp = document.createElement('input'); inp.type = 'text'; inp.className = 'v-opt'; inp.placeholder = '选项 ' + (i + 1); inp.value = val || ''; optsBox.append(inp); };
  addOpt(); addOpt();
  $('#v-add').onclick = () => { if (optsBox.children.length < 10) addOpt(); };
  $('#v-create').onclick = async () => {
    const q = $('#v-q').value.trim();
    const options = [...optsBox.querySelectorAll('.v-opt')].map(i => i.value.trim()).filter(Boolean);
    if (!q || options.length < 2) { alert('请填问题和至少两个选项'); return; }
    const conv = S.conv ? S.conv.id : '';
    try {
      const j = await post('/api/vote/create', { question: q, options, conv });
      // 发一条投票消息到当前会话（如果有）
      if (S.conv) {
        const payload = JSON.stringify({ voteId: j.id, question: q });
        const mj = await post('/api/messages/send', { conv: S.conv.id, type: 'vote', text: payload });
        S.sent.add(mj.msg.id); onIncoming(mj.msg);
      }
      alert('投票已发起');
      location.hash = 'vote=' + j.id; miniVote(body);
    } catch (e) { alert(e.message); }
  };
}

// --- 记账本 ---
async function miniLedger(body) {
  try {
    const [lst, st] = await Promise.all([get('/api/ledger/list'), get('/api/ledger/stats')]);
    const income = st.stats.filter(x => x.kind === 'income').reduce((a, b) => a + b.total, 0);
    const expense = st.stats.filter(x => x.kind === 'expense').reduce((a, b) => a + b.total, 0);
    const card = document.createElement('div'); card.className = 'svc-card';
    card.innerHTML = `<div style="display:flex;justify-content:space-around;text-align:center">
        <div><div style="font-size:12px;color:#888">本月收入</div><div style="font-size:22px;color:var(--accent);font-weight:700">${income}</div></div>
        <div><div style="font-size:12px;color:#888">本月支出</div><div style="font-size:22px;color:var(--bad);font-weight:700">${expense}</div></div>
        <div><div style="font-size:12px;color:#888">结余</div><div style="font-size:22px;font-weight:700">${income - expense}</div></div>
      </div>`;
    body.append(card);
    const add = document.createElement('div'); add.className = 'svc-card';
    add.innerHTML = `<div style="display:flex;gap:8px;margin-bottom:8px">
        <button class="ghost lg-kind on" data-k="expense" style="flex:1">支出</button>
        <button class="ghost lg-kind" data-k="income" style="flex:1">收入</button>
      </div>
      <input type="number" id="lg-amt" placeholder="金额" inputmode="numeric">
      <input type="text" id="lg-cat" placeholder="分类（餐饮/交通/购物…）">
      <input type="text" id="lg-note" placeholder="备注（可选）">
      <button class="primary" id="lg-add" style="width:100%">记一笔</button>`;
    body.append(add);
    let kind = 'expense';
    add.querySelectorAll('.lg-kind').forEach(b => b.onclick = () => { kind = b.dataset.k; add.querySelectorAll('.lg-kind').forEach(x => x.classList.toggle('on', x === b)); });
    $('#lg-add').onclick = async () => {
      const amount = Math.floor(+$('#lg-amt').value);
      if (!amount) { alert('请输入金额'); return; }
      try { await post('/api/ledger/add', { kind, amount, category: $('#lg-cat').value.trim() || '其它', note: $('#lg-note').value.trim() }); miniLedger(body); }
      catch (e) { alert(e.message); }
    };
    const list = document.createElement('div'); list.className = 'svc-card';
    list.innerHTML = '<h3 style="margin-bottom:8px">最近记录</h3>';
    if (!lst.items.length) list.innerHTML += '<div class="sec">还没有记录</div>';
    for (const it of lst.items) {
      const row = document.createElement('div'); row.className = 'ledger-row';
      row.innerHTML = `<span style="font-size:20px">${it.kind === 'income' ? '💰' : '💸'}</span><span class="lr-cat">${escapeHtml(it.category)}<div class="ri-last" style="font-size:12px">${escapeHtml(it.note || '')} · ${fmtTime(it.created)}</div></span><span class="lr-amt ${it.kind}">${it.kind === 'income' ? '+' : '-'}${it.amount}</span>`;
      list.append(row);
    }
    body.append(list);
  } catch (e) { body.innerHTML = '<div class="sec">加载失败：' + escapeHtml(e.message) + '</div>'; }
}

// --- 天气 ---
async function miniWeather(body) {
  const card = document.createElement('div');
  card.innerHTML = `<div class="svc-card">
    <input type="text" id="wt-city" placeholder="输入城市名（如：北京）" value="北京">
    <button class="primary" id="wt-go" style="width:100%">查询天气</button>
  </div><div id="wt-result"></div>`;
  body.append(card);
  const query = async () => {
    const city = $('#wt-city').value.trim() || '北京';
    const res = $('#wt-result'); res.innerHTML = '<div class="sec">查询中…</div>';
    try {
      // 用 Open-Meteo 免费 API（先地理编码再天气）
      const geo = await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=zh`).then(r => r.json());
      if (!geo.results || !geo.results.length) { res.innerHTML = '<div class="sec">找不到该城市</div>'; return; }
      const { latitude, longitude, name } = geo.results[0];
      const w = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${latitude}&longitude=${longitude}&current=temperature_2m,weather_code&daily=temperature_2m_max,temperature_2m_min&timezone=auto`).then(r => r.json());
      const codes = { 0: '☀️ 晴', 1: '🌤️ 多云', 2: '⛅ 多云', 3: '☁️ 阴', 45: '🌫️ 雾', 51: '🌦️ 小雨', 61: '🌧️ 中雨', 80: '🌦️ 阵雨', 95: '⛈️ 雷阵雨' };
      const desc = codes[w.current.weather_code] || '🌤️';
      const shareText = `${name} ${Math.round(w.current.temperature_2m)}°C ${desc}，今日 ${Math.round(w.daily.temperature_2m_min[0])}~${Math.round(w.daily.temperature_2m_max[0])}°C`;
      res.innerHTML = `<div class="weather-card">
        <div class="weather-city">${escapeHtml(name)}</div>
        <div class="weather-temp">${Math.round(w.current.temperature_2m)}°</div>
        <div class="weather-desc">${desc} · 今日 ${Math.round(w.daily.temperature_2m_min[0])}~${Math.round(w.daily.temperature_2m_max[0])}°C</div>
      </div><button class="moment-compose" id="wt-share" style="width:calc(100% - 32px);margin:12px 16px;text-align:center">📤 分享到聊天</button>`;
      $('#wt-share').onclick = () => {
        if (!S.conv) { alert('请先进入一个聊天'); return; }
        post('/api/messages/send', { conv: S.conv.id, type: 'text', text: '🌤️ ' + shareText }).then(j => { S.sent.add(j.msg.id); onIncoming(j.msg); show('s-chat'); });
      };
    } catch (e) { res.innerHTML = '<div class="sec">查询失败：' + escapeHtml(e.message) + '（需要网络）</div>'; }
  };
  $('#wt-go').onclick = query;
  query();
}

// --- 小游戏 ---
function miniGame(body) {
  const card = document.createElement('div'); card.className = 'svc-card';
  card.innerHTML = `<div class="mini-grid" style="grid-template-columns:repeat(3,1fr)">
    <button class="mini-app" id="g-2048"><span class="ma-ic" style="background:linear-gradient(135deg,#ffb03a,#ff7b3a)">🔢</span><span class="ma-name">2048</span></button>
    <button class="mini-app" id="g-guess"><span class="ma-ic" style="background:linear-gradient(135deg,#4f8cff,#2f6fd9)">🤔</span><span class="ma-name">猜数字</span></button>
    <button class="mini-app" id="g-rps"><span class="ma-ic" style="background:linear-gradient(135deg,#a855f7,#7b3fd9)">✊</span><span class="ma-name">猜拳</span></button>
    <button class="mini-app" id="g-snake"><span class="ma-ic" style="background:linear-gradient(135deg,#07c160,#059a4b)">🐍</span><span class="ma-name">贪吃蛇</span></button>
    <button class="mini-app" id="g-mine"><span class="ma-ic" style="background:linear-gradient(135deg,#e5484d,#c33d42)">💣</span><span class="ma-name">扫雷</span></button>
    <button class="mini-app" id="g-24"><span class="ma-ic" style="background:linear-gradient(135deg,#f5a623,#d68910)">➗</span><span class="ma-name">24点</span></button>
  </div>`;
  body.append(card);
  $('#g-2048').onclick = () => game2048(body);
  $('#g-guess').onclick = () => gameGuess(body);
  $('#g-rps').onclick = () => gameRps(body);
  $('#g-snake').onclick = () => gameSnake(body);
  $('#g-mine').onclick = () => gameMine(body);
  $('#g-24').onclick = () => game24(body);
}
function game2048(body) {
  body.innerHTML = '';
  const wrap = document.createElement('div'); wrap.className = 'svc-card';
  wrap.innerHTML = `<h3>2048 <span id="g-score" style="float:right;color:var(--accent)">0</span></h3>
    <div class="game-board" id="gb"></div>
    <div class="ri-last" style="text-align:center;margin-top:8px">点击格子或用方向键滑动合并，目标 2048</div>`;
  body.append(wrap);
  let grid = Array(16).fill(0), score = 0;
  const spawn = () => { const empty = grid.map((v, i) => v ? -1 : i).filter(i => i >= 0); if (!empty.length) return; grid[empty[Math.floor(Math.random() * empty.length)]] = Math.random() < .9 ? 2 : 4; };
  const draw = () => {
    const board = $('#gb'); board.innerHTML = '';
    grid.forEach(v => { const c = document.createElement('div'); c.className = 'game-cell'; c.textContent = v || ''; if (v >= 4) c.style.background = v >= 128 ? '#edc22e' : v >= 32 ? '#f2b179' : '#f9f6f2'; board.append(c); });
    $('#g-score').textContent = score;
  };
  const slide = dir => {
    let moved = false;
    for (let i = 0; i < 4; i++) {
      let line = [];
      for (let j = 0; j < 4; j++) { const idx = dir === 'left' || dir === 'right' ? i * 4 + (dir === 'left' ? j : 3 - j) : (dir === 'up' ? j : 3 - j) * 4 + i; line.push(grid[idx]); }
      let vals = line.filter(v => v);
      if (dir === 'right' || dir === 'down') vals.reverse();
      const merged = [];
      for (let k = 0; k < vals.length; k++) { if (vals[k] === vals[k + 1]) { merged.push(vals[k] * 2); score += vals[k] * 2; k++; } else merged.push(vals[k]); }
      if (dir === 'right' || dir === 'down') merged.reverse();
      while (merged.length < 4) merged.push(0);
      merged.forEach((v, j) => { const idx = dir === 'left' || dir === 'right' ? i * 4 + (dir === 'left' ? j : 3 - j) : (dir === 'up' ? j : 3 - j) * 4 + i; if (grid[idx] !== v) moved = true; grid[idx] = v; });
    }
    if (moved) { spawn(); draw(); }
  };
  const handler = e => { const map = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' }; if (map[e.key]) { e.preventDefault(); slide(map[e.key]); } };
  window.addEventListener('keydown', handler);
  wrap.querySelector('.ri-last').innerHTML = '点击下面按钮滑动：<button class="ghost" data-d="left">←</button> <button class="ghost" data-d="up">↑</button> <button class="ghost" data-d="down">↓</button> <button class="ghost" data-d="right">→</button>';
  wrap.querySelectorAll('[data-d]').forEach(b => b.onclick = () => slide(b.dataset.d));
  spawn(); spawn(); draw();
}
function gameGuess(body) {
  body.innerHTML = '';
  const card = document.createElement('div'); card.className = 'svc-card';
  const target = Math.floor(Math.random() * 100) + 1;
  card.innerHTML = `<h3>猜数字（1-100）</h3><input type="number" id="gg-in" placeholder="输入你猜的数字"><button class="primary" id="gg-ok" style="width:100%">猜</button><div id="gg-res" style="margin-top:12px;min-height:24px"></div>`;
  body.append(card);
  let tries = 0;
  $('#gg-ok').onclick = () => {
    const n = +$('#gg-in').value; tries++;
    const res = $('#gg-res');
    if (n === target) res.innerHTML = `🎉 猜对了！用了 ${tries} 次`;
    else res.textContent = n < target ? '📈 太小了，再大点' : '📉 太大了，再小点';
  };
}
function gameRps(body) {
  body.innerHTML = '';
  const card = document.createElement('div'); card.className = 'svc-card';
  card.innerHTML = `<h3>猜拳（你 vs 电脑）</h3><div style="display:flex;gap:10px;justify-content:center;margin:16px 0">
    <button class="ghost rps" data-v="0" style="font-size:28px">✊</button>
    <button class="ghost rps" data-v="1" style="font-size:28px">✌️</button>
    <button class="ghost rps" data-v="2" style="font-size:28px">🖐️</button>
  </div><div id="rps-res" style="text-align:center;font-size:16px;min-height:30px"></div>`;
  body.append(card);
  const names = ['石头', '剪刀', '布'];
  card.querySelectorAll('.rps').forEach(b => b.onclick = () => {
    const me = +b.dataset.v, cpu = Math.floor(Math.random() * 3);
    const win = (me - cpu + 3) % 3 === 1;
    $('#rps-res').innerHTML = `你：${names[me]} ${b.textContent}<br>电脑：${names[cpu]} ${['✊','✌️','🖐️'][cpu]}<br><b style="color:${me === cpu ? '#888' : win ? 'var(--accent)' : 'var(--bad)'}">${me === cpu ? '平局' : win ? '你赢了 🎉' : '你输了'}</b>`;
  });
}

// 贪吃蛇
function gameSnake(body) {
  body.innerHTML = '';
  const card = document.createElement('div'); card.className = 'svc-card';
  card.innerHTML = `<h3>🐍 贪吃蛇 <span id="sn-score" style="float:right;color:var(--accent)">0</span></h3>
    <canvas id="sn-canvas" width="240" height="240" style="width:100%;max-width:280px;background:#1a1a1a;border-radius:8px;display:block;margin:auto"></canvas>
    <div style="display:flex;gap:6px;justify-content:center;margin-top:10px">
      <button class="ghost snd" data-d="up">↑</button><button class="ghost snd" data-d="left">←</button><button class="ghost snd" data-d="down">↓</button><button class="ghost snd" data-d="right">→</button>
    </div><div class="ri-last" style="text-align:center;margin-top:6px">方向键或按钮控制</div>`;
  body.append(card);
  const cv = $('#sn-canvas'), ctx = cv.getContext('2d');
  const N = 16, cell = 240 / N;
  let snake = [{x:8,y:8},{x:7,y:8},{x:6,y:8}], dir = {x:1,y:0}, nextDir = {x:1,y:0}, food = {x:12,y:8}, score = 0, timer = null;
  const placeFood = () => { do { food = { x: Math.floor(Math.random()*N), y: Math.floor(Math.random()*N) }; } while (snake.some(s => s.x === food.x && s.y === food.y)); };
  const draw = () => {
    ctx.fillStyle = '#1a1a1a'; ctx.fillRect(0,0,240,240);
    ctx.fillStyle = '#e5484d'; ctx.fillRect(food.x*cell+2, food.y*cell+2, cell-4, cell-4);
    snake.forEach((s,i) => { ctx.fillStyle = i===0 ? '#07c160' : '#4f8cff'; ctx.fillRect(s.x*cell+1, s.y*cell+1, cell-2, cell-2); });
  };
  const step = () => {
    dir = nextDir;
    const head = { x: snake[0].x + dir.x, y: snake[0].y + dir.y };
    if (head.x<0||head.x>=N||head.y<0||head.y>=N||snake.some(s=>s.x===head.x&&s.y===head.y)) { clearInterval(timer); ctx.fillStyle='#fff';ctx.font='20px sans-serif';ctx.fillText('游戏结束!',70,120); return; }
    snake.unshift(head);
    if (head.x===food.x&&head.y===food.y) { score+=10; $('#sn-score').textContent=score; placeFood(); }
    else snake.pop();
    draw();
  };
  const setDir = d => { const m={up:{x:0,y:-1},down:{x:0,y:1},left:{x:-1,y:0},right:{x:1,y:0}}; const nd=m[d]; if(nd && !(nd.x===-dir.x&&nd.y===-dir.y)) nextDir=nd; };
  card.querySelectorAll('.snd').forEach(b=>b.onclick=()=>setDir(b.dataset.d));
  window.__snHandler = e => { const m={ArrowUp:'up',ArrowDown:'down',ArrowLeft:'left',ArrowRight:'right'}; if(m[e.key]){e.preventDefault();setDir(m[e.key]);} };
  window.addEventListener('keydown', window.__snHandler);
  draw(); timer = setInterval(step, 160);
}

// 扫雷
function gameMine(body) {
  body.innerHTML = '';
  const card = document.createElement('div'); card.className = 'svc-card';
  card.innerHTML = `<h3>💣 扫雷 <span id="mn-state" style="float:right;font-size:14px;color:var(--sub)">进行中</span></h3>
    <div id="mn-grid" style="display:grid;grid-template-columns:repeat(8,1fr);gap:2px;max-width:320px;margin:auto"></div>
    <button class="ghost" id="mn-reset" style="width:100%;margin-top:10px">重新开始</button>`;
  body.append(card);
  const R=8,C=8,M=10;
  let grid=[], revealed=0, over=false;
  const init = () => {
    grid = Array(R*C).fill(0).map(()=>({mine:false,adj:0,rev:false,flag:false}));
    const cells = [...Array(R*C).keys()].sort(()=>Math.random()-.5).slice(0,M);
    cells.forEach(i=>grid[i].mine=true);
    grid.forEach((c,i)=>{ if(!c.mine){ const x=i%C,y=Math.floor(i/C); let n=0; for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){const nx=x+dx,ny=y+dy;if(nx>=0&&nx<C&&ny>=0&&ny<R&&grid[ny*C+nx].mine)n++;} c.adj=n; }});
    revealed=0; over=false; $('#mn-state').textContent='进行中'; draw();
  };
  const draw = () => {
    const g=$('#mn-grid'); g.innerHTML='';
    grid.forEach((c,i)=>{ const b=document.createElement('button'); b.style.cssText='aspect-ratio:1;border-radius:4px;font-size:12px;font-weight:700;border:1px solid #ddd;background:'+(c.rev?'#f0f0f0':'#4f8cff');
      b.textContent = c.flag?'🚩':(c.rev?(c.mine?'💣':(c.adj||'')):'');
      b.onclick=()=>{ if(over||c.flag)return; if(c.mine){over=true;c.rev=true;$('#mn-state').textContent='💥 失败';grid.forEach(x=>{if(x.mine)x.rev=true});draw();return;} reveal(i); };
      b.oncontextmenu=e=>{e.preventDefault();if(!over&&!c.rev){c.flag=!c.flag;draw();}};
      g.append(b); });
  };
  const reveal = i => { const c=grid[i]; if(c.rev)return; c.rev=true; revealed++; if(c.adj===0){ const x=i%C,y=Math.floor(i/C); for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){const nx=x+dx,ny=y+dy;if(nx>=0&&nx<C&&ny>=0&&ny<R&&!grid[ny*C+nx].rev)reveal(ny*C+nx);} } if(revealed===R*C-M){over=true;$('#mn-state').textContent='🎉 成功';} draw(); };
  $('#mn-reset').onclick=init; init();
}

// 24点
function game24(body) {
  body.innerHTML = '';
  const card = document.createElement('div'); card.className = 'svc-card';
  card.innerHTML = `<h3>➗ 24点</h3><div class="ri-last" style="margin:8px 0">用加减乘除和括号让4个数字算出24</div>
    <div id="g24-nums" style="display:flex;gap:10px;justify-content:center;font-size:28px;font-weight:700;margin:16px 0;color:var(--accent)"></div>
    <input type="text" id="g24-in" placeholder="输入算式，如 (1+2)*3*4">
    <button class="primary" id="g24-ok" style="width:100%">验证</button>
    <div id="g24-res" style="margin-top:12px;text-align:center;min-height:24px"></div>
    <button class="ghost" id="g24-new" style="width:100%;margin-top:8px">换一组</button>`;
  body.append(card);
  let nums=[];
  const gen = () => { nums=Array(4).fill(0).map(()=>Math.floor(Math.random()*9)+1); $('#g24-nums').textContent=nums.join('  '); };
  $('#g24-new').onclick=()=>{gen();$('#g24-res').textContent='';};
  $('#g24-ok').onclick=()=>{
    const expr=$('#g24-in').value.trim();
    if(!/^[\d+\-*/().\s]+$/.test(expr)){$('#g24-res').textContent='只能输入数字和 +-*/()';return;}
    let val; try{val=Function('"use strict";return ('+expr+')')();}catch(e){$('#g24-res').textContent='算式无效';return;}
    const used=nums.slice();
    // 粗略检查用到的数字（顺序无关）
    const inputNums=(expr.match(/\d+/g)||[]).map(Number).sort();
    if(JSON.stringify(inputNums)!==JSON.stringify(used.slice().sort())){ $('#g24-res').textContent='要把4个数字都用上哦'; return; }
    $('#g24-res').innerHTML = Math.abs(val-24)<1e-6 ? '<b style="color:var(--accent)">🎉 正确！等于24</b>' : `<span style="color:var(--bad)">结果是 ${val}，不是24</span>`;
  };
  gen();
}

// --- 待办 ---
async function miniTodo(body) {
  try {
    const j = await get('/api/todo/list');
    const card = document.createElement('div'); card.className = 'svc-card';
    card.innerHTML = `<h3>新建待办</h3><input type="text" id="td-title" placeholder="要做的事…"><button class="primary" id="td-add" style="width:100%">添加</button>`;
    body.append(card);
    $('#td-add').onclick = async () => {
      const title = $('#td-title').value.trim(); if (!title) return;
      try { await post('/api/todo/add', { title, conv: S.conv ? S.conv.id : '' }); miniTodo(body); } catch (e) { alert(e.message); }
    };
    const list = document.createElement('div'); list.className = 'svc-card';
    list.innerHTML = '<h3 style="margin-bottom:8px">我的待办</h3>';
    if (!j.items.length) list.innerHTML += '<div class="sec">还没有待办</div>';
    for (const t of j.items) {
      const row = document.createElement('div'); row.className = 'todo-row' + (t.done ? ' done' : '');
      row.innerHTML = `<input type="checkbox" class="td-chk" ${t.done ? 'checked' : ''}><span class="todo-title">${escapeHtml(t.title)}</span><button class="td-del" style="color:var(--bad)">✕</button>`;
      row.querySelector('.td-chk').onchange = async e => { await post('/api/todo/update', { id: t.id, done: e.target.checked ? 1 : 0 }); miniTodo(body); };
      row.querySelector('.td-del').onclick = async () => { await post('/api/todo/delete', { id: t.id }); miniTodo(body); };
      list.append(row);
    }
    body.append(list);
  } catch (e) { body.innerHTML = '<div class="sec">加载失败：' + escapeHtml(e.message) + '</div>'; }
}
$('#miniBack').onclick = () => show('s-main');

function openVideoFeed() {
  show('s-video');
  loadVideos();
}
async function loadVideos() {
  const feed = $('#videoFeed');
  try {
    const j = await get('/api/videos');
    videoList = j.videos || [];
    feed.innerHTML = '';
    if (!videoList.length) {
      feed.innerHTML = '<div class="video-item"><div class="video-empty">📹 还没有视频<br>点右上角「＋ 发布」上传第一个视频</div></div>';
      return;
    }
    for (let i = 0; i < videoList.length; i++) feed.append(videoEl(videoList[i], i));
    // 自动播放第一个
    setTimeout(() => playVisibleVideos(), 200);
  } catch (e) { feed.innerHTML = '<div class="video-item"><div class="video-empty">加载失败：' + escapeHtml(e.message) + '</div></div>'; }
}
function videoEl(v, idx) {
  const el = document.createElement('div'); el.className = 'video-item'; el.dataset.idx = idx;
  const video = document.createElement('video');
  video.src = v.url ? fileUrl(v.url.split('/').pop()) : '';
  video.loop = true; video.muted = true; video.playsInline = true; video.preload = 'auto';
  video.poster = '';
  el.append(video);
  // 点视频画面切换播放/暂停
  video.onclick = () => { if (video.paused) video.play().catch(() => {}); else video.pause(); };
  const side = document.createElement('div'); side.className = 'video-side';
  // 静音切换
  const snd = document.createElement('button');
  snd.innerHTML = `<span class="vic-ic">🔇</span><span>声音</span>`;
  snd.onclick = () => {
    video.muted = !video.muted;
    snd.querySelector('.vic-ic').textContent = video.muted ? '🔇' : '🔊';
    snd.querySelector('span:last-child').textContent = video.muted ? '已静音' : '有声';
  };
  side.append(snd);
  const like = document.createElement('button');
  like.innerHTML = `<span class="vic-ic">${v.liked ? '❤️' : '🤍'}</span><span>${v.likes}</span>`;
  like.onclick = async () => {
    try { const j = await post('/api/videos/like', { videoId: v.id }); v.liked = j.liked; v.likes = j.likes; like.innerHTML = `<span class="vic-ic">${j.liked ? '❤️' : '🤍'}</span><span>${j.likes}</span>`; } catch (e) {}
  };
  const cm = document.createElement('button');
  cm.innerHTML = `<span class="vic-ic">💬</span><span>${v.comments.length}</span>`;
  cm.onclick = () => videoCommentPanel(v, () => loadVideos());
  side.append(like, cm);
  el.append(side);
  const info = document.createElement('div'); info.className = 'video-info';
  info.innerHTML = `<div class="vi-name">@${escapeHtml(v.userName)}</div><div class="vi-cap">${escapeHtml(v.caption)}</div>`;
  el.append(info);
  return el;
}
function playVisibleVideos() {
  document.querySelectorAll('#videoFeed video').forEach(v => {
    const r = v.getBoundingClientRect();
    if (r.top < window.innerHeight && r.bottom > 0) { if (v.paused) v.play().catch(() => {}); }
    else if (!v.paused) v.pause();
  });
}
$('#videoFeed').addEventListener('scroll', () => { clearTimeout(window.__vidScroll); window.__vidScroll = setTimeout(playVisibleVideos, 150); }, { passive: true });
function videoCommentPanel(v, refresh) {
  const m = openModal(`<h3>评论 ${v.comments.length}</h3><div id="vcm-list" style="max-height:320px;overflow-y:auto;margin-bottom:10px"></div>
    <div style="display:flex;gap:8px"><input type="text" id="vcm-input" placeholder="说点什么…" style="flex:1;background:var(--panel2);border:1px solid var(--line);border-radius:10px;padding:10px;color:var(--text);outline:none"><button class="primary" id="vcm-send">发送</button></div>`);
  const list = $('#vcm-list');
  if (!v.comments.length) list.innerHTML = '<div class="sec">还没有评论</div>';
  for (const cm of v.comments) { const d = document.createElement('div'); d.className = 'moment-comment'; d.style.padding = '8px 0'; d.textContent = cm.userName + '：' + cm.text; list.append(d); }
  $('#vcm-send').onclick = async () => {
    const text = $('#vcm-input').value.trim();
    if (!text) return;
    try { await post('/api/videos/comment', { videoId: v.id, text }); closeModal(); if (refresh) refresh(); } catch (e) { alert(e.message); }
  };
  setTimeout(() => { const i = $('#vcm-input'); if (i) i.focus(); }, 100);
}
$('#videoUpload').onclick = () => $('#videoPick').click();
$('#videoPick').onchange = async e => {
  const f = e.target.files?.[0]; e.target.value = '';
  if (!f) return;
  try {
    const r = await fetch(`/api/files?name=${encodeURIComponent(f.name)}&kind=video`, { method: 'POST', headers: { Authorization: 'Bearer ' + S.token, 'Content-Type': f.type || 'video/mp4' }, body: f });
    const j = await r.json(); if (!r.ok) throw new Error(j.error || '上传失败');
    const caption = prompt('给视频加个说明（可留空）：') || '';
    await post('/api/videos/upload', { fileId: j.id, caption });
    alert('发布成功'); loadVideos();
  } catch (err) { alert('发布失败：' + err.message); }
};
$('#videoBack').onclick = () => { show('s-main'); renderMoments(); };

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
function drawQr(box, payload) {
  box.innerHTML = '';
  if (typeof QRCode !== 'undefined') {
    try {
      if (typeof QRCode.toCanvas === 'function') {
        QRCode.toCanvas(payload, { width: 180, margin: 1 }, (err, canvas) => { if (!err) box.append(canvas); else box.innerHTML = '<div class="sec">二维码生成失败</div>'; });
      } else {
        new QRCode(box, { text: payload, width: 180, height: 180, colorDark: '#111', colorLight: '#fff', correctLevel: QRCode.CorrectLevel ? QRCode.CorrectLevel.M : undefined });
      }
    } catch (e) { box.innerHTML = '<div class="sec">二维码生成失败：' + escapeHtml(e.message) + '</div>'; }
  } else {
    box.innerHTML = '<div class="sec">二维码库加载失败，请让对方直接输入用户名 @' + escapeHtml(S.me.username) + '</div>';
  }
}
function showQrModal(mode) {
  const me = S.me;
  let cur = mode === 'add' ? 'add' : 'pay';
  const c = openModal(`<h3>我的二维码</h3>
    <div class="tabs" id="qr-tabs" style="border:1px solid var(--line);border-radius:10px;margin-bottom:12px">
      <button class="tab ${cur === 'pay' ? 'on' : ''}" data-t="pay">收款码</button>
      <button class="tab ${cur === 'add' ? 'on' : ''}" data-t="add">加好友</button>
    </div>
    <div style="text-align:center">
      <div id="qr-box" style="display:inline-block;background:#fff;padding:10px;border-radius:10px"></div>
      <div class="ri-last" style="margin-top:8px" id="qr-tip"></div>
    </div>`);
  const [row, ok] = btnsRow('关闭', false);
  c.append(row);
  const render = () => {
    document.querySelectorAll('#qr-tabs .tab').forEach(b => b.classList.toggle('on', b.dataset.t === cur));
    if (cur === 'pay') { drawQr($('#qr-box'), 'qlpay:' + me.username); $('#qr-tip').textContent = '转账给 @' + me.username; }
    else { drawQr($('#qr-box'), 'qladd:' + me.username); $('#qr-tip').textContent = '扫码加好友：' + me.nickname; }
  };
  $('#qr-tabs').onclick = e => { const b = e.target.closest('.tab'); if (b) { cur = b.dataset.t; render(); } };
  render();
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
            if (code && code.data) {
              const data = code.data;
              if (data.indexOf('qlpay:') === 0 || data.indexOf('qladd:') === 0) {
                stopped = true; // 立刻停止扫描循环
                if (scanStream) { scanStream.getTracks().forEach(t => t.stop()); scanStream = null; }
                video.pause();
                $('#scan-result').textContent = '✅ 扫码完成';
                $('#scan-video').style.display = 'none';
                const username = data.slice(6);
                setTimeout(() => {
                  closeModal();
                  if (data.indexOf('qlpay:') === 0) payByUsername(username);
                  else scanAddFriend(username);
                }, 500);
                return;
              }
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

let statusPresetsCache = null;
function broadcastModal() {
  const c = openModal(`<h3>📢 公众号群发</h3>
    <div class="sec" style="padding:2px 0">以公众号身份给所有用户推送一条消息</div>
    <textarea id="bc-text" placeholder="群发内容…" style="width:100%;min-height:90px;background:var(--panel2);border:1px solid var(--line);border-radius:10px;color:var(--text);padding:10px;font:inherit;resize:vertical"></textarea>`);
  const [row, ok] = btnsRow('群发', true);
  c.append(row);
  ok.onclick = async () => {
    const text = $('#bc-text').value.trim();
    if (!text) { alert('请输入内容'); return; }
    try {
      const j = await post('/api/official/broadcast', { text });
      closeModal();
      alert('群发成功，已发送给 ' + j.sent + ' 位用户');
    } catch (e) { alert(e.message); }
  };
}

async function statusModal() {
  if (!statusPresetsCache) {
    try { statusPresetsCache = (await get('/api/status/presets')).presets; } catch { statusPresetsCache = ['在忙', '摸鱼中', '开心', '勿扰']; }
  }
  const cur = S.me.status;
  const c = openModal(`<h3>设置状态</h3>
    <div class="sec" style="padding:2px 0">选一个状态显示在昵称旁，好友可见</div>
    <div id="st-presets" style="display:flex;flex-wrap:wrap;gap:8px;margin:10px 0"></div>
    <input type="text" id="st-custom" placeholder="或自己写一个（最多20字）" maxlength="20" value="${cur ? escapeHtml(cur) : ''}">
    <div style="display:flex;gap:10px;margin-top:6px">
      <button class="ghost" id="st-clear" style="flex:1">清除状态</button>
      <button class="primary" id="st-save" style="flex:1">保存</button>
    </div>`);
  const box = $('#st-presets');
  for (const p of statusPresetsCache) {
    const b = document.createElement('button'); b.className = 'st-chip' + (p === cur ? ' on' : ''); b.textContent = p;
    b.onclick = () => { $('#st-custom').value = p; box.querySelectorAll('.st-chip').forEach(x => x.classList.remove('on')); b.classList.add('on'); };
    box.append(b);
  }
  $('#st-clear').onclick = async () => {
    try { await post('/api/status/set', { status: '' }); closeModal(); refreshMe().then(() => renderMe()); } catch (e) { alert(e.message); }
  };
  $('#st-save').onclick = async () => {
    const v = $('#st-custom').value.trim();
    try { await post('/api/status/set', { status: v }); closeModal(); refreshMe().then(() => renderMe()); } catch (e) { alert(e.message); }
  };
}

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

// 好友申请列表
async function friendReqModal() {
  const c = openModal('<h3>新的朋友</h3><div id="fr-list" style="max-height:50vh;overflow-y:auto">加载中…</div>');
  const box = c.querySelector('#fr-list');
  try {
    const j = await get('/api/friendreq/list');
    box.innerHTML = '';
    if (!j.requests.length) { box.innerHTML = '<div class="sec">暂无好友申请</div>'; return; }
    for (const r of j.requests) {
      const row = document.createElement('div'); row.className = 'fr-item';
      row.innerHTML = `<div class="avatar">${r.fromAvatar ? `<img src="${fileUrl(r.fromAvatar)}">` : escapeHtml((r.fromName || '?').slice(0, 1))}</div>
        <div class="fr-mid"><div class="ri-name">${escapeHtml(r.fromName)}</div><div class="fr-msg">${escapeHtml(r.message || '请求添加你为好友')} · ${fmtTime(r.created)}</div></div>`;
      if (r.status === 'pending') {
        const btns = document.createElement('div'); btns.className = 'fr-btns';
        const yes = document.createElement('button'); yes.className = 'fr-accept'; yes.textContent = '同意';
        const no = document.createElement('button'); no.className = 'fr-reject'; no.textContent = '拒绝';
        yes.onclick = async () => { try { await post('/api/friendreq/handle', { id: r.id, action: 'accept' }); closeModal(); refreshMain(); alert('已添加 ' + r.fromName + ' 为好友'); } catch (e) { alert(e.message); } };
        no.onclick = async () => { try { await post('/api/friendreq/handle', { id: r.id, action: 'reject' }); friendReqModal(); } catch (e) { alert(e.message); } };
        btns.append(yes, no); row.append(btns);
      } else {
        const st = document.createElement('span'); st.className = 'ri-last';
        st.textContent = r.status === 'accepted' ? '已同意' : '已拒绝';
        row.append(st);
      }
      box.append(row);
    }
  } catch (e) { box.innerHTML = '<div class="sec">加载失败：' + escapeHtml(e.message) + '</div>'; }
}
// 好友申请开关
function friendReqSettingsModal() {
  const cur = S.me && S.me.allowRequests !== false;
  const c = openModal(`<h3>好友申请</h3>
    <div class="sec" style="padding:2px 0">关闭后，别人无法向你发送好友申请</div>
    <div style="display:flex;gap:10px;margin-top:12px">
      <button class="ghost frs" data-v="1" style="flex:1;${cur ? 'border-color:var(--accent);color:var(--accent)' : ''}">✅ 允许</button>
      <button class="ghost frs" data-v="0" style="flex:1;${!cur ? 'border-color:var(--accent);color:var(--accent)' : ''}">🚫 关闭</button>
    </div>`);
  c.querySelectorAll('.frs').forEach(b => b.onclick = async () => {
    const allow = b.dataset.v === '1';
    try {
      await post('/api/friendreq/settings', { allow });
      if (S.me) S.me.allowRequests = allow;
      closeModal(); alert(allow ? '已开启好友申请' : '已关闭好友申请');
    } catch (e) { alert(e.message); }
  });
}

async function scanAddFriend(username) {
  let info;
  try { info = (await get('/api/user/byusername?username=' + encodeURIComponent(username))).user; }
  catch (e) { alert('找不到该用户：@' + username); return; }
  if (info.id === S.me.id) { alert('不能加自己'); return; }
  const isFriend = S.friends.some(f => f.id === info.id);
  const c = openModal(`<div class="profile-page">
    <div class="pp-cover"></div>
    <div class="pp-head">
      <div class="pp-avatar">${info.avatar ? `<img src="${fileUrl(info.avatar)}">` : escapeHtml((info.nickname || '?').slice(0, 1))}</div>
      <div class="pp-name">${escapeHtml(info.nickname)}</div>
      <div class="pp-id">轻聊号：${escapeHtml(info.username)}</div>
      <div class="pp-tags">${info.isOfficial ? '<span class="off-tag">公众号</span>' : ''}${info.isAIAssist ? '<span class="ai-tag">AI</span>' : ''}${info.isAdmin ? '<span class="admin-tag">管理员</span>' : ''}</div>
    </div>
    <div class="pp-info">
      <div class="pp-row"><span>地区</span><span>${escapeHtml(info.region || '未设置')}</span></div>
      <div class="pp-row"><span>状态</span><span>${escapeHtml(info.status || (info.online ? '在线' : '暂无'))}</span></div>
      <div class="pp-row"><span>好友申请</span><span>${info.allowRequests === false ? '已关闭' : '开放中'}</span></div>
    </div>
    ${isFriend ? '<button class="primary pp-add" disabled>已是好友</button>'
      : (info.allowRequests === false ? '<button class="primary pp-add" disabled>对方已关闭好友申请</button>'
      : '<input type="text" id="fr-msg" placeholder="打招呼（可选）" maxlength="50"><button class="primary pp-add" id="fr-send">发送好友申请</button>')}
  </div>`);
  if ($('#fr-send')) $('#fr-send').onclick = async () => {
    try {
      await post('/api/friendreq/send', { username: info.username, message: $('#fr-msg').value.trim() });
      closeModal(); alert('好友申请已发送，等待对方同意');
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
  let realCount = 0;
  for (const f of S.friends) {
    if (f.isAI || f.isOfficial || f.isAIAssist) continue; // 系统账号不能拉进群
    realCount++;
    const lb = document.createElement('label');
    lb.innerHTML = `<input type="checkbox" value="${f.id}"><span class="avatar" style="width:30px;height:30px;font-size:13px"></span>`;
    lb.querySelector('.avatar').innerHTML = f.avatar ? `<img src="${fileUrl(f.avatar)}">` : f.nickname.slice(0, 1);
    const sp = document.createElement('span'); sp.textContent = f.nickname;
    lb.append(sp); list.append(lb);
  }
  if (!realCount) list.innerHTML = '<div class="sec">还没有好友，先添加好友再拉群</div>';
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
  return get('/api/me').then(j => { S.me = j.user; S.users.set(j.user.id, j.user); }).catch(() => {});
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
  const c = openModal(`<div class="wx-settings">
    <h3 style="padding:4px">设置</h3>
    <div class="wx-group">
      <div class="wx-row" id="pf-row-avatar"><span>头像</span><span class="wx-val" id="pf-av-wrap"><span id="pf-av">${me.avatar ? `<img src="${fileUrl(me.avatar)}">` : '👤'}</span><span class="me-arrow">›</span></span></div>
      <div class="wx-row" id="pf-row-nick"><span>昵称</span><span class="wx-val"><input type="text" id="pf-nick" value="${(me.nickname || '').replace(/"/g, '&quot;')}" style="background:transparent;border:0;text-align:right;color:var(--text);width:140px;outline:none"></span></div>
      <div class="wx-row"><span>微信号</span><span class="wx-val" id="pf-uname"></span></div>
      <div class="wx-row"><span>余额</span><span class="wx-val" style="color:var(--accent)" id="pf-balance">${balText}</span></div>
    </div>
    <div class="wx-group">
      <div class="wx-row" id="pf-addqr"><span>我的加好友码</span><span class="wx-val">›</span></div>
      <div class="wx-row" id="pf-qr"><span>我的收款码</span><span class="wx-val">›</span></div>
      <div class="wx-row" id="pf-scan"><span>扫一扫</span><span class="wx-val">›</span></div>
    </div>
    ${isAdmin ? `
    <div class="wx-group">
      <div class="wx-row"><span style="font-weight:600">💰 给用户发钱（管理员）</span></div>
      <div style="padding:8px 14px">
        <input type="text" id="grant-user" placeholder="对方用户名">
        <input type="number" id="grant-amount" placeholder="金额（填负数=扣钱）">
        <button class="primary" id="grant-btn" style="width:100%;margin-top:4px">发 放</button>
      </div>
    </div>` : ''}
    <button class="primary" id="pf-save" style="width:100%;margin-top:12px">保存</button>
    <input type="file" id="pf-file" accept="image/*" hidden>
  </div>`);
  $('#pf-row-avatar').onclick = () => $('#pf-file').click();
  $('#pf-addqr').onclick = () => { closeModal(); showQrModal('add'); };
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
  const logout = document.createElement('button'); logout.className = 'ghost'; logout.textContent = '退出登录';
  logout.style.cssText = 'width:100%;margin-top:8px;color:var(--bad)';
  logout.onclick = () => { closeModal(); doLogout(); };
  c.querySelector('.wx-settings').append(logout);
  $('#pf-save').onclick = async () => {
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
// 合并对端新增的媒体轨（屏幕共享时语音通话会新增视频轨），保留已有音频轨
function mergeRemoteTrack(e) {
  const st = e.streams[0];
  const cur = S.call?.remote;
  if (!cur) S.call.remote = st;
  else if (st && st !== cur) {
    for (const t of st.getTracks()) {
      if (!cur.getTracks().some(x => x.id === t.id)) cur.addTrack(t);
    }
  }
  attachRemote(); setCallStatus('通话中');
}
function showCallUI(media) {
  $('#callName').textContent = S.call.peerName;
  $('#vRemote').classList.toggle('hidden', media !== 'video');
  $('#vLocal').classList.toggle('hidden', media !== 'video');
  $('#vScreen').hidden = true;
  $('#btnCam').style.display = media === 'video' ? '' : 'none';
  $('#btnShare').textContent = '🖥️';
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
    pc.ontrack = mergeRemoteTrack;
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
  if (d.kind === 'screen') {
    if (d.on) $('#vRemote').classList.remove('hidden');
    else if (c.media !== 'video') $('#vRemote').classList.add('hidden');
    return;
  }
  if (d.kind === 'screen-frame') { // APK 原生屏幕共享的图片帧
    if (d.on === true) { $('#vScreenImg').hidden = false; $('#vScreenImg').src = ''; }
    else if (d.on === false) { $('#vScreenImg').hidden = true; $('#vScreenImg').src = ''; }
    else if (d.data) { $('#vScreenImg').hidden = false; $('#vScreenImg').src = 'data:image/jpeg;base64,' + d.data; }
    return;
  }
  if (d.kind === 'sdp' && c.role === 'callee') {
    if (!c.accepted) { c.pendingOffer = d.sdp; return; } // 未接听前先存着
    await processCalleeSdp(d.sdp);
    return;
  }
  if (d.kind === 'sdp' && c.role === 'caller') {
    try {
      await c.pc.setRemoteDescription(d.sdp); flushIce(c.pc);
      if (d.sdp.type === 'offer') { // 对方发起的重新协商（如屏幕共享），需要回 answer
        const ans = await c.pc.createAnswer();
        await c.pc.setLocalDescription(ans);
        relay(c.peer, { kind: 'sdp', sdp: ans });
      }
    } catch (e) { console.error(e); }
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
      c.pc.ontrack = mergeRemoteTrack;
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
  if (S.nativeScreen) {
    S.nativeScreen = false;
    try { window.ScreenBridge?.stopScreenShare(); } catch (e) {}
    if (c.peer) relay(c.peer, { kind: 'screen-frame', on: false });
  }
  if (signal && c.peer) relay(c.peer, { kind: 'hangup' });
  c.local?.getTracks().forEach(t => t.stop());
  c.screen?.getTracks().forEach(t => t.stop());
  try { c.pc?.close(); } catch {}
  clearTimeout(incomingTimer);
  $('#incoming').hidden = true;
  $('#s-call').hidden = true;
  $('#vRemote').srcObject = null; $('#vLocal').srcObject = null; $('#vScreen').srcObject = null;
  $('#vScreen').hidden = true;
  $('#vScreenImg').hidden = true; $('#vScreenImg').src = '';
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
$('#btnHangup').onclick = () => { if (roomCall) endRoomCall(); else hangup(true); };
// 统一刷新静音按钮与本地静音角标
function syncMuteBtn() {
  const t = (roomCall?.local || S.call?.local)?.getAudioTracks()[0];
  const muted = t ? !t.enabled : false;
  const b = $('#btnMute');
  b.classList.toggle('on', muted);
  b.textContent = muted ? '🔇' : '🎤';
}
function markLocalMute(muted) {
  const tile = $('#roomGrid').querySelector(`[data-uid="${S.me.id}"]`);
  if (tile) tile.querySelector('.rt-mute').hidden = !muted;
}
$('#btnMute').onclick = e => {
  const t = (roomCall?.local || S.call?.local)?.getAudioTracks()[0]; if (!t) return;
  t.enabled = !t.enabled;
  syncMuteBtn();
  if (roomCall) markLocalMute(!t.enabled);
};
$('#btnCam').onclick = e => {
  if (roomCall) { toggleRoomCam(e.currentTarget); return; }
  const t = S.call?.local?.getVideoTracks()[0]; if (!t) return;
  t.enabled = !t.enabled; e.currentTarget.classList.toggle('on', !t.enabled);
  e.currentTarget.textContent = t.enabled ? '📷' : '📷';
};
// 群通话里手动开关摄像头：首次点击才请求摄像头，再点切换画面
async function toggleRoomCam(btn) {
  if (!roomCall) return;
  const existing = roomCall.local?.getVideoTracks()[0];
  if (existing) { // 已有摄像头轨，只切换画面开关
    existing.enabled = !existing.enabled;
    btn.classList.toggle('on', !existing.enabled);
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 } } });
    const vtrack = stream.getVideoTracks()[0];
    roomCall.local.addTrack(vtrack);
    // 刷新本地预览
    const tile = $('#roomGrid').querySelector(`[data-uid="${S.me.id}"]`);
    if (tile) tile.querySelector('video').srcObject = roomCall.local;
    // 把摄像头轨加到每个成员并重新协商
    for (const [uid, pc] of roomCall.pcs) {
      pc.addTrack(vtrack, roomCall.local);
      try {
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        roomRelay(uid, { kind: 'sdp', sdp: offer });
      } catch (err) { console.error(err); }
    }
    btn.classList.remove('on');
  } catch (err) {
    if (err.name !== 'NotAllowedError') alert('无法开启摄像头：' + err.message);
  }
}

// ===== 多人通话（房间模式 mesh）=====
let roomCall = null; // { id, peers: Map<uid, pc>, streams: Map<uid, stream>, local, screen }
async function startRoomCall(groupId, title, video, muted = false) {
  if (roomCall || S.call) { alert('已有通话进行中'); return; }
  try {
    const local = await navigator.mediaDevices.getUserMedia({ audio: true, video: video ? { width: { ideal: 1280 } } : false });
    if (muted) { const at = local.getAudioTracks()[0]; if (at) at.enabled = false; }
    roomCall = { id: groupId, title: title || '群聊通话', peers: new Map(), streams: new Map(), pcs: new Map(), local, screen: null, video, negotiated: new Set(), muted };
    show('s-call');
    $('#vRemote').hidden = true; $('#vLocal').hidden = true; $('#vScreen').hidden = true;
    $('#roomGrid').hidden = false; $('#roomGrid').innerHTML = '';
    $('#callName').textContent = roomCall.title;
    $('#callStatus').textContent = '正在加入通话…';
    $('#btnCam').style.display = ''; // 群通话始终显示，可手动开关摄像头
    syncMuteBtn();
    // 本地缩略图
    addRoomTile(S.me.id, S.me.nickname || '我', local, true);
    // 加入房间
    if (S.ws && S.ws.readyState === 1) S.ws.send(JSON.stringify({ t: 'room-join', room: groupId }));
    setCallStatus(muted ? '已静音 · 通话中 · 等待其他人加入' : '通话中 · 等待其他人加入');
  } catch (e) { alert('无法开启通话：' + e.message); roomCall = null; }
}
function addRoomTile(uid, name, stream, isLocal) {
  const grid = $('#roomGrid');
  let tile = grid.querySelector(`[data-uid="${uid}"]`);
  if (!tile) {
    tile = document.createElement('div'); tile.className = 'room-tile'; tile.dataset.uid = uid;
    tile.innerHTML = `<video autoplay playsinline></video><div class="rt-name">${escapeHtml(name || '成员')}</div><div class="rt-mute" hidden>🔇</div>`;
    if (isLocal) tile.querySelector('video').muted = true; // 本地预览静音防回音
    grid.append(tile);
  }
  tile.querySelector('video').srcObject = stream;
  if (isLocal) markLocalMute(!!(roomCall?.muted));
}
async function makeRoomPeer(uid, initiator) {
  if (!roomCall || roomCall.pcs.has(uid)) return roomCall ? roomCall.pcs.get(uid) : null;
  const pc = new RTCPeerConnection(ICE);
  roomCall.pcs.set(uid, pc);
  roomCall.local.getTracks().forEach(t => pc.addTrack(t, roomCall.local));
  // 屏幕共享进行中：新加入的成员也直接看到屏幕 + 系统音频
  if (roomCall.screen) {
    const st = roomCall.screen.getVideoTracks()[0];
    const sat = roomCall.screen.getAudioTracks()[0];
    if (st) {
      const vs = pc.getSenders().find(s => s.track && s.track.kind === 'video');
      if (vs) await vs.replaceTrack(st);
      else pc.addTrack(st, roomCall.screen);
    }
    if (sat) {
      const as = pc.getSenders().find(s => s.track && s.track.kind === 'audio');
      if (as) await as.replaceTrack(sat);
    }
  }
  pc.onicecandidate = e => { if (e.candidate) roomRelay(uid, { kind: 'ice', cand: e.candidate }); };
  pc.ontrack = e => {
    const stream = e.streams[0];
    roomCall.streams.set(uid, stream);
    addRoomTile(uid, uname(uid), stream, false);
  };
  if (initiator) {
    try {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      roomRelay(uid, { kind: 'sdp', sdp: offer });
    } catch (e) { console.error(e); }
  }
  return pc;
}
function roomRelay(to, data) {
  if (S.ws && S.ws.readyState === 1) S.ws.send(JSON.stringify({ t: 'room-relay', to, data }));
}
async function onRoomSignal(from, data) {
  if (!roomCall) return;
  try {
    if (data.kind === 'screen-frame') { // APK 原生屏幕共享的图片帧
      if (data.on === true) { $('#vScreenImg').hidden = false; $('#vScreenImg').src = ''; }
      else if (data.on === false) { $('#vScreenImg').hidden = true; $('#vScreenImg').src = ''; }
      else if (data.data) { $('#vScreenImg').hidden = false; $('#vScreenImg').src = 'data:image/jpeg;base64,' + data.data; }
      return;
    }
    if (data.kind === 'ice') {
      const pc = await makeRoomPeer(from, false);
      if (pc && pc.remoteDescription) await pc.addIceCandidate(data.cand).catch(() => {});
      else if (pc) (pc.__iceq = pc.__iceq || []).push(data.cand);
      return;
    }
    if (data.kind === 'sdp') {
      const pc = await makeRoomPeer(from, false);
      if (!pc) return;
      await pc.setRemoteDescription(data.sdp);
      for (const cand of (pc.__iceq || [])) await pc.addIceCandidate(cand).catch(() => {});
      pc.__iceq = [];
      if (data.sdp.type === 'offer') {
        const ans = await pc.createAnswer();
        await pc.setLocalDescription(ans);
        roomRelay(from, { kind: 'sdp', sdp: ans });
      }
      setCallStatus('通话中 · ' + roomCall.streams.size + ' 人');
    }
  } catch (e) { console.error('room signal error', e); }
}
function endRoomCall() {
  if (!roomCall) return;
  if (S.nativeScreen) {
    S.nativeScreen = false;
    try { window.ScreenBridge?.stopScreenShare(); } catch (e) {}
    for (const uid of roomCall.pcs.keys()) roomRelay(uid, { kind: 'screen-frame', on: false });
  }
  if (S.ws && S.ws.readyState === 1) S.ws.send(JSON.stringify({ t: 'room-leave' }));
  roomCall.local?.getTracks().forEach(t => t.stop());
  roomCall.screen?.getTracks().forEach(t => t.stop());
  for (const pc of roomCall.pcs.values()) try { pc.close(); } catch (e) {}
  roomCall = null;
  $('#roomGrid').innerHTML = ''; $('#roomGrid').hidden = true;
  $('#s-call').hidden = true; $('#vScreen').hidden = true;
  $('#vScreenImg').hidden = true; $('#vScreenImg').src = '';
  syncMuteBtn();
}
// 屏幕共享（群通话）：withAudio 表示是否同时共享系统音频
async function shareScreenRoom(withAudio = false) {
  if (!roomCall) return;
  if (roomCall.screen) { // 停止共享
    roomCall.screen.getTracks().forEach(t => t.stop());
    roomCall.screen = null; $('#vScreen').hidden = true;
    const mic = roomCall.local?.getAudioTracks()[0];
    const cam = roomCall.local?.getVideoTracks()[0];
    for (const pc of roomCall.pcs.values()) {
      const vs = pc.getSenders().find(s => s.track && s.track.kind === 'video');
      if (vs) {
        if (cam) await vs.replaceTrack(cam).catch(() => {}); // 恢复摄像头
        else pc.removeTrack(vs); // 语音通话，移除屏幕视频轨
      }
      if (mic) { const as = pc.getSenders().find(s => s.track && s.track.kind === 'audio'); if (as) await as.replaceTrack(mic).catch(() => {}); }
    }
    alert('已停止屏幕共享'); return;
  }
  try {
    const screen = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: withAudio });
    roomCall.screen = screen;
    $('#vScreen').srcObject = screen; $('#vScreen').hidden = false;
    const track = screen.getVideoTracks()[0];
    const atrack = screen.getAudioTracks()[0];
    screen.getTracks().forEach(t => t.onended = () => { if (roomCall) { $('#vScreen').hidden = true; roomCall.screen = null; } });
    // 用 RTCPeerConnection 的 replaceTrack 把视频轨换成屏幕
    for (const pc of roomCall.pcs.values()) {
      const sender = pc.getSenders().find(s => s.track && s.track.kind === 'video');
      if (sender) await sender.replaceTrack(track);
      else pc.addTrack(track, screen);
      if (atrack) { const as = pc.getSenders().find(s => s.track && s.track.kind === 'audio'); if (as) await as.replaceTrack(atrack); }
    }
    alert('开始共享屏幕' + (withAudio ? '（含系统音频）' : ''));
  } catch (e) { console.error(e); }
}

// 屏幕共享（1v1 通话）：视频通话替换摄像头轨，语音通话新增视频轨并重新协商
async function startScreen1v1(withAudio = false) {
  const c = S.call; if (!c || !c.pc) return;
  if (c.screen) { await endScreen1v1(false); return; }
  try {
    const screen = await navigator.mediaDevices.getDisplayMedia({ video: { width: { ideal: 1280 } }, audio: withAudio });
    c.screen = screen;
    $('#vScreen').srcObject = screen; $('#vScreen').hidden = false;
    const track = screen.getVideoTracks()[0];
    const atrack = screen.getAudioTracks()[0];
    track.onended = () => { if (S.call === c && c.screen) endScreen1v1(true); };
    const sender = c.pc.getSenders().find(s => s.track && s.track.kind === 'video');
    if (sender) {
      c.__camTrack = sender.track; // 记住摄像头轨，停止时换回
      await sender.replaceTrack(track);
    } else {
      c.pc.addTrack(track, screen);
      await renegotiate1v1();
    }
    if (atrack) { const as = c.pc.getSenders().find(s => s.track && s.track.kind === 'audio'); if (as) await as.replaceTrack(atrack); }
    relay(c.peer, { kind: 'screen', on: true });
    $('#btnShare').textContent = '🛑';
    setCallStatus('正在共享屏幕' + (withAudio ? ' · 含系统音频' : ''));
  } catch (e) {
    if (e.name !== 'NotAllowedError') alert('无法共享屏幕：' + e.message);
    console.error(e);
  }
}

async function endScreen1v1(naturalEnd) {
  const c = S.call; if (!c || !c.screen) return;
  const hadCam = !!c.__camTrack;
  if (!naturalEnd) c.screen.getTracks().forEach(t => t.stop());
  c.screen = null; $('#vScreen').hidden = true;
  const mic = c.local?.getAudioTracks()[0];
  if (mic) { const as = c.pc.getSenders().find(s => s.track && s.track.kind === 'audio'); if (as) await as.replaceTrack(mic).catch(() => {}); }
  if (hadCam) {
    const sender = c.pc.getSenders().find(s => s.track && s.track.kind === 'video');
    if (sender && c.__camTrack) await sender.replaceTrack(c.__camTrack).catch(() => {});
    c.__camTrack = null;
  } else {
    const sender = c.pc.getSenders().find(s => s.track && s.track.kind === 'video');
    if (sender) { c.pc.removeTrack(sender); await renegotiate1v1().catch(() => {}); }
  }
  relay(c.peer, { kind: 'screen', on: false });
  $('#btnShare').textContent = '🖥️';
  setCallStatus('通话中');
}

async function renegotiate1v1() {
  const c = S.call; if (!c || !c.pc) return;
  const offer = await c.pc.createOffer();
  await c.pc.setLocalDescription(offer);
  relay(c.peer, { kind: 'sdp', sdp: offer });
}

// 选择是否共享系统音频（自定义弹窗，APK 里 confirm 不可用）
function askScreenShare(cb) {
  const c = openModal(`<h3>🖥️ 共享屏幕</h3>
    <div class="sec" style="margin-bottom:12px">是否同时共享系统音频？<br>（播放视频 / 音乐时，对方能听到声音）</div>
    <div style="display:flex;gap:10px">
      <button id="ss-only" class="ghost" style="flex:1">仅画面</button>
      <button id="ss-audio" class="primary" style="flex:1">画面 + 系统声音</button>
    </div>`);
  $('#ss-only').onclick = () => { closeModal(); cb(false); };
  $('#ss-audio').onclick = () => { closeModal(); cb(true); };
}

// 原生屏幕共享（APK 内 MediaProjection，仅画面）帧/状态转发
function nativeScreenSend(data) {
  if (roomCall) for (const uid of roomCall.pcs.keys()) roomRelay(uid, data);
  else if (S.call) relay(S.call.peer, data);
}
function startNativeScreen() {
  S.nativeScreen = true;
  window.__qlScreenFrame = b64 => { if (S.nativeScreen) nativeScreenSend({ kind: 'screen-frame', data: b64 }); };
  window.__qlScreenState = st => {
    if (st === 'started') {
      $('#btnShare').textContent = '🛑';
      setCallStatus('正在共享屏幕');
      nativeScreenSend({ kind: 'screen-frame', on: true });
    } else if (st === 'stopped') {
      S.nativeScreen = false;
      $('#btnShare').textContent = '🖥️';
      setCallStatus('通话中');
    }
  };
  window.__qlScreenError = err => {
    S.nativeScreen = false;
    $('#btnShare').textContent = '🖥️';
    setCallStatus('通话中');
    if (err !== 'denied') alert('屏幕共享失败：' + err);
  };
  try { window.ScreenBridge.startScreenShare(); }
  catch (e) { S.nativeScreen = false; alert('屏幕共享不可用'); }
}
function stopNativeScreen() {
  if (!S.nativeScreen) return;
  S.nativeScreen = false;
  try { window.ScreenBridge.stopScreenShare(); } catch (e) {}
  nativeScreenSend({ kind: 'screen-frame', on: false });
  $('#btnShare').textContent = '🖥️';
  setCallStatus('通话中');
  $('#vScreenImg').hidden = true; $('#vScreenImg').src = '';
}

$('#btnShare').onclick = () => {
  if (!roomCall && !S.call) { alert('请先开始通话'); return; }
  // 已在共享中，再点一次 = 停止
  if (roomCall?.screen || S.call?.screen || S.nativeScreen) {
    if (S.nativeScreen) stopNativeScreen();
    else if (roomCall) shareScreenRoom(false);
    else startScreen1v1(false);
    return;
  }
  // APK 原生屏幕共享（MediaProjection，仅画面）
  if (window.ScreenBridge) { startNativeScreen(); return; }
  // 浏览器 WebRTC 屏幕共享
  if (navigator.mediaDevices?.getDisplayMedia) {
    askScreenShare(withAudio => {
      if (roomCall) shareScreenRoom(withAudio);
      else if (S.call) startScreen1v1(withAudio);
    });
    return;
  }
  alert('当前环境不支持屏幕共享\n\n请用手机浏览器（如 Chrome）打开轻聊后重试');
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

// ===== 注册激活引导 =====
const I18N = {
  zh: { welcome:'欢迎来到轻聊', chooseLang:'请选择语言 / Choose your language', glassTitle:'界面外观', glassDesc:'要不要开启液态玻璃效果？', allSet:'准备就绪', startTitle:'一切就绪', startDesc:'你的账号已完成激活', startBtn:'开始使用' },
  en: { welcome:'Welcome to QingLiao', chooseLang:'请选择语言 / Choose your language', glassTitle:'Appearance', glassDesc:'Enable the Liquid Glass effect?', allSet:'All set', startTitle:'You are ready', startDesc:'Your account is activated', startBtn:'Get Started' },
};
let actLang = 'zh';
function applyI18n(lang) {
  document.querySelectorAll('#s-activate [data-i18n]').forEach(el => {
    const k = el.getAttribute('data-i18n');
    if (I18N[lang] && I18N[lang][k]) el.textContent = I18N[lang][k];
  });
}
function actStep(id) {
  ['act-lang','act-glass','act-anim','act-done'].forEach(x => { const el = document.getElementById(x); if (el) el.hidden = (x !== id); });
}
function burstParticles(fieldId, opts) {
  opts = opts || {};
  const field = document.getElementById(fieldId);
  if (!field) return;
  field.innerHTML = '';
  const colors = ['#07c160', '#4f8cff', '#a855f7', '#ff9a9e', '#fbc2eb', '#a8ffea', '#ffd166'];
  const waves = opts.waves || 3;
  const perWave = opts.perWave || 30;
  for (let w = 0; w < waves; w++) {
    const delay = w * 0.35;
    for (let i = 0; i < perWave; i++) {
      const p = document.createElement('div');
      const big = Math.random() < 0.25;
      p.className = 'act-particle' + (big ? ' big' : ' spark');
      const size = big ? (14 + Math.random() * 22) : (3 + Math.random() * 6);
      const angle = Math.random() * Math.PI * 2;
      const dist = (big ? 140 : 100) + Math.random() * (big ? 220 : 260);
      const color = colors[Math.floor(Math.random() * colors.length)];
      p.style.cssText = `width:${size}px;height:${size}px;background:${color};color:${color};left:50%;top:50%;--dx:${Math.cos(angle) * dist}px;--dy:${Math.sin(angle) * dist}px;animation-delay:${(delay + Math.random() * 0.25).toFixed(2)}s;animation-duration:${(1.4 + Math.random() * 1.1).toFixed(2)}s`;
      field.append(p);
    }
  }
}
function fireShockwaves(containerId) {
  const box = document.getElementById(containerId);
  if (!box) return;
  box.innerHTML = '';
  const cols = ['rgba(7,193,96,.85)', 'rgba(79,140,255,.8)', 'rgba(168,85,247,.8)'];
  for (let i = 0; i < 3; i++) {
    const s = document.createElement('div');
    s.className = 'act-shockwave';
    s.style.animationDelay = (i * 0.45).toFixed(2) + 's';
    s.style.borderColor = cols[i];
    box.append(s);
  }
}
function startUpdatePrompt() {
  show('s-updated');
  document.getElementById('upd-info').hidden = false;
  document.getElementById('upd-anim').hidden = true;
  document.getElementById('upd-done').hidden = true;
  $('#upd-next').onclick = () => {
    document.getElementById('upd-info').hidden = true;
    document.getElementById('upd-anim').hidden = false;
    burstParticles('updParticles', { waves: 4, perWave: 34 });
    fireShockwaves('updShock');
    setTimeout(() => {
      document.getElementById('upd-anim').hidden = true;
      document.getElementById('upd-done').hidden = false;
      localStorage.setItem('ql_upd_seen', String(SERVER_VERSION));
    }, 3600);
  };
  $('#upd-start').onclick = () => { show('s-main'); };
}
function startActivation() {
  actLang = 'zh'; applyI18n('zh');
  show('s-activate'); actStep('act-lang');
  document.querySelectorAll('.act-lang-btn[data-lang]').forEach(b => {
    b.onclick = () => { actLang = b.dataset.lang; applyI18n(actLang); actStep('act-glass'); };
  });
  document.querySelectorAll('.act-glass-btn').forEach(b => {
    b.onclick = async () => {
      const on = b.dataset.glass === '1';
      applyGlassChoice(on); localStorage.setItem('ql_glass', on ? '1' : '0');
      actStep('act-anim'); runActivationAnimation();
      setTimeout(async () => {
        try { await post('/api/activate', { lang: actLang }); S.me.activated = true; } catch (e) {}
        actStep('act-done');
      }, 2600);
    };
  });
  const startBtn = document.querySelector('.act-start');
  startBtn.onclick = () => { localStorage.setItem('ql_upd_seen', String(SERVER_VERSION)); show('s-main'); enter({ skipUpdate: true }); };
}
function runActivationAnimation() {
  burstParticles('actParticles', { waves: 3, perWave: 30 });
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
