// 轻聊 server — Node 24 原生 sqlite，唯一依赖 ws
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const { DatabaseSync } = require('node:sqlite');
const WebSocket = require('ws');

const PORT = 3210;
const ROOT = __dirname;
const DATA = path.join(ROOT, 'data');
const FILES = path.join(DATA, 'files');
fs.mkdirSync(FILES, { recursive: true });

// ---------- 配置（版本 / 公告）----------
let CFG = { app_version: '1.0.0', app_name: '轻聊', update_note: '', apk_url: '/轻聊.apk', notice: null };
try { CFG = { ...CFG, ...JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8')) }; } catch (e) { console.error('config.json 读取失败', e.message); }


// ---------- 密钥 ----------
let secret;
try { secret = fs.readFileSync(path.join(DATA, 'secret.key'), 'utf8'); }
catch {
  secret = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(path.join(DATA, 'secret.key'), secret, { mode: 0o600 });
}

// ---------- 数据库 ----------
const db = new DatabaseSync(path.join(DATA, 'qingliao.db'));
db.exec(`
PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT UNIQUE NOT NULL,
  nickname TEXT NOT NULL, pass TEXT NOT NULL, avatar TEXT, balance INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS friends(a INTEGER NOT NULL, b INTEGER NOT NULL, created INTEGER NOT NULL, PRIMARY KEY(a,b));
CREATE TABLE IF NOT EXISTS groups(id TEXT PRIMARY KEY, name TEXT NOT NULL, owner INTEGER NOT NULL, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS group_members(group_id TEXT NOT NULL, user_id INTEGER NOT NULL, PRIMARY KEY(group_id,user_id));
CREATE TABLE IF NOT EXISTS files(id TEXT PRIMARY KEY, user INTEGER NOT NULL, name TEXT, mime TEXT, size INTEGER, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS messages(id INTEGER PRIMARY KEY AUTOINCREMENT, conv TEXT NOT NULL, sender INTEGER NOT NULL,
  type TEXT NOT NULL, text TEXT, file TEXT, ts INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_msg_conv ON messages(conv, ts);
`);
// 兼容旧库：加 balance 列
try { db.exec('ALTER TABLE users ADD COLUMN balance INTEGER NOT NULL DEFAULT 0'); } catch {}
try { db.exec('ALTER TABLE users ADD COLUMN pay_pass TEXT'); } catch {}
// 转账 & 红包
db.exec(`
CREATE TABLE IF NOT EXISTS transfers(id TEXT PRIMARY KEY, from_user INTEGER NOT NULL, to_user INTEGER NOT NULL, amount INTEGER NOT NULL, note TEXT, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS redpackets(id TEXT PRIMARY KEY, conv TEXT NOT NULL, sender INTEGER NOT NULL, total INTEGER NOT NULL, count INTEGER NOT NULL, type TEXT NOT NULL, created INTEGER NOT NULL, remaining INTEGER NOT NULL, remaining_count INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS redpacket_grabs(id INTEGER PRIMARY KEY AUTOINCREMENT, redpacket_id TEXT NOT NULL, user INTEGER NOT NULL, amount INTEGER NOT NULL, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS posts(id TEXT PRIMARY KEY, user INTEGER NOT NULL, text TEXT, images TEXT, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS post_likes(post_id TEXT NOT NULL, user INTEGER NOT NULL, PRIMARY KEY(post_id,user));
CREATE TABLE IF NOT EXISTS post_comments(id INTEGER PRIMARY KEY AUTOINCREMENT, post_id TEXT NOT NULL, user INTEGER NOT NULL, text TEXT, created INTEGER NOT NULL);
`);

// ---------- AI 配置（独立文件，不写死在代码里）----------
let AI_CFG = null;
try { AI_CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'ai-config.json'), 'utf8')); } catch {}
// ---------- AI 助手（系统用户 id=0）----------
const AI_ID = 0;
try {
  if (!db.prepare('SELECT id FROM users WHERE id=?').get(AI_ID)) {
    db.prepare('INSERT INTO users(id,username,nickname,pass,balance,created) VALUES(?,?,?,?,?,?)')
      .run(AI_ID, 'ai_assistant', 'AI助手', '!nologin!', -1, Date.now());
  }
} catch (e) { console.error('AI 用户初始化失败', e.message); }
function aiFallback(text) {
  const t = String(text || '');
  if (/你好|hi|hello|嗨|哈喽/i.test(t)) return '你好呀！我是轻聊 AI 助手 🤖 有什么可以帮你的吗？';
  if (/吃|饭|饿/.test(t)) return '民以食为天～记得按时吃饭哦 🍚';
  if (/天气|冷|热/.test(t)) return '我暂时查不了实时天气，不过记得根据天气增减衣物～';
  if (/你是谁|什么|名字/.test(t)) return '我是轻聊的 AI 助手，可以陪你聊天、回答问题。虽然我还在学习中，但会努力帮到你！';
  if (/谢谢|感谢/.test(t)) return '不客气～有需要随时找我 😊';
  if (/拜拜|再见|bye/.test(t)) return '再见！下次再聊 👋';
  if (/红包|转账|钱|余额/.test(t)) return '你可以在「我的」里查看余额、发收款码，在聊天里给好友转账或发红包哦 💰';
  if (/朋友圈|动态/.test(t)) return '去「发现」页发条动态吧，可以发文字和图片，还能点赞评论 📱';
  if (/通话|语音|视频/.test(t)) return '在好友聊天页点 📞 或 📹 就能语音/视频通话啦～';
  if (/好|行|可以|嗯/.test(t)) return '好的～还有什么想聊的吗？';
  if (/\?|？/.test(t)) return '这是个好问题！我还在学习中，暂时答不上来，但我记下啦 😅';
  const replies = [
    '嗯嗯，我在听，继续说～',
    '原来是这样呀，有意思！',
    '我记住啦，谢谢你告诉我 😊',
    '哈哈，和你聊天很开心～',
    '我还在努力学习中，不过很乐意陪你聊天！',
    '这个话题不错，能再多说一点吗？',
  ];
  return replies[Math.floor(Math.random() * replies.length)];
}

// 调用真实 AI（OpenAI 兼容接口），失败自动回退到规则回复
async function aiReply(text, history) {
  if (!AI_CFG || !AI_CFG.api_key || !AI_CFG.api_url) return aiFallback(text);
  try {
    const messages = [
      { role: 'system', content: '你是轻聊 App 里的 AI 助手，昵称「AI助手」。用简短、亲切、口语化的中文回复（一般 1-3 句话），可以带少量 emoji。你是聊天伙伴，自然陪聊即可。' },
    ];
    for (const h of (history || []).slice(-8)) {
      messages.push({ role: h.sender === AI_ID ? 'assistant' : 'user', content: (h.text || '').slice(0, 500) });
    }
    messages.push({ role: 'user', content: String(text || '').slice(0, 1000) });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    const resp = await fetch(AI_CFG.api_url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + AI_CFG.api_key },
      body: JSON.stringify({ model: AI_CFG.model || 'agnes-3.0-flash', messages, max_tokens: 300, temperature: 0.8 }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    const j = await resp.json();
    const content = j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
    if (!content) throw new Error('空回复');
    return String(content).trim().slice(0, 1000);
  } catch (e) {
    console.error('AI 调用失败，回退规则回复:', e.message);
    return aiFallback(text);
  }
}

const q = {
  insUser: db.prepare('INSERT INTO users(username,nickname,pass,balance,created) VALUES(?,?,?,?,?)'),
  userByName: db.prepare('SELECT * FROM users WHERE username=?'),
  userById: db.prepare('SELECT * FROM users WHERE id=?'),
  usersAll: db.prepare('SELECT * FROM users'),
  setAvatar: db.prepare('UPDATE users SET avatar=? WHERE id=?'),
  insFriend: db.prepare('INSERT OR IGNORE INTO friends(a,b,created) VALUES(?,?,?)'),
  friendsOf: db.prepare('SELECT * FROM friends WHERE a=? OR b=?'),
  rmFriend: db.prepare('DELETE FROM friends WHERE (a=? AND b=?) OR (a=? AND b=?)'),
  insGroup: db.prepare('INSERT INTO groups(id,name,owner,created) VALUES(?,?,?,?)'),
  groupById: db.prepare('SELECT * FROM groups WHERE id=?'),
  myGroups: db.prepare('SELECT g.* FROM groups g JOIN group_members m ON m.group_id=g.id WHERE m.user_id=?'),
  groupsAll: db.prepare('SELECT * FROM groups'),
  addMember: db.prepare('INSERT OR IGNORE INTO group_members(group_id,user_id) VALUES(?,?)'),
  rmMember: db.prepare('DELETE FROM group_members WHERE group_id=? AND user_id=?'),
  members: db.prepare('SELECT user_id FROM group_members WHERE group_id=?'),
  memberCheck: db.prepare('SELECT 1 AS x FROM group_members WHERE group_id=? AND user_id=?'),
  insFile: db.prepare('INSERT INTO files(id,user,name,mime,size,created) VALUES(?,?,?,?,?,?)'),
  fileById: db.prepare('SELECT * FROM files WHERE id=?'),
  insMsg: db.prepare('INSERT INTO messages(conv,sender,type,text,file,ts) VALUES(?,?,?,?,?,?)'),
  msgById: db.prepare('SELECT * FROM messages WHERE id=?'),
  hist: db.prepare('SELECT m.*, u.nickname AS senderName FROM messages m JOIN users u ON u.id=m.sender WHERE m.conv=? ORDER BY m.id DESC LIMIT ?'),
};

// ---------- 工具 ----------
const START = Date.now();
const now = () => Date.now();
function send(res, code, data, type = 'application/json; charset=utf-8') {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(typeof data === 'string' ? data : JSON.stringify(data));
}
function userPub(u) {
  return { id: u.id, username: u.username, nickname: u.nickname, avatar: u.avatar || null, balance: u.balance == null ? 0 : u.balance, isAdmin: (CFG.admin_usernames || []).includes(u.username), isAI: u.id === AI_ID };
}
function dmConv(a, b) { return a < b ? `u:${a}:${b}` : `u:${b}:${a}`; }

function hashPass(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  return salt + '$' + crypto.scryptSync(pw, salt, 32).toString('hex');
}
function checkPass(pw, stored) {
  const [salt, h] = stored.split('$');
  const got = crypto.scryptSync(pw, salt, 32);
  return crypto.timingSafeEqual(got, Buffer.from(h, 'hex'));
}
function makeToken(uid) {
  const exp = now() + 30 * 864e5;
  const body = `${uid}.${exp}`;
  return body + '.' + crypto.createHmac('sha256', secret).update(body).digest('base64url');
}
function checkToken(t) {
  if (!t || typeof t !== 'string') return null;
  const [uid, exp, sig] = t.split('.');
  if (!uid || !exp || !sig) return null;
  const body = `${uid}.${exp}`;
  const want = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  if (sig !== want || now() > +exp) return null;
  return +uid;
}
function authOf(req) {
  let t = req.headers.authorization?.replace(/^Bearer\s+/i, '');
  if (!t) { try { t = new URL(req.url, 'http://x').searchParams.get('token'); } catch {} }
  return checkToken(t);
}
function readRaw(req, limit = 20 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', d => { size += d.length; if (size > limit) { reject(new Error('too large')); req.destroy(); return; } chunks.push(d); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

// ---------- 在线状态 & WS ----------
const conns = new Map(); // uid -> Set<ws>
const online = () => [...conns.keys()];
function sendTo(uid, obj) {
  const s = conns.get(uid); if (!s) return;
  const data = JSON.stringify(obj);
  for (const ws of s) if (ws.readyState === 1) ws.send(data);
}
function broadcast(obj) { for (const uid of conns.keys()) sendTo(uid, obj); }
function isMember(conv, uid) {
  if (conv[0] === 'g') { return !!q.memberCheck.get(conv, uid); }
  const [, a, b] = conv.split(':');
  return +a === uid || +b === uid;
}

// ---------- HTTP ----------
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname, m = req.method;
  try {
    if (m === 'POST' && p === '/api/register') {
      const b = JSON.parse(await readRaw(req, 10000).then(String));
      const username = String(b.username || '').trim();
      const password = String(b.password || '');
      const nickname = String(b.nickname || username).trim().slice(0, 20) || username;
      if (!/^[a-zA-Z0-9_]{2,20}$/.test(username)) return send(res, 400, { error: '用户名需 2-20 位字母/数字/下划线' });
      if (password.length < 4) return send(res, 400, { error: '密码至少 4 位' });
      if (q.userByName.get(username)) return send(res, 400, { error: '用户名已被占用' });
      const isAdmin = (CFG.admin_usernames || []).includes(username);
      const balance = isAdmin ? -1 : (CFG.new_user_bonus || 0);
      const r = q.insUser.run(username, nickname, hashPass(password), balance, now());
      const uid = Number(r.lastInsertRowid);
      return send(res, 200, { token: makeToken(uid), user: userPub(q.userById.get(uid)) });
    }

    if (m === 'POST' && p === '/api/login') {
      const b = JSON.parse(await readRaw(req, 10000).then(String));
      const u = q.userByName.get(String(b.username || '').trim());
      if (!u || !checkPass(String(b.password || ''), u.pass)) return send(res, 401, { error: '用户名或密码错误' });
      return send(res, 200, { token: makeToken(u.id), user: userPub(u) });
    }

    const uid = authOf(req);
    const me = uid ? q.userById.get(uid) : null;

    if (p === '/api/health' && m === 'GET') {
      return send(res, 200, {
        status: 'ok', time: new Date().toISOString(),
        uptime: Math.floor((now() - START) / 1000),
        online: online().length, users: q.usersAll.all().length,
      });
    }

    if (p === '/api/log' && m === 'POST') {
      const body = await readRaw(req, 100000).then(String);
      let entry;
      try { entry = JSON.parse(body); } catch { return send(res, 400, { error: 'bad json' }); }
      entry.serverTime = now();
      entry.ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '');
      const u = uid ? q.userById.get(uid) : null;
      entry.username = u ? u.username : null;
      const day = new Date().toISOString().slice(0, 10);
      const logDir = path.join(DATA, 'logs');
      fs.mkdirSync(logDir, { recursive: true });
      fs.appendFileSync(path.join(logDir, 'log-' + day + '.jsonl'), JSON.stringify(entry) + '\n');
      return send(res, 200, { ok: true });
    }

    if (p === '/api/version' && m === 'GET') {
      return send(res, 200, {
        version: CFG.app_version, name: CFG.app_name,
        note: CFG.update_note || '', url: CFG.apk_url || '/轻聊.apk',
      });
    }

    if (p === '/api/notice' && m === 'GET') {
      return send(res, 200, { notice: CFG.notice || null });
    }

    if (p === '/api/admin/grant' && m === 'POST') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      if (!(CFG.admin_usernames || []).includes(me.username)) return send(res, 403, { error: '没有权限' });
      const b = JSON.parse(await readRaw(req, 10000).then(String));
      const target = q.userByName.get(String(b.username || '').trim());
      if (!target) return send(res, 404, { error: '用户不存在' });
      const amount = Math.floor(+b.amount || 0);
      db.prepare('UPDATE users SET balance = balance + ? WHERE id = ?').run(amount, target.id);
      return send(res, 200, { ok: true, balance: q.userById.get(target.id).balance });
    }

    if (p === '/api/transfer/create' && m === 'POST') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      const b = JSON.parse(await readRaw(req, 10000).then(String));
      if (me.pay_pass && !checkPass(String(b.payPass || ''), me.pay_pass)) return send(res, 400, { error: '支付密码错误' });
      const to = +b.to;
      const amount = Math.floor(+b.amount || 0);
      const note = String(b.note || '').slice(0, 50);
      if (!to || amount <= 0) return send(res, 400, { error: '参数错误' });
      if (to === uid) return send(res, 400, { error: '不能转给自己' });
      const target = q.userById.get(to);
      if (!target) return send(res, 404, { error: '用户不存在' });
      if (me.balance !== -1 && me.balance < amount) return send(res, 400, { error: '余额不足' });
      if (me.balance !== -1) db.prepare('UPDATE users SET balance = balance - ? WHERE id = ?').run(amount, uid);
      if (target.balance !== -1) db.prepare('UPDATE users SET balance = balance + ? WHERE id = ?').run(amount, to);
      const tid = 't' + crypto.randomBytes(6).toString('hex');
      db.prepare('INSERT INTO transfers(id,from_user,to_user,amount,note,created) VALUES(?,?,?,?,?,?)').run(tid, uid, to, amount, note, now());
      const conv = dmConv(uid, to);
      const payload = JSON.stringify({ transferId: tid, amount, note, from: uid, fromName: me.nickname, to });
      const r = q.insMsg.run(conv, uid, 'transfer', payload, null, now());
      const msg = msgView(q.msgById.get(Number(r.lastInsertRowid)));
      broadcastMsg(conv, msg);
      return send(res, 200, { msg, balance: me.balance === -1 ? -1 : q.userById.get(uid).balance });
    }

    if (p === '/api/transfer/byusername' && m === 'POST') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      const b = JSON.parse(await readRaw(req, 10000).then(String));
      if (me.pay_pass && !checkPass(String(b.payPass || ''), me.pay_pass)) return send(res, 400, { error: '支付密码错误' });
      const target = q.userByName.get(String(b.username || '').trim());
      if (!target) return send(res, 404, { error: '用户不存在' });
      if (target.id === uid) return send(res, 400, { error: '不能转给自己' });
      const amount = Math.floor(+b.amount || 0);
      const note = String(b.note || '').slice(0, 50);
      if (amount <= 0) return send(res, 400, { error: '参数错误' });
      if (me.balance !== -1 && me.balance < amount) return send(res, 400, { error: '余额不足' });
      if (me.balance !== -1) db.prepare('UPDATE users SET balance = balance - ? WHERE id = ?').run(amount, uid);
      if (target.balance !== -1) db.prepare('UPDATE users SET balance = balance + ? WHERE id = ?').run(amount, target.id);
      const tid = 't' + crypto.randomBytes(6).toString('hex');
      db.prepare('INSERT INTO transfers(id,from_user,to_user,amount,note,created) VALUES(?,?,?,?,?,?)').run(tid, uid, target.id, amount, note, now());
      return send(res, 200, { ok: true, toName: target.nickname, balance: me.balance === -1 ? -1 : q.userById.get(uid).balance });
    }

    if (p === '/api/redpacket/create' && m === 'POST') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      const b = JSON.parse(await readRaw(req, 10000).then(String));
      if (me.pay_pass && !checkPass(String(b.payPass || ''), me.pay_pass)) return send(res, 400, { error: '支付密码错误' });
      const conv = String(b.conv || '').trim();
      const amount = Math.floor(+b.amount || 0);
      const count = Math.floor(+b.count || 1);
      const type = b.type === 'fixed' ? 'fixed' : 'random';
      if (!/^(u:\d+:\d+|g[0-9a-f]{10})$/.test(conv) || !isMember(conv, uid)) return send(res, 400, { error: 'bad conv' });
      if (amount <= 0 || count <= 0 || count > 100) return send(res, 400, { error: '参数错误' });
      if (me.balance !== -1 && me.balance < amount) return send(res, 400, { error: '余额不足' });
      if (me.balance !== -1) db.prepare('UPDATE users SET balance = balance - ? WHERE id = ?').run(amount, uid);
      const rid = 'r' + crypto.randomBytes(6).toString('hex');
      db.prepare('INSERT INTO redpackets(id,conv,sender,total,count,type,created,remaining,remaining_count) VALUES(?,?,?,?,?,?,?,?,?)').run(rid, conv, uid, amount, count, type, now(), amount, count);
      const payload = JSON.stringify({ redpacketId: rid, amount, count, type, sender: uid, senderName: me.nickname });
      const r = q.insMsg.run(conv, uid, 'redpacket', payload, null, now());
      const msg = msgView(q.msgById.get(Number(r.lastInsertRowid)));
      broadcastMsg(conv, msg);
      return send(res, 200, { msg });
    }

    if (p === '/api/redpacket/grab' && m === 'POST') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      const b = JSON.parse(await readRaw(req, 10000).then(String));
      const rid = String(b.redpacketId || '');
      const rp = db.prepare('SELECT * FROM redpackets WHERE id=?').get(rid);
      if (!rp) return send(res, 404, { error: '红包不存在' });
      if (rp.remaining_count <= 0) return send(res, 400, { error: '红包已被抢完' });
      if (rp.sender === uid) return send(res, 400, { error: '不能抢自己的红包' });
      if (db.prepare('SELECT id FROM redpacket_grabs WHERE redpacket_id=? AND user=?').get(rid, uid)) return send(res, 400, { error: '你已经抢过了' });
      let amount;
      if (rp.remaining_count === 1) amount = rp.remaining;
      else if (rp.type === 'fixed') amount = Math.floor(rp.total / rp.count);
      else { const max = Math.max(1, Math.floor(rp.remaining * 2 / rp.remaining_count)); amount = Math.max(1, Math.floor(Math.random() * max) + 1); }
      db.prepare('UPDATE redpackets SET remaining = remaining - ?, remaining_count = remaining_count - 1 WHERE id = ?').run(amount, rid);
      db.prepare('INSERT INTO redpacket_grabs(redpacket_id,user,amount,created) VALUES(?,?,?,?)').run(rid, uid, amount, now());
      if (me.balance !== -1) db.prepare('UPDATE users SET balance = balance + ? WHERE id = ?').run(amount, uid);
      return send(res, 200, { amount, balance: q.userById.get(uid).balance });
    }

    if (p === '/api/redpacket/status' && m === 'GET') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      const rid = String(url.searchParams.get('id') || '');
      const rp = db.prepare('SELECT * FROM redpackets WHERE id=?').get(rid);
      if (!rp) return send(res, 404, { error: '红包不存在' });
      const grabs = db.prepare('SELECT g.amount, u.nickname FROM redpacket_grabs g JOIN users u ON u.id=g.user WHERE g.redpacket_id=? ORDER BY g.id').all(rid);
      return send(res, 200, { remaining: rp.remaining, remainingCount: rp.remaining_count, total: rp.total, grabs });
    }

    if (p === '/api/posts' && m === 'GET') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      const ids = new Set([uid]);
      for (const r of q.friendsOf.all(uid, uid)) ids.add(r.a === uid ? r.b : r.a);
      const marks = [...ids].map(() => '?').join(',');
      const rows = db.prepare(`SELECT * FROM posts WHERE user IN (${marks}) ORDER BY created DESC LIMIT 50`).all(...ids);
      return send(res, 200, { posts: rows.map(p => postView(p, uid)) });
    }

    if (p === '/api/posts/create' && m === 'POST') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      const b = JSON.parse(await readRaw(req, 20000).then(String));
      const text = String(b.text || '').trim().slice(0, 2000);
      const images = Array.isArray(b.images) ? b.images.slice(0, 9).map(x => String(x).slice(0, 100)) : [];
      if (!text && !images.length) return send(res, 400, { error: '内容不能为空' });
      const id = 'p' + crypto.randomBytes(8).toString('hex');
      db.prepare('INSERT INTO posts(id,user,text,images,created) VALUES(?,?,?,?,?)').run(id, uid, text, JSON.stringify(images), now());
      return send(res, 200, { post: postView(db.prepare('SELECT * FROM posts WHERE id=?').get(id), uid) });
    }

    if (p === '/api/posts/like' && m === 'POST') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      const b = JSON.parse(await readRaw(req, 10000).then(String));
      const pid = String(b.postId || '');
      if (!db.prepare('SELECT id FROM posts WHERE id=?').get(pid)) return send(res, 404, { error: '动态不存在' });
      const liked = !!db.prepare('SELECT 1 FROM post_likes WHERE post_id=? AND user=?').get(pid, uid);
      if (liked) db.prepare('DELETE FROM post_likes WHERE post_id=? AND user=?').run(pid, uid);
      else db.prepare('INSERT INTO post_likes(post_id,user) VALUES(?,?)').run(pid, uid);
      const cnt = db.prepare('SELECT COUNT(*) AS c FROM post_likes WHERE post_id=?').get(pid).c;
      return send(res, 200, { liked: !liked, likes: cnt });
    }

    if (p === '/api/posts/comment' && m === 'POST') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      const b = JSON.parse(await readRaw(req, 10000).then(String));
      const pid = String(b.postId || '');
      const text = String(b.text || '').trim().slice(0, 500);
      if (!text) return send(res, 400, { error: '评论不能为空' });
      if (!db.prepare('SELECT id FROM posts WHERE id=?').get(pid)) return send(res, 404, { error: '动态不存在' });
      const r = db.prepare('INSERT INTO post_comments(post_id,user,text,created) VALUES(?,?,?,?)').run(pid, uid, text, now());
      const c = db.prepare('SELECT c.*, u.nickname AS userName FROM post_comments c JOIN users u ON u.id=c.user WHERE c.id=?').get(Number(r.lastInsertRowid));
      return send(res, 200, { comment: c });
    }

    if (p === '/api/poll' && m === 'GET') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      const since = +(url.searchParams.get('since') || 0);
      const convs = [];
      for (const r of q.friendsOf.all(uid, uid)) {
        const other = r.a === uid ? r.b : r.a;
        convs.push(dmConv(uid, other));
      }
      for (const g of q.myGroups.all(uid)) convs.push(g.id);
      if (!convs.length) return send(res, 200, { messages: [] });
      const marks = convs.map(() => '?').join(',');
      const rows = db.prepare(`
        SELECT m.*, u.nickname AS senderName FROM messages m
        JOIN users u ON u.id = m.sender
        WHERE m.ts > ? AND m.sender != ? AND m.conv IN (${marks})
        ORDER BY m.id DESC LIMIT 20
      `).all(since, uid, ...convs);
      return send(res, 200, { messages: rows.map(msgView), now: now() });
    }

    if (p === '/api/me' && m === 'GET') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      return send(res, 200, { user: userPub(me) });
    }

    if (p === '/api/profile' && m === 'POST') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      const b = JSON.parse(await readRaw(req, 10000).then(String));
      const nickname = String(b.nickname || '').trim().slice(0, 20) || me.username;
      db.prepare('UPDATE users SET nickname=? WHERE id=?').run(nickname, uid);
      return send(res, 200, { nickname });
    }

    if (p === '/api/paypass/status' && m === 'GET') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      return send(res, 200, { enabled: !!me.pay_pass });
    }

    if (p === '/api/paypass/set' && m === 'POST') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      const b = JSON.parse(await readRaw(req, 10000).then(String));
      const oldPass = String(b.oldPass || '');
      const newPass = String(b.newPass || '');
      if (!/^\d{6}$/.test(newPass)) return send(res, 400, { error: '支付密码需 6 位数字' });
      if (me.pay_pass) {
        if (!checkPass(oldPass, me.pay_pass)) return send(res, 400, { error: '原支付密码错误' });
      }
      db.prepare('UPDATE users SET pay_pass=? WHERE id=?').run(hashPass(newPass), uid);
      return send(res, 200, { ok: true });
    }

    if (p === '/api/paypass/verify' && m === 'POST') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      const b = JSON.parse(await readRaw(req, 10000).then(String));
      const pass = String(b.pass || '');
      if (!me.pay_pass) return send(res, 200, { ok: true }); // 未设置支付密码，直接通过
      if (!checkPass(pass, me.pay_pass)) return send(res, 400, { error: '支付密码错误' });
      return send(res, 200, { ok: true });
    }

    if (p === '/api/avatar' && m === 'POST') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      const buf = await readRaw(req, 2 * 1024 * 1024);
      const ct = (req.headers['content-type'] || '').split(';')[0];
      if (!ct.startsWith('image/')) return send(res, 400, { error: '只接受图片' });
      const fid = crypto.randomUUID();
      const ext = ct.includes('png') ? 'png' : ct.includes('webp') ? 'webp' : ct.includes('gif') ? 'gif' : 'jpg';
      fs.writeFileSync(path.join(FILES, fid), buf);
      q.insFile.run(fid, uid, 'avatar.' + ext, ct, buf.length, now());
      q.setAvatar.run(fid, uid);
      return send(res, 200, { avatar: fid });
    }

    if (p === '/api/friends' && m === 'GET') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      const on = new Set(online());
      const rows = q.friendsOf.all(uid, uid);
      const out = rows.map(r => {
        const other = q.userById.get(r.a === uid ? r.b : r.a);
        if (!other) return null;
        const u = userPub(other); u.online = on.has(other.id); return u;
      }).filter(Boolean);
      // 每个用户的好友列表里都有 AI 助手（仅聊天）
      const ai = q.userById.get(AI_ID);
      if (ai) {
        const aiPub = userPub(ai);
        aiPub.online = true;
        aiPub.isAI = true;
        aiPub.balance = undefined;
        out.unshift(aiPub);
      }
      const last = lastMsgs(out.map(u => dmConv(uid, u.id)));
      out.forEach(u => { u.last = last.get(dmConv(uid, u.id)) || null; });
      return send(res, 200, { friends: out });
    }

    if (p === '/api/friends/add' && m === 'POST') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      const b = JSON.parse(await readRaw(req, 10000).then(String));
      const target = q.userByName.get(String(b.username || '').trim());
      if (!target) return send(res, 404, { error: '用户不存在' });
      if (target.id === uid) return send(res, 400, { error: '不能加自己' });
      q.insFriend.run(Math.min(uid, target.id), Math.max(uid, target.id), now());
      return send(res, 200, { user: userPub(target) });
    }

    if (p === '/api/friends/remove' && m === 'POST') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      const b = JSON.parse(await readRaw(req, 10000).then(String));
      q.rmFriend.run(uid, +b.userId, +b.userId, uid);
      return send(res, 200, { ok: true });
    }

    if (p === '/api/online' && m === 'GET') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      const out = online().filter(x => x !== uid).map(id => q.userById.get(id)).filter(Boolean).map(userPub);
      return send(res, 200, { users: out });
    }

    if (p === '/api/groups' && m === 'GET') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      const groups = q.myGroups.all(uid).map(g => {
        const mem = q.members.all(g.id).map(r => q.userById.get(r.user_id)).filter(Boolean);
        const lastArr = q.hist.get(g.id, 1);
        return {
          id: g.id, name: g.name, owner: g.owner,
          members: mem.map(userPub),
          last: lastArr ? msgView(lastArr) : null,
        };
      });
      return send(res, 200, { groups });
    }

    if (p === '/api/groups/create' && m === 'POST') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      const b = JSON.parse(await readRaw(req, 10000).then(String));
      const name = String(b.name || '').trim().slice(0, 30);
      if (!name) return send(res, 400, { error: '群名不能为空' });
      const id = 'g' + crypto.randomBytes(5).toString('hex');
      q.insGroup.run(id, name, uid, now());
      q.addMember.run(id, uid);
      for (const mid of Array.isArray(b.memberIds) ? b.memberIds : []) {
        if (Number.isInteger(mid) && q.userById.get(mid)) q.addMember.run(id, mid);
      }
      broadcast({ t: 'group-updated' });
      return send(res, 200, { group: q.groupById.get(id) });
    }

    if (p === '/api/groups/invite' && m === 'POST') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      const b = JSON.parse(await readRaw(req, 10000).then(String));
      const g = String(b.groupId || '');
      if (!q.groupById.get(g) || !isMember(g, uid)) return send(res, 400, { error: '不是群成员' });
      let target = q.userById.get(+b.userId);
      if (!target && b.username) target = q.userByName.get(String(b.username).trim());
      if (!target) return send(res, 404, { error: '用户不存在' });
      q.addMember.run(g, target.id);
      broadcast({ t: 'group-updated' });
      return send(res, 200, { ok: true });
    }

    if (p === '/api/groups/leave' && m === 'POST') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      const b = JSON.parse(await readRaw(req, 10000).then(String));
      q.rmMember.run(String(b.groupId || ''), uid);
      broadcast({ t: 'group-updated' });
      return send(res, 200, { ok: true });
    }

    if (p === '/api/files' && m === 'POST') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      const buf = await readRaw(req);
      if (!buf.length) return send(res, 400, { error: 'empty' });
      const ct = (req.headers['content-type'] || 'application/octet-stream').split(';')[0];
      const name = String(url.searchParams.get('name') || '文件').slice(0, 80);
      const id = crypto.randomUUID();
      fs.writeFileSync(path.join(FILES, id), buf);
      q.insFile.run(id, uid, name, ct, buf.length, now());
      return send(res, 200, { id, name, mime: ct, size: buf.length, url: '/files/' + id });
    }

    if (p.startsWith('/files/') && m === 'GET') {
      const fid = p.slice('/files/'.length);
      if (!me) return send(res, 401, { error: 'unauthorized' });
      const f = q.fileById.get(fid);
      if (!f) return send(res, 404, 'not found', 'text/plain');
      const fp = path.join(FILES, path.basename(fid));
      if (!fs.existsSync(fp)) return send(res, 404, 'file missing', 'text/plain');
      res.writeHead(200, {
        'Content-Type': f.mime || 'application/octet-stream',
        'Content-Length': fs.statSync(fp).size,
        'Content-Disposition': f.name && !f.name.startsWith('avatar') ? `attachment; filename="${encodeURIComponent(f.name)}"` : 'inline',
      });
      fs.createReadStream(fp).pipe(res);
      return;
    }

    if (p === '/api/messages/send' && m === 'POST') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      const b = JSON.parse(await readRaw(req, 20000).then(String));
      const conv = String(b.conv || '').trim();
      if (!/^(u:\d+:\d+|g[0-9a-f]{10})$/.test(conv)) return send(res, 400, { error: 'bad conv' });
      if (!isMember(conv, uid)) return send(res, 400, { error: '不是会话成员' });
      const type = ['text', 'image', 'file', 'audio'].includes(b.type) ? b.type : 'text';
      const text = type === 'text' ? String(b.text || '').trim().slice(0, 2000) : null;
      const file = type === 'text' ? null : String(b.fileId || '');
      if (type !== 'text') {
        const f = q.fileById.get(file);
        if (!f || f.user !== uid) return send(res, 400, { error: '文件不存在' });
        if (type === 'image' && !(f.mime || '').startsWith('image/')) return send(res, 400, { error: '不是图片' });
        if (type === 'audio' && !/(audio\/|webm|ogg|mpeg)/.test(f.mime || '')) return send(res, 400, { error: '不是音频' });
      }
      if (type === 'text' && !text) return send(res, 400, { error: 'empty' });
      const r = q.insMsg.run(conv, uid, type, text, type === 'text' ? null : file, now());
      const msg = msgView(q.msgById.get(Number(r.lastInsertRowid)));
      broadcastMsg(conv, msg);

      // 发给 AI 助手的文本消息，自动生成回复
      const convParts = conv.split(':');
      const aiTarget = conv[0] === 'u' && (convParts[1] === String(AI_ID) || convParts[2] === String(AI_ID));
      if (aiTarget && type === 'text') {
        setTimeout(async () => {
          try {
            const history = q.hist.all(conv, 8).reverse().map(r => ({ sender: r.sender, text: r.text }));
            const replyText = await aiReply(text, history);
            const ar = q.insMsg.run(conv, AI_ID, 'text', replyText, null, now());
            const am = msgView(q.msgById.get(Number(ar.lastInsertRowid)));
            broadcastMsg(conv, am);
          } catch (e) { console.error('AI 回复失败', e.message); }
        }, 400);
      }
      return send(res, 200, { msg });
    }

    if (p.startsWith('/api/messages/') && m === 'GET') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      const conv = decodeURIComponent(p.slice('/api/messages/'.length));
      if (!/^(u:\d+:\d+|g[0-9a-f]{10})$/.test(conv) || !isMember(conv, uid)) return send(res, 404, { error: 'not found' });
      const limit = Math.min(100, +(url.searchParams.get('limit') || 50));
      const rows = q.hist.all(conv, limit).reverse().map(msgView);
      return send(res, 200, { messages: rows });
    }

    // ---- 静态资源 ----
    if (!p.startsWith('/api/') && m === 'GET') {
      let rel = p === '/' ? 'index.html' : p.replace(/^\/+/, '');
      const full = path.join(ROOT, 'public', path.normalize(rel));
      if (!full.startsWith(path.join(ROOT, 'public'))) return send(res, 403, 'forbidden', 'text/plain');
      fs.readFile(full, (err, buf) => {
        if (err) return send(res, 404, 'not found', 'text/plain');
        const ext = path.extname(full);
        const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.apk': 'application/vnd.android.package-archive' };
        res.writeHead(200, { 'Content-Type': types[ext] || 'application/octet-stream', 'Cache-Control': 'no-cache, no-store, must-revalidate' });
        res.end(buf);
      });
      return;
    }

    return send(res, 404, { error: 'not found' });
  } catch (e) {
    console.error(e);
    if (!res.headersSent) send(res, 500, { error: 'server error' });
  }
});

function msgView(row) {
  if (!row) return null;
  const f = row.file ? q.fileById.get(row.file) : null;
  return {
    id: row.id, conv: row.conv, sender: row.sender, senderName: row.senderName || '未知',
    type: row.type, text: row.text || '', ts: row.ts,
    file: f ? { id: f.id, name: f.name, mime: f.mime, size: f.size } : null,
  };
}
function postView(post, uid) {
  const u = q.userById.get(post.user);
  const likes = db.prepare('SELECT COUNT(*) AS c FROM post_likes WHERE post_id=?').get(post.id).c;
  const liked = !!db.prepare('SELECT 1 FROM post_likes WHERE post_id=? AND user=?').get(post.id, uid);
  const comments = db.prepare('SELECT c.id, c.text, c.created, u.nickname AS userName FROM post_comments c JOIN users u ON u.id=c.user WHERE c.post_id=? ORDER BY c.id LIMIT 50').all(post.id);
  let images = [];
  try { images = post.images ? JSON.parse(post.images) : []; } catch {}
  return {
    id: post.id, user: post.user, userName: u ? u.nickname : '未知', avatar: u ? u.avatar : null,
    text: post.text || '', images, created: post.created,
    likes, liked, comments,
  };
}
function lastMsgs(convs) {
  const out = new Map();
  if (!convs.length) return out;
  const marks = convs.map(() => '?').join(',');
  const rows = db.prepare(`
    SELECT m.*, u.nickname AS senderName FROM messages m JOIN users u ON u.id=m.sender
    WHERE m.conv IN (${marks}) AND m.id IN (
      SELECT MAX(id) FROM messages WHERE conv IN (${marks}) GROUP BY conv)
  `).all(...convs, ...convs);
  for (const r of rows) out.set(r.conv, msgView(r));
  return out;
}
function broadcastMsg(conv, msg) {
  const uids = new Set();
  if (conv[0] === 'g') for (const r of q.members.all(conv)) uids.add(r.user_id);
  else { const [, a, b] = conv.split(':'); uids.add(+a); uids.add(+b); }
  const data = JSON.stringify({ t: 'msg', msg });
  for (const uid of uids) {
    const s = conns.get(uid); if (!s) continue;
    for (const ws of s) if (ws.readyState === 1) ws.send(data);
  }
}

// ---------- WebSocket ----------
const wss = new WebSocket.Server({ noServer: true });
wss.on('connection', (ws, req) => {
  let uid = null;
  try { uid = checkToken(new URL(req.url, 'http://x').searchParams.get('token') || ''); } catch {}
  if (!uid || !q.userById.get(uid)) { ws.close(4001); return; }
  if (!conns.has(uid)) conns.set(uid, new Set());
  conns.get(uid).add(ws);
  ws.send(JSON.stringify({ t: 'hello', me: uid, online: online() }));
  broadcast({ t: 'presence', uid, on: true });

  ws.on('message', raw => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (m.t === 'relay' && Number.isInteger(m.to) && m.data !== undefined) {
      sendTo(m.to, { t: 'relay', from: uid, data: m.data });
    }
  });
  ws.on('close', () => {
    const s = conns.get(uid);
    if (s) { s.delete(ws); if (!s.size) { conns.delete(uid); broadcast({ t: 'presence', uid, on: false }); } }
  });
});

server.on('upgrade', (req, socket, head) => {
  if (new URL(req.url, 'http://x').pathname !== '/ws') { socket.destroy(); return; }
  wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req));
});

server.listen(PORT, '0.0.0.0', () => {
  console.log('轻聊 running at http://127.0.0.1:' + PORT);
  for (const a of Object.values(os.networkInterfaces()).flat().filter(i => i && i.family === 'IPv4' && !i.internal))
    console.log('  LAN: http://' + a.address + ':' + PORT);
});
