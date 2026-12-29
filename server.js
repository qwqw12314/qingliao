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
// 按类型分文件夹：music / voice / image / video / file / avatar
const FILE_KINDS = ['music', 'voice', 'image', 'video', 'file', 'avatar'];
function kindDir(kind) {
  const k = FILE_KINDS.includes(kind) ? kind : 'file';
  const d = path.join(FILES, k);
  fs.mkdirSync(d, { recursive: true });
  return d;
}
function filePathOf(f) {
  if (!f) return null;
  const kind = FILE_KINDS.includes(f.kind) ? f.kind : 'file';
  const p = path.join(FILES, kind, path.basename(f.id));
  if (fs.existsSync(p)) return p;
  // 兼容旧文件（未分类时在根目录）
  const legacy = path.join(FILES, path.basename(f.id));
  return fs.existsSync(legacy) ? legacy : p;
}
for (const k of FILE_KINDS) fs.mkdirSync(path.join(FILES, k), { recursive: true });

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
CREATE TABLE IF NOT EXISTS files(id TEXT PRIMARY KEY, user INTEGER NOT NULL, name TEXT, mime TEXT, size INTEGER, kind TEXT NOT NULL DEFAULT 'file', created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS messages(id INTEGER PRIMARY KEY AUTOINCREMENT, conv TEXT NOT NULL, sender INTEGER NOT NULL,
  type TEXT NOT NULL, text TEXT, file TEXT, ts INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_msg_conv ON messages(conv, ts);
`);
// 兼容旧库：加 balance 列
try { db.exec('ALTER TABLE users ADD COLUMN balance INTEGER NOT NULL DEFAULT 0'); } catch {}
try { db.exec('ALTER TABLE users ADD COLUMN pay_pass TEXT'); } catch {}
try { db.exec('ALTER TABLE users ADD COLUMN status TEXT'); } catch {}
try { db.exec('ALTER TABLE users ADD COLUMN allow_requests INTEGER NOT NULL DEFAULT 1'); } catch {}
try { db.exec("ALTER TABLE files ADD COLUMN kind TEXT NOT NULL DEFAULT 'file'"); } catch {}
try { db.exec('ALTER TABLE users ADD COLUMN activated INTEGER NOT NULL DEFAULT 0'); } catch {}
try { db.exec('ALTER TABLE users ADD COLUMN lang TEXT'); } catch {}
try { db.exec('ALTER TABLE messages ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0'); } catch {}
const STATUS_PRESETS = ['在忙', '摸鱼中', '开心', '勿扰', '休息中', '学习中', '游戏中', '心情不好'];
// 转账 & 红包
db.exec(`
CREATE TABLE IF NOT EXISTS transfers(id TEXT PRIMARY KEY, from_user INTEGER NOT NULL, to_user INTEGER NOT NULL, amount INTEGER NOT NULL, note TEXT, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS redpackets(id TEXT PRIMARY KEY, conv TEXT NOT NULL, sender INTEGER NOT NULL, total INTEGER NOT NULL, count INTEGER NOT NULL, type TEXT NOT NULL, created INTEGER NOT NULL, remaining INTEGER NOT NULL, remaining_count INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS redpacket_grabs(id INTEGER PRIMARY KEY AUTOINCREMENT, redpacket_id TEXT NOT NULL, user INTEGER NOT NULL, amount INTEGER NOT NULL, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS posts(id TEXT PRIMARY KEY, user INTEGER NOT NULL, text TEXT, images TEXT, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS post_likes(post_id TEXT NOT NULL, user INTEGER NOT NULL, PRIMARY KEY(post_id,user));
CREATE TABLE IF NOT EXISTS post_comments(id INTEGER PRIMARY KEY AUTOINCREMENT, post_id TEXT NOT NULL, user INTEGER NOT NULL, text TEXT, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS lqt(user INTEGER PRIMARY KEY, balance INTEGER NOT NULL DEFAULT 0, total_income INTEGER NOT NULL DEFAULT 0, updated INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS lqt_logs(id INTEGER PRIMARY KEY AUTOINCREMENT, user INTEGER NOT NULL, type TEXT NOT NULL, amount INTEGER NOT NULL, created INTEGER NOT NULL, note TEXT);
CREATE TABLE IF NOT EXISTS videos(id TEXT PRIMARY KEY, user INTEGER NOT NULL, file TEXT NOT NULL, caption TEXT, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS video_likes(video_id TEXT NOT NULL, user INTEGER NOT NULL, PRIMARY KEY(video_id,user));
CREATE TABLE IF NOT EXISTS video_comments(id INTEGER PRIMARY KEY AUTOINCREMENT, video_id TEXT NOT NULL, user INTEGER NOT NULL, text TEXT, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS music_likes(file_id TEXT NOT NULL, user INTEGER NOT NULL, PRIMARY KEY(file_id,user));
CREATE TABLE IF NOT EXISTS departments(id TEXT PRIMARY KEY, name TEXT NOT NULL, parent TEXT, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS employees(user INTEGER PRIMARY KEY, dept TEXT, title TEXT, verified INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS checkins(id INTEGER PRIMARY KEY AUTOINCREMENT, user INTEGER NOT NULL, date TEXT NOT NULL, time INTEGER NOT NULL, note TEXT);
CREATE TABLE IF NOT EXISTS approvals(id TEXT PRIMARY KEY, user INTEGER NOT NULL, type TEXT NOT NULL, reason TEXT, created INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending');
CREATE TABLE IF NOT EXISTS stickers(id TEXT PRIMARY KEY, user INTEGER NOT NULL, file TEXT NOT NULL, name TEXT, created INTEGER NOT NULL);
-- 小程序：投票/抽签
CREATE TABLE IF NOT EXISTS votes(id TEXT PRIMARY KEY, conv TEXT, creator INTEGER NOT NULL, question TEXT NOT NULL, options TEXT NOT NULL, created INTEGER NOT NULL, closed INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS vote_records(vote_id TEXT NOT NULL, user INTEGER NOT NULL, opt INTEGER NOT NULL, PRIMARY KEY(vote_id,user));
-- 小程序：记账
CREATE TABLE IF NOT EXISTS ledger(id INTEGER PRIMARY KEY AUTOINCREMENT, user INTEGER NOT NULL, kind TEXT NOT NULL, amount INTEGER NOT NULL, category TEXT NOT NULL, note TEXT, created INTEGER NOT NULL);
-- 小程序：待办
CREATE TABLE IF NOT EXISTS todos(id TEXT PRIMARY KEY, user INTEGER NOT NULL, conv TEXT, title TEXT NOT NULL, done INTEGER NOT NULL DEFAULT 0, due INTEGER, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS friend_requests(id TEXT PRIMARY KEY, from_user INTEGER NOT NULL, to_user INTEGER NOT NULL, message TEXT, status TEXT NOT NULL DEFAULT 'pending', created INTEGER NOT NULL);
`);

// ---------- AI 配置（独立文件，不写死在代码里）----------
let AI_CFG = null;
try { AI_CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'ai-config.json'), 'utf8')); } catch {}
// ---------- AI 公众号（系统用户 id=0）----------
const AI_ID = 0;
const OFFICIAL_NAME = (CFG.official && CFG.official.name) || '轻聊公众号';
const OFFICIAL_MENU = (CFG.official && CFG.official.menu) || [
  { key: '最新公告', text: '最新公告' },
  { key: '使用帮助', text: '使用帮助' },
  { key: '联系客服', text: '联系客服' },
];
try {
  if (!db.prepare('SELECT id FROM users WHERE id=?').get(AI_ID)) {
    db.prepare('INSERT INTO users(id,username,nickname,pass,balance,created) VALUES(?,?,?,?,?,?)')
      .run(AI_ID, 'ai_assistant', OFFICIAL_NAME, '!nologin!', -1, Date.now());
  } else {
    db.prepare('UPDATE users SET nickname=? WHERE id=?').run(OFFICIAL_NAME, AI_ID);
  }
} catch (e) { console.error('AI 公众号初始化失败', e.message); }

// ---------- 小聊 AI 助手（系统用户 id=-1）----------
const AI_HELPER_ID = -1;
const HELPER_NAME = '小聊';
try {
  if (!db.prepare('SELECT id FROM users WHERE id=?').get(AI_HELPER_ID)) {
    db.prepare('INSERT INTO users(id,username,nickname,pass,balance,created) VALUES(?,?,?,?,?,?)')
      .run(AI_HELPER_ID, 'xiaoliao_ai', HELPER_NAME, '!nologin!', -1, Date.now());
  } else {
    db.prepare('UPDATE users SET nickname=? WHERE id=?').run(HELPER_NAME, AI_HELPER_ID);
  }
} catch (e) { console.error('小聊初始化失败', e.message); }
function aiFallback(text) {
  const t = String(text || '');
  // 公众号菜单固定回复
  if (/最新公告/.test(t)) return '📢 最新公告：轻聊 v1.2.5 已上线，新增 67音乐、视频号、零钱通、蓝牙聊天等功能，欢迎体验！';
  if (/使用帮助/.test(t)) return '📖 使用帮助：\n· 聊天：点「微信」页好友开始\n· 发红包/转账：聊天页顶栏 💰🧧\n· 朋友圈/视频号/音乐：去「发现」页\n· 钱包/零钱通：去「我 → 服务」';
  if (/联系客服/.test(t)) return '☎️ 客服：如有问题可直接在这里留言，我们会尽快回复。也可在「我 → 个人设置」查看账号信息。';
  if (/你好|hi|hello|嗨|哈喽/i.test(t)) return '你好呀！这里是轻聊公众号 🤖 有什么可以帮你的吗？';
  if (/你是谁|什么|名字|公众号/.test(t)) return '我是轻聊官方公众号，为你提供公告、功能指引和在线答疑。点下方菜单或直接提问都可以～';
  if (/谢谢|感谢/.test(t)) return '不客气～有需要随时找我们 😊';
  if (/拜拜|再见|bye/.test(t)) return '再见！欢迎下次再来 👋';
  if (/红包|转账|钱|余额/.test(t)) return '你可以在「我 → 服务 → 钱包」查看余额、零钱通，在聊天页顶栏给好友转账或发红包 💰';
  if (/朋友圈|动态/.test(t)) return '去「发现」页发条动态吧，可以发文字和图片，还能点赞评论 📱';
  if (/通话|语音|视频/.test(t)) return '在好友聊天页点 📞 或 📹 就能语音/视频通话啦～';
  if (/音乐/.test(t)) return '🎵 去「发现 → 67音乐」上传或播放歌曲吧！';
  if (/视频号/.test(t)) return '▶️ 去「发现 → 视频号」刷视频、发布视频～';
  if (/没网|蓝牙|断网/.test(t)) return '📴 没网时打开 App 选「没网，蓝牙聊天」，两部手机配对后即可离线聊天。';
  if (/好|行|可以|嗯/.test(t)) return '好的～还有什么想了解的吗？';
  if (/\?|？/.test(t)) return '这个问题我们记下啦，会尽快完善～你也可以试试下方菜单。';
  const replies = [
    '收到，感谢反馈～',
    '好的，我们已记录你的消息 😊',
    '轻聊持续更新中，欢迎体验新功能！',
    '有疑问可以点下方菜单查看帮助。',
  ];
  return replies[Math.floor(Math.random() * replies.length)];
}

// ---------- 小聊：账号信息查询 ----------
function helperReply(uid, text) {
  const t = String(text || '');
  const u = q.userById.get(uid);
  if (!u) return '账号信息读取失败，请重新登录试试。';
  const money = v => v === -1 ? '∞（管理员无限）' : (v + ' 元');
  try {
    if (/余额|钱包|多少钱|零钱\b/.test(t) && !/零钱通/.test(t)) {
      const lqt = db.prepare('SELECT balance FROM lqt WHERE user=?').get(uid);
      return `💰 你的钱包余额：${money(u.balance)}\n零钱通余额：${lqt ? lqt.balance : 0} 元\n\n想充值/看明细可在「我 → 服务 → 钱包」。`;
    }
    if (/零钱通/.test(t)) {
      const lqt = db.prepare('SELECT * FROM lqt WHERE user=?').get(uid);
      if (!lqt) return '📈 你还没有开通零钱通，去「我 → 服务 → 钱包 → 零钱通」存点钱试试。';
      return `📈 零钱通余额：${lqt.balance} 元\n累计收益：${lqt.total_income} 元\n\n可在「我 → 服务 → 钱包 → 零钱通」存取。`;
    }
    if (/账单|转账记录|消费|支出|收入/.test(t)) {
      const rows = db.prepare('SELECT * FROM transfers WHERE from_user=? OR to_user=? ORDER BY created DESC LIMIT 5').all(uid, uid);
      if (!rows.length) return '📋 你还没有转账/充值记录。';
      const lines = rows.map(r => {
        const out = r.from_user === uid;
        const other = out ? q.userById.get(r.to_user) : q.userById.get(r.from_user);
        const who = other ? other.nickname : (r.note && r.note.startsWith('充值') ? '手机充值' : '系统');
        return `· ${new Date(r.created).toLocaleDateString()} ${out ? '转出' : '转入'} ${r.amount} 元（${who}）`;
      });
      return '📋 最近账单：\n' + lines.join('\n');
    }
    if (/红包/.test(t)) {
      const got = db.prepare('SELECT COUNT(*) c, COALESCE(SUM(amount),0) s FROM redpacket_grabs WHERE user=?').get(uid);
      return `🧧 你一共抢过 ${got.c} 个红包，累计 ${got.s} 元。\n去聊天页顶栏可以发红包哦～`;
    }
    if (/好友/.test(t)) {
      const c = db.prepare('SELECT COUNT(*) c FROM friends WHERE a=? OR b=?').get(uid, uid).c;
      return `👥 你当前有 ${c} 位好友。可在「通讯录」查看，右上角＋添加。`;
    }
    if (/群/.test(t)) {
      const c = db.prepare('SELECT COUNT(*) c FROM group_members WHERE user_id=?').get(uid).c;
      return `👥 你加入了 ${c} 个群聊。可在「通讯录 → 群聊」查看。`;
    }
    if (/账号|资料|注册|用户名|我是谁|信息/.test(t)) {
      const created = new Date(u.created).toLocaleDateString();
      const status = u.status ? u.status : '未设置';
      return `👤 账号信息：\n· 用户名：${u.username}\n· 昵称：${u.nickname}\n· 注册时间：${created}\n· 状态：${status}\n· 余额：${money(u.balance)}`;
    }
    if (/能做什么|帮助|功能|怎么用|help/i.test(t)) {
      return '🤖 我是小聊，可以帮你查账号信息：\n· 余额 / 钱包\n· 零钱通\n· 账单 / 转账记录\n· 红包记录\n· 好友数 / 群数\n· 账号资料\n\n直接问我「我余额多少」「我的账单」就行～';
    }
  } catch (e) { return '查询时出了点问题，请稍后再试。'; }
  // 没命中具体查询 → 交给 AI 通用对话
  return null;
}

// 调用真实 AI（OpenAI 兼容接口），失败自动回退到规则回复
async function aiReply(text, history) {
  if (!AI_CFG || !AI_CFG.api_key || !AI_CFG.api_url) return aiFallback(text);
  try {
    const messages = [
      { role: 'system', content: '你是轻聊 App 的官方公众号助手，昵称「轻聊公众号」。用简短、亲切、口语化的中文回复（一般 1-3 句话），可以带少量 emoji。你是官方客服/资讯账号，回答问题、介绍功能、提供帮助。' },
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
  insFile: db.prepare('INSERT INTO files(id,user,name,mime,size,kind,created) VALUES(?,?,?,?,?,?,?)'),
  fileById: db.prepare('SELECT * FROM files WHERE id=?'),
  insMsg: db.prepare('INSERT INTO messages(conv,sender,type,text,file,ts) VALUES(?,?,?,?,?,?)'),
  msgById: db.prepare('SELECT * FROM messages WHERE id=?'),
  hist: db.prepare('SELECT m.*, u.nickname AS senderName FROM messages m JOIN users u ON u.id=m.sender WHERE m.conv=? ORDER BY m.id DESC LIMIT ?'),
};

// ---------- 企业组织初始化 ----------
(function initOrg() {
  try {
    const presets = [
      { id: 'd_root', name: '轻聊科技', parent: null },
      { id: 'd_tech', name: '技术部', parent: 'd_root' },
      { id: 'd_product', name: '产品部', parent: 'd_root' },
      { id: 'd_ops', name: '运营部', parent: 'd_root' },
    ];
    for (const d of presets) {
      if (!db.prepare('SELECT id FROM departments WHERE id=?').get(d.id)) {
        db.prepare('INSERT INTO departments(id,name,parent,created) VALUES(?,?,?,?)').run(d.id, d.name, d.parent, Date.now());
      }
    }
    // admin 作为企业管理员
    const admin = q.userByName.get('admin');
    if (admin && !db.prepare('SELECT user FROM employees WHERE user=?').get(admin.id)) {
      db.prepare('INSERT INTO employees(user,dept,title,verified) VALUES(?,?,?,?)').run(admin.id, 'd_root', '企业管理员', 1);
    }
  } catch (e) { console.error('企业初始化失败', e.message); }
})();

// ---------- 旧文件迁移：按 mime 归类到子文件夹 ----------
(function migrateFiles() {
  try {
    const rows = db.prepare("SELECT * FROM files WHERE kind IS NULL OR kind='file'").all();
    for (const f of rows) {
      let kind = 'file';
      const mime = f.mime || '';
      if (f.name && f.name.startsWith('avatar')) kind = 'avatar';
      else if (mime.startsWith('image/')) kind = 'image';
      else if (mime.startsWith('video/')) kind = 'video';
      else if (mime.startsWith('audio/')) {
        // 语音消息 vs 音乐：语音是 webm/ogg 且名字是"语音"
        const isVoice = /语音/.test(f.name || '') || /webm|ogg/.test(mime);
        kind = isVoice ? 'voice' : 'music';
      }
      if (kind !== (f.kind || 'file')) db.prepare('UPDATE files SET kind=? WHERE id=?').run(kind, f.id);
      const legacy = path.join(FILES, path.basename(f.id));
      const target = path.join(FILES, kind, path.basename(f.id));
      if (fs.existsSync(legacy) && !fs.existsSync(target)) {
        try { fs.renameSync(legacy, target); } catch (e) {}
      }
    }
    if (rows.length) console.log('文件迁移完成:', rows.length, '个');
  } catch (e) { console.error('文件迁移失败', e.message); }
})();

// ---------- 工具 ----------
const START = Date.now();
const now = () => Date.now();
function send(res, code, data, type = 'application/json; charset=utf-8') {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(typeof data === 'string' ? data : JSON.stringify(data));
}
function userPub(u) {
  return { id: u.id, username: u.username, nickname: u.nickname, avatar: u.avatar || null, balance: u.balance == null ? 0 : u.balance, isAdmin: (CFG.admin_usernames || []).includes(u.username), isAI: u.id === AI_ID || u.id === AI_HELPER_ID, isOfficial: u.id === AI_ID, isAIAssist: u.id === AI_HELPER_ID, status: u.status || null, activated: !!u.activated, lang: u.lang || null, allowRequests: u.allow_requests !== 0 };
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
const rooms = new Map(); // roomId -> Set<uid>（多人语音/视频通话房间）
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
      // 实时推送到账给收款方
      sendTo(to, { t: 'money', amount, fromName: me.nickname, note, kind: 'transfer' });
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
      // 实时推送到账给收款方
      sendTo(target.id, { t: 'money', amount, fromName: me.nickname, note, kind: 'transfer' });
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
      if (!/^(u:-?\d+:-?\d+|g[0-9a-f]{10})$/.test(conv) || !isMember(conv, uid)) return send(res, 400, { error: 'bad conv' });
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

    if (p === '/api/activate' && m === 'POST') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      const b = JSON.parse(await readRaw(req, 10000).then(String));
      const lang = b.lang === 'en' ? 'en' : 'zh';
      db.prepare('UPDATE users SET activated=1, lang=? WHERE id=?').run(lang, uid);
      return send(res, 200, { ok: true, lang });
    }

    // ===== 企业版接口 =====
    if (p === '/api/enterprise/info' && m === 'GET') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      const depts = db.prepare('SELECT * FROM departments ORDER BY created').all();
      const emps = db.prepare(`SELECT e.user, e.dept, e.title, e.verified, u.nickname, u.avatar FROM employees e JOIN users u ON u.id=e.user`).all();
      const meEmp = db.prepare('SELECT * FROM employees WHERE user=?').get(uid);
      return send(res, 200, { company: '轻聊科技', isEnterprise: !!meEmp, me: meEmp || null, departments: depts, employees: emps });
    }

    if (p === '/api/enterprise/checkin' && m === 'POST') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      const b = JSON.parse(await readRaw(req, 10000).then(String));
      const day = new Date().toISOString().slice(0, 10);
      const exist = db.prepare('SELECT id FROM checkins WHERE user=? AND date=?').get(uid, day);
      if (exist) return send(res, 400, { error: '今天已打卡' });
      db.prepare('INSERT INTO checkins(user,date,time,note) VALUES(?,?,?,?)').run(uid, day, now(), String(b.note || '').slice(0, 100));
      return send(res, 200, { ok: true, time: now() });
    }

    if (p === '/api/enterprise/checkin/status' && m === 'GET') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      const day = new Date().toISOString().slice(0, 10);
      const row = db.prepare('SELECT * FROM checkins WHERE user=? AND date=?').get(uid, day);
      const total = db.prepare('SELECT COUNT(*) c FROM checkins WHERE user=?').get(uid).c;
      return send(res, 200, { today: row || null, total });
    }

    if (p === '/api/enterprise/approval/create' && m === 'POST') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      const b = JSON.parse(await readRaw(req, 10000).then(String));
      const type = String(b.type || '请假').slice(0, 20);
      const reason = String(b.reason || '').trim().slice(0, 300);
      if (!reason) return send(res, 400, { error: '请填写事由' });
      const id = 'a' + crypto.randomBytes(6).toString('hex');
      db.prepare('INSERT INTO approvals(id,user,type,reason,created,status) VALUES(?,?,?,?,?,?)').run(id, uid, type, reason, now(), 'pending');
      return send(res, 200, { ok: true, id });
    }

    if (p === '/api/enterprise/approval/list' && m === 'GET') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      const isAdminUser = (CFG.admin_usernames || []).includes(me.username);
      const rows = isAdminUser
        ? db.prepare('SELECT a.*, u.nickname FROM approvals a JOIN users u ON u.id=a.user ORDER BY a.created DESC LIMIT 50').all()
        : db.prepare('SELECT a.*, u.nickname FROM approvals a JOIN users u ON u.id=a.user WHERE a.user=? ORDER BY a.created DESC LIMIT 50').all(uid);
      return send(res, 200, { approvals: rows });
    }

    if (p === '/api/enterprise/approval/handle' && m === 'POST') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      if (!(CFG.admin_usernames || []).includes(me.username)) return send(res, 403, { error: '没有权限' });
      const b = JSON.parse(await readRaw(req, 10000).then(String));
      const status = b.status === 'approved' ? 'approved' : (b.status === 'rejected' ? 'rejected' : null);
      if (!status) return send(res, 400, { error: '状态错误' });
      db.prepare('UPDATE approvals SET status=? WHERE id=?').run(status, String(b.id || ''));
      return send(res, 200, { ok: true });
    }

    if (p === '/api/enterprise/stats' && m === 'GET') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      if (!(CFG.admin_usernames || []).includes(me.username)) return send(res, 403, { error: '没有权限' });
      const users = db.prepare('SELECT COUNT(*) c FROM users WHERE id >= 0').get().c;
      const groups = db.prepare('SELECT COUNT(*) c FROM groups').get().c;
      const messages = db.prepare('SELECT COUNT(*) c FROM messages').get().c;
      const money = db.prepare('SELECT COALESCE(SUM(balance),0) s FROM users WHERE id >= 0 AND balance > 0').get().s;
      const onlineCount = conns.size;
      return send(res, 200, { users, groups, messages, money, online: onlineCount });
    }

    if (p === '/api/enterprise/users' && m === 'GET') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      if (!(CFG.admin_usernames || []).includes(me.username)) return send(res, 403, { error: '没有权限' });
      const rows = db.prepare('SELECT id,username,nickname,balance,created FROM users WHERE id >= 0 ORDER BY created DESC LIMIT 200').all();
      return send(res, 200, { users: rows });
    }

    // ===== 表情包 =====
    if (p === '/api/stickers' && m === 'GET') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      const rows = db.prepare('SELECT * FROM stickers ORDER BY created DESC LIMIT 100').all();
      return send(res, 200, { stickers: rows.map(s => ({ id: s.id, name: s.name || '表情', url: '/files/' + s.file })) });
    }

    if (p === '/api/stickers/add' && m === 'POST') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      const b = JSON.parse(await readRaw(req, 10000).then(String));
      const f = q.fileById.get(String(b.fileId || ''));
      if (!f || f.user !== uid) return send(res, 400, { error: '图片不存在' });
      const id = 's' + crypto.randomBytes(6).toString('hex');
      db.prepare('INSERT INTO stickers(id,user,file,name,created) VALUES(?,?,?,?,?)').run(id, uid, f.id, String(b.name || '表情').slice(0, 30), now());
      return send(res, 200, { ok: true, id });
    }

    // ===== 小程序：投票 =====
    if (p === '/api/vote/create' && m === 'POST') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      const b = JSON.parse(await readRaw(req, 10000).then(String));
      const question = String(b.question || '').trim().slice(0, 100);
      const options = Array.isArray(b.options) ? b.options.map(x => String(x).trim().slice(0, 50)).filter(Boolean).slice(0, 10) : [];
      if (!question || options.length < 2) return send(res, 400, { error: '问题和至少两个选项必填' });
      const conv = String(b.conv || '').slice(0, 40);
      const id = 'v' + crypto.randomBytes(6).toString('hex');
      db.prepare('INSERT INTO votes(id,conv,creator,question,options,created) VALUES(?,?,?,?,?,?)').run(id, conv, uid, question, JSON.stringify(options), now());
      return send(res, 200, { id });
    }
    if (p === '/api/vote/view' && m === 'GET') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      const v = db.prepare('SELECT * FROM votes WHERE id=?').get(String(url.searchParams.get('id') || ''));
      if (!v) return send(res, 404, { error: '投票不存在' });
      const records = db.prepare('SELECT * FROM vote_records WHERE vote_id=?').all(v.id);
      const counts = {};
      records.forEach(r => { counts[r.opt] = (counts[r.opt] || 0) + 1; });
      const u = q.userById.get(v.creator);
      return send(res, 200, {
        id: v.id, question: v.question, options: JSON.parse(v.options), creatorName: u ? u.nickname : '未知',
        closed: !!v.closed, counts, myVote: records.find(r => r.user === uid) ? records.find(r => r.user === uid).opt : null, total: records.length,
      });
    }
    if (p === '/api/vote/pick' && m === 'POST') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      const b = JSON.parse(await readRaw(req, 10000).then(String));
      const v = db.prepare('SELECT * FROM votes WHERE id=?').get(String(b.id || ''));
      if (!v) return send(res, 404, { error: '投票不存在' });
      if (v.closed) return send(res, 400, { error: '投票已结束' });
      const opt = Math.floor(+b.opt || 0);
      if (opt < 0 || opt >= JSON.parse(v.options).length) return send(res, 400, { error: '选项无效' });
      db.prepare('INSERT OR REPLACE INTO vote_records(vote_id,user,opt) VALUES(?,?,?)').run(v.id, uid, opt);
      return send(res, 200, { ok: true });
    }

    // ===== 小程序：记账 =====
    if (p === '/api/ledger/add' && m === 'POST') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      const b = JSON.parse(await readRaw(req, 10000).then(String));
      const kind = b.kind === 'income' ? 'income' : 'expense';
      const amount = Math.floor(+b.amount || 0);
      if (amount <= 0) return send(res, 400, { error: '金额无效' });
      const category = String(b.category || '其它').slice(0, 20);
      db.prepare('INSERT INTO ledger(user,kind,amount,category,note,created) VALUES(?,?,?,?,?,?)').run(uid, kind, amount, category, String(b.note || '').slice(0, 100), now());
      return send(res, 200, { ok: true });
    }
    if (p === '/api/ledger/list' && m === 'GET') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      const rows = db.prepare('SELECT * FROM ledger WHERE user=? ORDER BY created DESC LIMIT 200').all(uid);
      return send(res, 200, { items: rows });
    }
    if (p === '/api/ledger/stats' && m === 'GET') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      const rows = db.prepare("SELECT kind, SUM(amount) total, category FROM ledger WHERE user=? AND created >= ? GROUP BY kind, category").all(uid, now() - 30 * 864e5);
      return send(res, 200, { stats: rows });
    }

    // ===== 小程序：待办 =====
    if (p === '/api/todo/add' && m === 'POST') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      const b = JSON.parse(await readRaw(req, 10000).then(String));
      const title = String(b.title || '').trim().slice(0, 200);
      if (!title) return send(res, 400, { error: '标题不能为空' });
      const id = 'td' + crypto.randomBytes(6).toString('hex');
      db.prepare('INSERT INTO todos(id,user,conv,title,due,created) VALUES(?,?,?,?,?,?)').run(id, uid, String(b.conv || '').slice(0, 40), title, +(b.due || 0) || null, now());
      return send(res, 200, { id });
    }
    if (p === '/api/todo/list' && m === 'GET') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      const rows = db.prepare('SELECT * FROM todos WHERE user=? ORDER BY done, created DESC LIMIT 100').all(uid);
      return send(res, 200, { items: rows });
    }
    if (p === '/api/todo/update' && m === 'POST') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      const b = JSON.parse(await readRaw(req, 10000).then(String));
      db.prepare('UPDATE todos SET done=? WHERE id=? AND user=?').run(b.done ? 1 : 0, String(b.id || ''), uid);
      return send(res, 200, { ok: true });
    }
    if (p === '/api/todo/delete' && m === 'POST') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      const b = JSON.parse(await readRaw(req, 10000).then(String));
      db.prepare('DELETE FROM todos WHERE id=? AND user=?').run(String(b.id || ''), uid);
      return send(res, 200, { ok: true });
    }

    if (p === '/api/official/menu' && m === 'GET') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      return send(res, 200, { name: OFFICIAL_NAME, menu: OFFICIAL_MENU });
    }

    // 管理员群发公众号消息给所有用户
    if (p === '/api/official/broadcast' && m === 'POST') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      if (!(CFG.admin_usernames || []).includes(me.username)) return send(res, 403, { error: '没有权限' });
      const b = JSON.parse(await readRaw(req, 20000).then(String));
      const text = String(b.text || '').trim().slice(0, 2000);
      if (!text) return send(res, 400, { error: '内容不能为空' });
      const users = db.prepare('SELECT id FROM users WHERE id != ?').all(AI_ID);
      let sent = 0;
      for (const u of users) {
        try {
          const conv = dmConv(u.id, AI_ID);
          const r = q.insMsg.run(conv, AI_ID, 'text', text, null, now());
          const msg = msgView(q.msgById.get(Number(r.lastInsertRowid)));
          broadcastMsg(conv, msg);
          sent++;
        } catch (e) {}
      }
      return send(res, 200, { ok: true, sent });
    }

    if (p === '/api/status/presets' && m === 'GET') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      return send(res, 200, { presets: STATUS_PRESETS });
    }

    if (p === '/api/status/set' && m === 'POST') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      const b = JSON.parse(await readRaw(req, 10000).then(String));
      const status = String(b.status || '').trim().slice(0, 20) || null;
      db.prepare('UPDATE users SET status=? WHERE id=?').run(status, uid);
      return send(res, 200, { status });
    }

    if (p === '/api/profile' && m === 'POST') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      const b = JSON.parse(await readRaw(req, 10000).then(String));
      const nickname = String(b.nickname || '').trim().slice(0, 20) || me.username;
      db.prepare('UPDATE users SET nickname=? WHERE id=?').run(nickname, uid);
      return send(res, 200, { nickname });
    }

    if (p === '/api/music/list' && m === 'GET') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      const rows = db.prepare("SELECT * FROM files WHERE kind='music' ORDER BY created DESC LIMIT 200").all();
      const out = rows.map(f => {
        const u = q.userById.get(f.user);
        const likes = db.prepare('SELECT COUNT(*) AS c FROM music_likes WHERE file_id=?').get(f.id).c;
        const liked = !!db.prepare('SELECT 1 FROM music_likes WHERE file_id=? AND user=?').get(f.id, uid);
        return { id: f.id, name: (f.name || '未命名').replace(/\.[^.]+$/, ''), user: f.user, userName: u ? u.nickname : '未知', size: f.size, created: f.created, likes, liked, url: '/files/' + f.id };
      });
      return send(res, 200, { music: out });
    }

    if (p === '/api/music/like' && m === 'POST') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      const b = JSON.parse(await readRaw(req, 10000).then(String));
      const fid = String(b.fileId || '');
      if (!q.fileById.get(fid)) return send(res, 404, { error: '音乐不存在' });
      const liked = !!db.prepare('SELECT 1 FROM music_likes WHERE file_id=? AND user=?').get(fid, uid);
      if (liked) db.prepare('DELETE FROM music_likes WHERE file_id=? AND user=?').run(fid, uid);
      else db.prepare('INSERT INTO music_likes(file_id,user) VALUES(?,?)').run(fid, uid);
      return send(res, 200, { liked: !liked, likes: db.prepare('SELECT COUNT(*) AS c FROM music_likes WHERE file_id=?').get(fid).c });
    }

    if (p === '/api/videos' && m === 'GET') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      const rows = db.prepare('SELECT * FROM videos ORDER BY created DESC LIMIT 30').all();
      return send(res, 200, { videos: rows.map(v => videoView(v, uid)) });
    }

    if (p === '/api/videos/upload' && m === 'POST') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      const b = JSON.parse(await readRaw(req, 20000).then(String));
      const fileId = String(b.fileId || '');
      const f = q.fileById.get(fileId);
      if (!f || f.user !== uid) return send(res, 400, { error: '视频文件不存在' });
      if (!(f.mime || '').startsWith('video/')) return send(res, 400, { error: '不是视频文件' });
      const caption = String(b.caption || '').trim().slice(0, 200);
      const id = 'v' + crypto.randomBytes(6).toString('hex');
      db.prepare('INSERT INTO videos(id,user,file,caption,created) VALUES(?,?,?,?,?)').run(id, uid, fileId, caption, now());
      return send(res, 200, { video: videoView(db.prepare('SELECT * FROM videos WHERE id=?').get(id), uid) });
    }

    if (p === '/api/videos/like' && m === 'POST') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      const b = JSON.parse(await readRaw(req, 10000).then(String));
      const vid = String(b.videoId || '');
      if (!db.prepare('SELECT id FROM videos WHERE id=?').get(vid)) return send(res, 404, { error: '视频不存在' });
      const liked = !!db.prepare('SELECT 1 FROM video_likes WHERE video_id=? AND user=?').get(vid, uid);
      if (liked) db.prepare('DELETE FROM video_likes WHERE video_id=? AND user=?').run(vid, uid);
      else db.prepare('INSERT INTO video_likes(video_id,user) VALUES(?,?)').run(vid, uid);
      return send(res, 200, { liked: !liked, likes: db.prepare('SELECT COUNT(*) AS c FROM video_likes WHERE video_id=?').get(vid).c });
    }

    if (p === '/api/videos/comment' && m === 'POST') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      const b = JSON.parse(await readRaw(req, 10000).then(String));
      const vid = String(b.videoId || '');
      const text = String(b.text || '').trim().slice(0, 300);
      if (!text) return send(res, 400, { error: '评论不能为空' });
      if (!db.prepare('SELECT id FROM videos WHERE id=?').get(vid)) return send(res, 404, { error: '视频不存在' });
      db.prepare('INSERT INTO video_comments(video_id,user,text,created) VALUES(?,?,?,?)').run(vid, uid, text, now());
      return send(res, 200, { ok: true });
    }

    if (p === '/api/lqt' && m === 'GET') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      let acc = db.prepare('SELECT * FROM lqt WHERE user=?').get(uid);
      if (!acc) { db.prepare('INSERT INTO lqt(user,balance,total_income,updated) VALUES(?,?,?,?)').run(uid, 0, 0, now()); acc = db.prepare('SELECT * FROM lqt WHERE user=?').get(uid); }
      const logs = db.prepare('SELECT * FROM lqt_logs WHERE user=? ORDER BY id DESC LIMIT 50').all(uid);
      // 昨日收益模拟：按余额的 0.005% 计（虚拟演示）
      const yesterday = Math.floor(acc.balance * 0.00005);
      return send(res, 200, { balance: acc.balance, totalIncome: acc.total_income, yesterday, logs });
    }

    if (p === '/api/lqt/change' && m === 'POST') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      const b = JSON.parse(await readRaw(req, 10000).then(String));
      const amount = Math.floor(+b.amount || 0);
      const dir = b.dir === 'out' ? 'out' : 'in';
      if (amount <= 0) return send(res, 400, { error: '金额不正确' });
      if (me.pay_pass && !checkPass(String(b.payPass || ''), me.pay_pass)) return send(res, 400, { error: '支付密码错误' });
      let acc = db.prepare('SELECT * FROM lqt WHERE user=?').get(uid);
      if (!acc) { db.prepare('INSERT INTO lqt(user,balance,total_income,updated) VALUES(?,?,?,?)').run(uid, 0, 0, now()); acc = db.prepare('SELECT * FROM lqt WHERE user=?').get(uid); }
      if (dir === 'in') {
        if (me.balance !== -1 && me.balance < amount) return send(res, 400, { error: '零钱余额不足' });
        if (me.balance !== -1) db.prepare('UPDATE users SET balance = balance - ? WHERE id = ?').run(amount, uid);
        db.prepare('UPDATE lqt SET balance = balance + ?, updated = ? WHERE user = ?').run(amount, now(), uid);
      } else {
        if (acc.balance < amount) return send(res, 400, { error: '零钱通余额不足' });
        db.prepare('UPDATE lqt SET balance = balance - ?, updated = ? WHERE user = ?').run(amount, now(), uid);
        if (me.balance !== -1) db.prepare('UPDATE users SET balance = balance + ? WHERE id = ?').run(amount, uid);
      }
      db.prepare('INSERT INTO lqt_logs(user,type,amount,created,note) VALUES(?,?,?,?,?)').run(uid, dir, amount, now(), dir === 'in' ? '存入' : '取出');
      return send(res, 200, { ok: true, lqt: db.prepare('SELECT balance FROM lqt WHERE user=?').get(uid).balance, wallet: me.balance === -1 ? -1 : q.userById.get(uid).balance });
    }

    if (p === '/api/recharge' && m === 'POST') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      const b = JSON.parse(await readRaw(req, 10000).then(String));
      const phone = String(b.phone || '').trim();
      const amount = Math.floor(+b.amount || 0);
      if (!/^1\d{10}$/.test(phone)) return send(res, 400, { error: '手机号不正确' });
      if (![50, 100, 200, 300, 500].includes(amount)) return send(res, 400, { error: '金额不正确' });
      if (me.pay_pass && !checkPass(String(b.payPass || ''), me.pay_pass)) return send(res, 400, { error: '支付密码错误' });
      if (me.balance !== -1 && me.balance < amount) return send(res, 400, { error: '余额不足' });
      if (me.balance !== -1) db.prepare('UPDATE users SET balance = balance - ? WHERE id = ?').run(amount, uid);
      const rid = 'rc' + crypto.randomBytes(6).toString('hex');
      db.prepare('INSERT INTO transfers(id,from_user,to_user,amount,note,created) VALUES(?,?,?,?,?,?)').run(rid, uid, 0, amount, '充值 ' + phone, now());
      return send(res, 200, { ok: true, phone, amount, balance: me.balance === -1 ? -1 : q.userById.get(uid).balance });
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
      fs.writeFileSync(path.join(kindDir('avatar'), fid), buf);
      q.insFile.run(fid, uid, 'avatar.' + ext, ct, buf.length, 'avatar', now());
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
      // 每个用户的好友列表里都有：轻聊公众号 + 小聊 AI 助手
      const ai = q.userById.get(AI_ID);
      if (ai) {
        const aiPub = userPub(ai);
        aiPub.online = true;
        aiPub.isAI = true;
        aiPub.balance = undefined;
        out.unshift(aiPub);
      }
      const helper = q.userById.get(AI_HELPER_ID);
      if (helper) {
        const hp = userPub(helper);
        hp.online = true;
        hp.isAI = true;
        hp.balance = undefined;
        out.splice(1, 0, hp);
      }
      const last = lastMsgs(out.map(u => dmConv(uid, u.id)));
      out.forEach(u => { u.last = last.get(dmConv(uid, u.id)) || null; });
      return send(res, 200, { friends: out });
    }

    if (p === '/api/user/byusername' && m === 'GET') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      const u = q.userByName.get(String(url.searchParams.get('username') || '').trim());
      if (!u) return send(res, 404, { error: '用户不存在' });
      return send(res, 200, { user: userPub(u) });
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

    // 好友申请：发送 / 列表 / 处理 / 开关
    if (p === '/api/friendreq/send' && m === 'POST') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      const b = JSON.parse(await readRaw(req, 10000).then(String));
      const target = q.userByName.get(String(b.username || '').trim());
      if (!target) return send(res, 404, { error: '用户不存在' });
      if (target.id === uid) return send(res, 400, { error: '不能加自己' });
      if (target.id === AI_ID || target.id === AI_HELPER_ID) return send(res, 400, { error: '系统账号无需申请' });
      if (target.allow_requests === 0) return send(res, 403, { error: '对方已关闭好友申请' });
      const isFriend = db.prepare('SELECT 1 FROM friends WHERE (a=? AND b=?) OR (a=? AND b=?)').get(Math.min(uid, target.id), Math.max(uid, target.id), Math.min(uid, target.id), Math.max(uid, target.id));
      if (isFriend) return send(res, 400, { error: '已经是好友了' });
      const exist = db.prepare("SELECT id FROM friend_requests WHERE from_user=? AND to_user=? AND status='pending'").get(uid, target.id);
      if (exist) return send(res, 400, { error: '已发送过申请，请等待对方处理' });
      const id = 'fr' + crypto.randomBytes(6).toString('hex');
      db.prepare('INSERT INTO friend_requests(id,from_user,to_user,message,created) VALUES(?,?,?,?,?)').run(id, uid, target.id, String(b.message || '').slice(0, 100), now());
      sendTo(target.id, { t: 'friendreq', from: uid, fromName: me.nickname });
      return send(res, 200, { ok: true, id });
    }
    if (p === '/api/friendreq/list' && m === 'GET') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      const rows = db.prepare(`SELECT fr.*, u.nickname AS fromName, u.username AS fromUsername, u.avatar AS fromAvatar FROM friend_requests fr JOIN users u ON u.id=fr.from_user WHERE fr.to_user=? ORDER BY fr.created DESC LIMIT 50`).all(uid);
      return send(res, 200, { requests: rows });
    }
    if (p === '/api/friendreq/handle' && m === 'POST') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      const b = JSON.parse(await readRaw(req, 10000).then(String));
      const reqRow = db.prepare('SELECT * FROM friend_requests WHERE id=? AND to_user=?').get(String(b.id || ''), uid);
      if (!reqRow) return send(res, 404, { error: '申请不存在' });
      const act = b.action === 'accept' ? 'accepted' : (b.action === 'reject' ? 'rejected' : null);
      if (!act) return send(res, 400, { error: '操作无效' });
      if (act === 'accepted') {
        q.insFriend.run(Math.min(reqRow.from_user, uid), Math.max(reqRow.from_user, uid), now());
      }
      db.prepare('UPDATE friend_requests SET status=? WHERE id=?').run(act, reqRow.id);
      sendTo(reqRow.from_user, { t: 'friendreq-result', ok: act === 'accepted', byName: me.nickname });
      return send(res, 200, { ok: true });
    }
    if (p === '/api/friendreq/settings' && m === 'POST') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      const b = JSON.parse(await readRaw(req, 10000).then(String));
      db.prepare('UPDATE users SET allow_requests=? WHERE id=?').run(b.allow ? 1 : 0, uid);
      return send(res, 200, { ok: true, allow: !!b.allow });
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
        if (mid === AI_ID || mid === AI_HELPER_ID) continue; // 系统账号不能入群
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
      if (target.id === AI_ID || target.id === AI_HELPER_ID) return send(res, 400, { error: '系统账号不能加入群聊' });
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
      // kind 由客户端指定：music / voice / image / video / file
      let kind = String(url.searchParams.get('kind') || '').toLowerCase();
      if (!FILE_KINDS.includes(kind) || kind === 'avatar') {
        if (ct.startsWith('image/')) kind = 'image';
        else if (ct.startsWith('video/')) kind = 'video';
        else if (ct.startsWith('audio/')) kind = /语音/.test(name) || /webm|ogg/.test(ct) ? 'voice' : 'music';
        else kind = 'file';
      }
      const id = crypto.randomUUID();
      fs.writeFileSync(path.join(kindDir(kind), id), buf);
      q.insFile.run(id, uid, name, ct, buf.length, kind, now());
      return send(res, 200, { id, name, mime: ct, size: buf.length, kind, url: '/files/' + id });
    }

    if (p.startsWith('/files/') && m === 'GET') {
      const fid = p.slice('/files/'.length);
      if (!me) return send(res, 401, { error: 'unauthorized' });
      const f = q.fileById.get(fid);
      if (!f) return send(res, 404, 'not found', 'text/plain');
      const fp = filePathOf(f);
      if (!fp || !fs.existsSync(fp)) return send(res, 404, 'file missing', 'text/plain');
      const mime = f.mime || 'application/octet-stream';
      const size = fs.statSync(fp).size;
      const disp = mime.startsWith('image/') || mime.startsWith('video/') ? 'inline'
        : (f.name && !f.name.startsWith('avatar') ? `attachment; filename="${encodeURIComponent(f.name)}"` : 'inline');
      const baseHeaders = { 'Content-Type': mime, 'Accept-Ranges': 'bytes', 'Content-Disposition': disp };
      const range = req.headers.range;
      if (range) {
        const m2 = /bytes=(\d*)-(\d*)/.exec(range);
        if (m2) {
          let start = m2[1] ? parseInt(m2[1]) : 0;
          let end = m2[2] ? parseInt(m2[2]) : size - 1;
          if (isNaN(start) || start >= size) {
            res.writeHead(416, { 'Content-Range': 'bytes */' + size });
            res.end(); return;
          }
          end = Math.min(end, size - 1);
          res.writeHead(206, { ...baseHeaders, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1 });
          fs.createReadStream(fp, { start, end }).pipe(res);
          return;
        }
      }
      res.writeHead(200, { ...baseHeaders, 'Content-Length': size });
      fs.createReadStream(fp).pipe(res);
      return;
    }

    if (p === '/api/messages/send' && m === 'POST') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      const b = JSON.parse(await readRaw(req, 20000).then(String));
      const conv = String(b.conv || '').trim();
      if (!/^(u:-?\d+:-?\d+|g[0-9a-f]{10})$/.test(conv)) return send(res, 400, { error: 'bad conv' });
      if (!isMember(conv, uid)) return send(res, 400, { error: '不是会话成员' });
      const type = ['text', 'image', 'file', 'audio', 'vote'].includes(b.type) ? b.type : 'text';
      const text = (type === 'text' || type === 'vote') ? String(b.text || '').trim().slice(0, 2000) : null;
      const file = (type === 'text' || type === 'vote') ? null : String(b.fileId || '');
      if (file) {
        const f = q.fileById.get(file);
        if (!f || f.user !== uid) return send(res, 400, { error: '文件不存在' });
        if (type === 'image' && !(f.mime || '').startsWith('image/')) return send(res, 400, { error: '不是图片' });
        if (type === 'audio' && !/(audio\/|webm|ogg|mpeg)/.test(f.mime || '')) return send(res, 400, { error: '不是音频' });
      }
      if ((type === 'text' || type === 'vote') && !text) return send(res, 400, { error: 'empty' });
      const r = q.insMsg.run(conv, uid, type, text, file || null, now());
      const msg = msgView(q.msgById.get(Number(r.lastInsertRowid)));
      broadcastMsg(conv, msg);

      // 发给 AI 公众号 / 小聊的文本消息，自动生成回复
      const convParts = conv.split(':');
      const isOfficialConv = conv[0] === 'u' && (convParts[1] === String(AI_ID) || convParts[2] === String(AI_ID));
      const isHelperConv = conv[0] === 'u' && (convParts[1] === String(AI_HELPER_ID) || convParts[2] === String(AI_HELPER_ID));
      if ((isOfficialConv || isHelperConv) && type === 'text') {
        setTimeout(async () => {
          try {
            const history = q.hist.all(conv, 8).reverse().map(r => ({ sender: r.sender, text: r.text }));
            let replyText;
            if (isHelperConv) {
              // 小聊：先查账号信息，查不到再走 AI 对话
              const q1 = helperReply(uid, text);
              replyText = q1 != null ? q1 : await aiReply(text, history);
            } else {
              const menuHit = OFFICIAL_MENU.some(m => text && text.includes(m.key));
              replyText = menuHit ? aiFallback(text) : await aiReply(text, history);
            }
            const botId = isHelperConv ? AI_HELPER_ID : AI_ID;
            const ar = q.insMsg.run(conv, botId, 'text', replyText, null, now());
            const am = msgView(q.msgById.get(Number(ar.lastInsertRowid)));
            broadcastMsg(conv, am);
          } catch (e) { console.error('AI 回复失败', e.message); }
        }, 400);
      }
      return send(res, 200, { msg });
    }

    if (p === '/api/messages/recall' && m === 'POST') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      const b = JSON.parse(await readRaw(req, 10000).then(String));
      const mid = Number(b.id);
      const row = q.msgById.get(mid);
      if (!row) return send(res, 404, { error: '消息不存在' });
      if (row.sender !== uid) return send(res, 403, { error: '只能撤回自己的消息' });
      if (row.deleted) return send(res, 400, { error: '消息已撤回' });
      if (now() - row.ts > 120000) return send(res, 400, { error: '超过2分钟，无法撤回' });
      db.prepare('UPDATE messages SET deleted=1 WHERE id=?').run(mid);
      broadcastRecall(row.conv, mid);
      return send(res, 200, { ok: true });
    }

    if (p.startsWith('/api/messages/') && m === 'GET') {
      if (!me) return send(res, 401, { error: 'unauthorized' });
      const conv = decodeURIComponent(p.slice('/api/messages/'.length));
      if (!/^(u:-?\d+:-?\d+|g[0-9a-f]{10})$/.test(conv) || !isMember(conv, uid)) return send(res, 404, { error: 'not found' });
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
    type: row.type, text: row.text || '', ts: row.ts, deleted: !!row.deleted,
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
function videoView(v, uid) {
  const u = q.userById.get(v.user);
  const f = q.fileById.get(v.file);
  const likes = db.prepare('SELECT COUNT(*) AS c FROM video_likes WHERE video_id=?').get(v.id).c;
  const liked = !!db.prepare('SELECT 1 FROM video_likes WHERE video_id=? AND user=?').get(v.id, uid);
  const comments = db.prepare('SELECT c.id, c.text, c.created, u.nickname AS userName FROM video_comments c JOIN users u ON u.id=c.user WHERE c.video_id=? ORDER BY c.id LIMIT 50').all(v.id);
  return {
    id: v.id, user: v.user, userName: u ? u.nickname : '未知', avatar: u ? u.avatar : null,
    url: f ? '/files/' + f.id : null, caption: v.caption || '', created: v.created,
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
function broadcastRecall(conv, id) {
  const uids = new Set();
  if (conv[0] === 'g') for (const r of q.members.all(conv)) uids.add(r.user_id);
  else { const [, a, b] = conv.split(':'); uids.add(+a); uids.add(+b); }
  const data = JSON.stringify({ t: 'recall', conv, id });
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
    // 多人通话房间
    if (m.t === 'room-join') {
      const rid = String(m.room || '').slice(0, 40);
      if (!rooms.has(rid)) rooms.set(rid, new Set());
      const members = rooms.get(rid);
      // 通知新成员：房间里已有谁
      sendTo(uid, { t: 'room-peers', room: rid, peers: [...members] });
      // 通知房间其他人：有新成员加入
      for (const mid of members) if (mid !== uid) sendTo(mid, { t: 'room-joined', room: rid, uid });
      members.add(uid);
      ws.__room = rid;
    }
    if (m.t === 'room-leave' && ws.__room) {
      const members = rooms.get(ws.__room);
      if (members) {
        members.delete(uid);
        for (const mid of members) sendTo(mid, { t: 'room-left', room: ws.__room, uid });
        if (!members.size) rooms.delete(ws.__room);
      }
      ws.__room = null;
    }
    // 房间内广播（SDP/ICE/屏幕共享信令）
    if (m.t === 'room-relay' && ws.__room && m.data !== undefined) {
      const members = rooms.get(ws.__room);
      if (members) for (const mid of members) if (mid !== uid) sendTo(mid, { t: 'room-relay', from: uid, data: m.data });
    }
  });
  ws.on('close', () => {
    // 自动离开通话房间
    if (ws.__room && rooms.has(ws.__room)) {
      const members = rooms.get(ws.__room);
      members.delete(uid);
      for (const mid of members) sendTo(mid, { t: 'room-left', room: ws.__room, uid });
      if (!members.size) rooms.delete(ws.__room);
    }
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
