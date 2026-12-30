// 绳命相连 Rope Duo · 双人联机服务器
// 职责很单一：房间配对 + 消息转发（权威物理仍在各自的客户端上跑）
//
// 启动：PORT=8080 node server.js
// 健康检查：GET /health
// 游戏页面：GET /（静态目录，默认同目录 public/，见下方 STATIC_DIR）
// 动态语音 Token：GET /agora-token?channel=game&uid=1000（读 AGORA_APP_ID / AGORA_APP_CERT）
// 游戏连接：ws://host/ws
//
// 转发规则（与 rope-duo/src/net.js 对齐）：
//  · 高频状态包（state / input）：只按房间转发给其他人、不回显、白名单裁剪成最小字段、
//    服务端限速、收到立刻原样发出（不攒包、不加延迟）；Nagle 已关闭、压缩已禁用。
//  · 低频消息（chat / emoji / start / level / 事件）：发送者本机已立即显示，
//    服务端按房间转发给其他玩家，绝不回显。
//  · 同一玩家（cid）重连：旧连接立刻让出席位并被关闭，服务端保持单实例运行。
const fs = require('fs');
const path = require('path');
const http = require('http');
const { WebSocketServer } = require('ws');
const { RoomHub } = require('./src/rooms');

// 声网 Token 生成器：密钥只放服务端环境变量，客户端每次进频道前现取。
// 启动即校验依赖，加载失败必须在日志里大声报错（不能静默忽略）；
// 失败时只影响 /agora-token（返回 500 JSON），/ws 联机撮合照常工作。
let RtcTokenBuilder = null;
let RtcRole = null;
let agoraTokenLoadError = '';
try {
  const agoraToken = require('agora-token');
  RtcTokenBuilder = agoraToken && agoraToken.RtcTokenBuilder;
  RtcRole = agoraToken && agoraToken.RtcRole;
  if (!RtcTokenBuilder || typeof RtcTokenBuilder.buildTokenWithUid !== 'function') {
    throw new Error('agora-token 导出缺少 RtcTokenBuilder.buildTokenWithUid');
  }
  if (!RtcRole || typeof RtcRole.PUBLISHER !== 'number') {
    throw new Error('agora-token 导出缺少 RtcRole.PUBLISHER');
  }
} catch (e) {
  RtcTokenBuilder = null;
  RtcRole = null;
  agoraTokenLoadError = String((e && e.message) || e);
  console.error('[rope-duo] ERROR: agora-token 依赖加载失败，GET /agora-token 将返回 500 JSON。'
    + '请确认已执行 npm install 且 package.json 含 agora-token。原因：' + agoraTokenLoadError);
}

function agoraTokenStatus() {
  return {
    dep: RtcTokenBuilder ? 'ok' : ('load_failed: ' + (agoraTokenLoadError || 'unknown')),
    appId: process.env.AGORA_APP_ID ? 'set' : 'missing',
    appCert: process.env.AGORA_APP_CERT ? 'set' : 'missing'
  };
}

const BUILD = '20261230-3';
const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || '0.0.0.0';
const WS_PATH = process.env.WS_PATH || '/ws';

// 静态游戏页面（index.html / src / vendor）与联机服务共用同一个服务、同一个域名：
// 查找顺序：环境变量 STATIC_DIR → 同目录 public（部署仓库里的副本）→ 上一层 rope-duo（本地工作区）
const STATIC_DIR = (() => {
  const candidates = [
    process.env.STATIC_DIR,
    path.join(__dirname, 'public'),
    path.join(__dirname, '..', 'rope-duo')
  ];
  for (const dir of candidates) {
    if (!dir) continue;
    try {
      if (fs.statSync(path.join(dir, 'index.html')).isFile()) return path.resolve(dir);
    } catch (_) { /* 试下一个 */ }
  }
  return '';
})();
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.wasm': 'application/wasm'
};
// 返回静态文件的绝对路径；解析后必须仍在 STATIC_DIR 内（防 ../ 目录穿越）
function resolveStaticFile(pathname) {
  if (!STATIC_DIR) return '';
  let rel;
  try {
    rel = decodeURIComponent(pathname);
  } catch (_) {
    return '';
  }
  if (rel === '/' || rel === '') rel = '/index.html';
  if (rel.indexOf('\0') >= 0) return '';
  rel = rel.replace(/\\/g, '/');
  const file = path.resolve(STATIC_DIR, '.' + rel);
  const root = STATIC_DIR.endsWith(path.sep) ? STATIC_DIR : STATIC_DIR + path.sep;
  if (file !== STATIC_DIR && !file.startsWith(root)) return '';
  return file;
}
// 命中并已响应返回 true；未命中返回 false 交给后续 404
function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  const file = resolveStaticFile(pathname);
  if (!file) return false;
  let st;
  try {
    st = fs.statSync(file);
  } catch (_) {
    return false;
  }
  if (!st.isFile()) return false;
  const ext = path.extname(file).toLowerCase();
  res.writeHead(200, {
    'content-type': MIME_TYPES[ext] || 'application/octet-stream',
    'content-length': st.size,
    'cache-control': 'no-cache',
    'x-content-type-options': 'nosniff'
  });
  if (req.method === 'HEAD') {
    res.end();
    return true;
  }
  const stream = fs.createReadStream(file);
  stream.on('error', () => { try { res.destroy(); } catch (_) { /* 忽略 */ } });
  stream.pipe(res);
  return true;
}
// 心跳间隔：每轮发一次 WS 协议级 ping，上一轮之后完全没回应（没 pong 也没任何消息）
// 才判定为真正断开的半开连接并回收（手机切后台、地铁断网最常见）。可用 HEARTBEAT_MS 覆盖（测试用）。
const HEARTBEAT_MS = Math.max(200, Number(process.env.HEARTBEAT_MS) || 30000);
const MAX_PAYLOAD = 96 * 1024;  // 单条消息上限（约 96KB，够语音分片与状态同步）
// HTTP 长连接超时：Railway 前面有反向代理，Node 默认 5s 的 keep-alive 太短，
// 代理复用连接时容易被 Node 先掐断；放宽到 120s / 125s（headersTimeout 必须 > keepAliveTimeout）。
const KEEP_ALIVE_MS = 120000;
const HEADERS_TIMEOUT_MS = 125000;

const hub = new RoomHub();
let nextId = 1;

const server = http.createServer((req, res) => {
  // 用标准 URL 解析出纯 pathname：/agora-token?channel=game&uid=1 → /agora-token
  let pathname = '';
  try {
    pathname = new URL(req.url, 'http://localhost').pathname;
  } catch (_) {
    pathname = String(req.url || '').split('?')[0];   // 极端畸形 URL 的兜底
  }

  // 动态语音 Token：最先判断；成功或失败都只返回 JSON，绝不落到默认文字
  if (pathname === '/agora-token') {
    try {
      handleAgoraToken(req, res);
    } catch (e) {
      console.error('[rope-duo] /agora-token 处理异常', e);
      if (!res.headersSent) {
        agoraJson(res, 500, { ok: false, error: 'token_build_failed', message: String((e && e.message) || e) });
      } else {
        try { res.end(); } catch (_) { /* 忽略 */ }
      }
    }
    return;
  }

  if (pathname === '/health') {
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify({
      ok: true,
      service: 'rope-duo-server',
      build: BUILD,
      ...hub.stats(),
      net: {
        keepAliveMs: server.keepAliveTimeout,
        headersMs: server.headersTimeout,
        perMessageDeflate: false,
        noDelay: true,
        heartbeatMs: HEARTBEAT_MS
      },
      agoraToken: agoraTokenStatus(),
      web: {
        mounted: !!STATIC_DIR,
        dir: STATIC_DIR ? path.basename(STATIC_DIR) : '',
        index: STATIC_DIR ? 'ok' : 'missing'
      }
    }));
    return;
  }
  // 静态游戏页面：/ → index.html；/src/*、/vendor/* 原样返回
  if (serveStatic(req, res, pathname)) return;
  // 没挂上静态目录时，根路径保持旧行为（返回健康检查 JSON）
  if (pathname === '/' && !STATIC_DIR) {
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true, service: 'rope-duo-server', build: BUILD, ...hub.stats(), agoraToken: agoraTokenStatus() }));
    return;
  }
  // 只有其他路径才返回默认文字
  res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
  res.end('rope-duo websocket server');
});

// HTTP 长连接相关超时（必须在 listen 之前设置生效）
server.keepAliveTimeout = KEEP_ALIVE_MS;
server.headersTimeout = HEADERS_TIMEOUT_MS;
server.requestTimeout = 0;     // 不限制慢请求
server.timeout = 0;            // 不让 Node 默认 socket 空闲超时误伤长连接

// 单实例运行：端口被占用时给出明确报错并退出，不做 cluster / 多进程
server.on('error', (e) => {
  if (e && e.code === 'EADDRINUSE') {
    console.error(`[rope-duo] 端口 ${PORT} 已被占用：服务端必须单实例运行，请先停掉占用端口的旧进程`);
    process.exit(1);
  }
  console.error('[rope-duo] server error', e);
});

// perMessageDeflate: false —— 状态包只有几十字节，禁用压缩省掉 CPU 与压缩缓冲带来的延迟
const wss = new WebSocketServer({
  server,
  path: WS_PATH,
  maxPayload: MAX_PAYLOAD,
  perMessageDeflate: false
});

wss.on('connection', (ws, req) => {
  // 每个新连接禁用 Nagle：小包立刻发出去，不被 Nagle + 延迟 ACK 攒成 200ms~1s 的突发
  try { if (req && req.socket && req.socket.setNoDelay) req.socket.setNoDelay(true); } catch (_) { /* 忽略 */ }
  try { if (ws._socket && ws._socket.setNoDelay) ws._socket.setNoDelay(true); } catch (_) { /* 忽略 */ }

  const client = {
    id: nextId++,
    ws,
    room: null,
    slot: -1,
    cid: '',
    name: '',
    skin: 0,
    alive: true,
    fastTokens: null,             // 高频通道令牌桶（见 rooms.js relay）
    fastAt: 0,
    ip: (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || ''
  };
  ws.__ropeClient = client;   // 心跳巡检用

  ws.on('pong', () => { client.alive = true; });

  ws.on('message', (raw) => {
    client.alive = true;
    // 整条消息的处理都包在 try-catch 里：单条坏消息只丢弃这一条，绝不能拖垮服务
    try {
      handleMessage(client, raw);
    } catch (e) {
      console.error('[rope-duo] 消息处理异常（已忽略该条消息）', e && (e.stack || e.message || e));
    }
  });

  ws.on('close', () => {
    // 掉线（非主动 bye）：保留房间 GRACE_MS 等重连
    const info = hub.leave(client);
    if (info && info.left) {
      console.log(`[room] leave(disconnect) id=${client.id} cid=${client.cid || '-'} roomId=${info.code} slot=${info.slot} destroyed=${!!info.destroyed} remaining=${info.remaining || 0}`);
    }
  });
  ws.on('error', () => {
    // 单连接出错（ECONNRESET / EPIPE…）：清理座位并回收 socket，绝不让错误冒泡崩进程
    try {
      const info = hub.leave(client);
      if (info && info.left) {
        console.log(`[room] leave(error) id=${client.id} cid=${client.cid || '-'} roomId=${info.code} slot=${info.slot} destroyed=${!!info.destroyed} remaining=${info.remaining || 0}`);
      }
    } catch (_) { /* 忽略 */ }
    try { ws.terminate(); } catch (_) { /* 忽略 */ }
  });
});

function sendJson(ws, obj) {
  try {
    if (ws.readyState === 1) ws.send(JSON.stringify(obj));
  } catch (_) { /* 忽略 */ }
}

function handleMessage(client, raw) {
  const ws = client.ws;
  let msg;
  try {
    msg = JSON.parse(raw.toString());
  } catch (_) {
    return;                       // 非 JSON 直接忽略，不信任客户端
  }
  if (!msg || typeof msg !== 'object' || Array.isArray(msg) || typeof msg.t !== 'string') return;

  // 建房 / 进房：{ t: 'hello', roomCode: '1234', create?: true, cid, name, skin }
  // cid = 客户端本地持久 id：同一台设备重连时按它回到原座位，直接恢复对局
  // 同一连接允许再次 hello 换房/重新建房：hub.join 会先退出旧房（空房立即销毁，不留旧房主状态），再加入目标房间
  if (msg.t === 'hello') {
    client.name = String(msg.name || '').slice(0, 16);
    client.skin = Number(msg.skin) || 0;
    client.cid = String(msg.cid || '').slice(0, 48);
    const reqRoom = String(msg.roomCode == null ? '' : msg.roomCode).trim();
    let r;
    try {
      r = hub.join(client, { roomCode: reqRoom, create: !!msg.create, cid: client.cid });
    } catch (e) {
      console.error('[rope-duo] join 异常', e);
      r = { ok: false, error: 'server_error' };
    }
    if (!r.ok) {
      console.log(`[room] ${msg.create ? 'create' : 'join'} FAIL id=${client.id} cid=${client.cid || '-'} roomId=${msg.create ? '(auto)' : reqRoom} error=${r.error}`);
      sendJson(ws, { t: 'error', error: r.error });
      return;
    }
    console.log(`[room] ${r.leftFrom ? 'switch' : (msg.create ? 'create' : 'join')} id=${client.id} cid=${client.cid || '-'}`
      + ` roomId=${r.code} slot=${r.slot} host=${r.host} resumed=${r.resumed} peers=${client.room.peers.filter(Boolean).length}`
      + (r.leftFrom ? ` leftRoomId=${r.leftFrom} destroyedOld=${r.leftDestroyed}` : ''));
    sendJson(ws, {
      t: 'welcome',
      slot: r.slot,
      roomCode: r.code,
      peers: client.room.peers.filter(Boolean).length,
      host: r.host,
      hostSlot: r.hostSlot,
      resumed: r.resumed,
      level: r.level,
      started: r.started,
      others: r.others,
      profiles: r.profiles
    });
    return;
  }

  // 轻量应用层心跳：原样带回客户端时间戳 ts，客户端据此计算 RTT（弱网自动降频用）
  if (msg.t === 'ping') {
    const ts = Number.isFinite(Number(msg.ts)) ? Number(msg.ts) : undefined;
    sendJson(ws, { t: 'pong', ts, at: Date.now() });
    return;
  }
  if (msg.t === 'bye') {
    // 主动退房：空房立刻销毁（不等 GRACE_MS）
    const info = hub.leave(client, { destroyIfEmpty: true });
    if (info && info.left) {
      console.log(`[room] leave(bye) id=${client.id} cid=${client.cid || '-'} roomId=${info.code} slot=${info.slot} destroyed=${!!info.destroyed} remaining=${info.remaining || 0}`);
    }
    try { ws.close(); } catch (_) { /* 忽略 */ }
    return;
  }

  if (!client.room) return;       // 没进房间之前只允许 hello / ping / bye

  // 开局：发送者本机已经立即进入，服务端只转发给房间里的其他人
  if (msg.t === 'start') {
    try {
      const r = hub.start(client);
      if (!r.ok) sendJson(ws, { t: 'error', error: r.error });
    } catch (e) {
      console.error('[rope-duo] start 处理异常', e);
      sendJson(ws, { t: 'error', error: 'server_error' });
    }
    return;
  }

  // 其余消息按高频 / 低频规则转发给同房间其他玩家（不回显）
  hub.relay(client, msg);
}

// 心跳巡检：清理半开连接（手机切后台、地铁断网最常见）。
// 一轮没任何回应就判死：ws.terminate() 会触发 close → hub.leave 释放座位。
const beat = setInterval(() => {
  for (const ws of wss.clients) {
    const client = ws.__ropeClient;
    if (!client) continue;
    if (client.alive === false) {
      try { ws.terminate(); } catch (_) { /* 忽略 */ }
      continue;
    }
    client.alive = false;
    try { ws.ping(); } catch (_) {
      try { ws.terminate(); } catch (_2) { /* 忽略 */ }
    }
  }
}, HEARTBEAT_MS);
beat.unref();

server.listen(PORT, HOST, () => {
  console.log(`[rope-duo] ws://${HOST}:${PORT}${WS_PATH}  (health: http://${HOST}:${PORT}/health)`);
  console.log(`[rope-duo] build ${BUILD} | GET /agora-token 已注册 | agora-token=${RtcTokenBuilder ? 'OK' : 'LOAD_FAILED(' + agoraTokenLoadError + ')'}`
    + ` | AGORA_APP_ID=${process.env.AGORA_APP_ID ? '已配置' : '缺失'} | AGORA_APP_CERT=${process.env.AGORA_APP_CERT ? '已配置' : '缺失'}`);
  console.log(`[rope-duo] net: keepAliveTimeout=${server.keepAliveTimeout} headersTimeout=${server.headersTimeout}`
    + ` perMessageDeflate=off noDelay=on heartbeat=${HEARTBEAT_MS}ms single-instance`);
  console.log(`[rope-duo] web: ${STATIC_DIR ? '静态页面已挂载 -> ' + STATIC_DIR : '未找到静态目录（/ 仅返回健康检查 JSON）'}`);
});

// —— 动态语音 Token：GET /agora-token?channel=game&uid=1000 ——
// 游戏页面可能跑在 localhost、局域网 IP 或桌面壳里，Origin 不固定，所以 CORS 全开。
const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '86400'
};

function agoraJson(res, code, body) {
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...CORS_HEADERS
  });
  res.end(JSON.stringify(body));
}

function handleAgoraToken(req, res) {
  if (req.method === 'OPTIONS') {           // CORS 预检
    res.writeHead(204, CORS_HEADERS);
    res.end();
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    agoraJson(res, 405, { ok: false, error: 'method_not_allowed' });
    return;
  }
  const appId = String(process.env.AGORA_APP_ID || '').trim();
  const appCert = String(process.env.AGORA_APP_CERT || '').trim();
  if (!appId || !appCert) {
    console.error('[rope-duo] /agora-token: 缺少环境变量 AGORA_APP_ID / AGORA_APP_CERT');
    agoraJson(res, 500, { ok: false, error: 'agora_not_configured', message: '缺少环境变量 AGORA_APP_ID / AGORA_APP_CERT' });
    return;
  }
  if (!RtcTokenBuilder || !RtcRole) {
    console.error('[rope-duo] /agora-token: agora-token 依赖不可用：' + (agoraTokenLoadError || 'unknown'));
    agoraJson(res, 500, { ok: false, error: 'agora_dep_missing', message: '服务端 agora-token 依赖加载失败：' + (agoraTokenLoadError || '未知原因') });
    return;
  }
  let url;
  try {
    url = new URL(req.url, 'http://localhost');
  } catch (_) {
    agoraJson(res, 400, { ok: false, error: 'bad_request' });
    return;
  }
  // channel 默认 game；声网频道名上限 64 字节
  const channel = String(url.searchParams.get('channel') || 'game').trim().slice(0, 64) || 'game';
  // uid：不传默认 0（声网约定 0 = 通配任意 uid）；传了必须是 32 位无符号整数
  const rawUid = String(url.searchParams.get('uid') == null ? '' : url.searchParams.get('uid')).trim();
  let uid = 0;
  if (rawUid !== '') {
    if (!/^\d{1,10}$/.test(rawUid) || Number(rawUid) > 4294967295) {
      agoraJson(res, 400, { ok: false, error: 'invalid_uid', message: 'uid 需为 0~4294967295 的整数' });
      return;
    }
    uid = Number(rawUid);
  }
  // Token 有效期（秒）：默认 24 小时（声网上限），可用 AGORA_TOKEN_TTL 覆盖
  const ttl = Math.min(86400, Math.max(60, Math.floor(Number(process.env.AGORA_TOKEN_TTL) || 86400)));
  try {
    const token = RtcTokenBuilder.buildTokenWithUid(appId, appCert, channel, uid, RtcRole.PUBLISHER, ttl, ttl);
    if (!token) throw new Error('empty_token');
    agoraJson(res, 200, { appId, token, channel, uid, expiresIn: ttl });
  } catch (e) {
    console.error('[rope-duo] 生成 agora token 失败', e && (e.message || e));
    agoraJson(res, 500, { ok: false, error: 'token_build_failed' });
  }
}

function shutdown(signal) {
  console.log(`[rope-duo] ${signal} 收到，正在关闭…`);
  clearInterval(beat);
  for (const ws of wss.clients) {
    try { ws.send(JSON.stringify({ t: 'server_down' })); ws.close(); } catch (_) { /* 忽略 */ }
  }
  wss.close(() => server.close(() => process.exit(0)));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
// 兜底：别让漏网的异常把单实例服务整个带走（记录日志后继续服务）
process.on('uncaughtException', (e) => {
  console.error('[rope-duo] uncaughtException（服务继续运行）', e && (e.stack || e));
});
process.on('unhandledRejection', (e) => {
  console.error('[rope-duo] unhandledRejection（服务继续运行）', e && (e.stack || e));
});
