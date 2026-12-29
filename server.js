// 绳命相连 Rope Duo · 双人联机服务器
// 职责很单一：房间配对 + 消息转发（权威物理仍在各自的客户端上跑）
//
// 启动：PORT=8080 node server.js
// 健康检查：GET /health
// 动态语音 Token：GET /agora-token?channel=game&uid=1000（读 AGORA_APP_ID / AGORA_APP_CERT）
// 游戏连接：ws://host/ws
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

const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || '0.0.0.0';
const WS_PATH = process.env.WS_PATH || '/ws';
const HEARTBEAT_MS = 30000;     // 心跳间隔：超过两个周期没回应就断开
const MAX_PAYLOAD = 96 * 1024;  // 单条消息上限（约 96KB，够语音分片与状态同步）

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

  if (pathname === '/health' || pathname === '/') {
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true, service: 'rope-duo-server', ...hub.stats(), agoraToken: agoraTokenStatus() }));
    return;
  }
  // 只有其他路径才返回默认文字
  res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
  res.end('rope-duo websocket server');
});

const wss = new WebSocketServer({ server, path: WS_PATH, maxPayload: MAX_PAYLOAD });

wss.on('connection', (ws, req) => {
  const client = {
    id: nextId++,
    ws,
    room: null,
    slot: -1,
    cid: '',
    name: '',
    skin: 0,
    alive: true,
    ip: (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || ''
  };
  ws.__ropeClient = client;   // 心跳巡检用

  ws.on('pong', () => { client.alive = true; });

  ws.on('message', (raw) => {
    client.alive = true;
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch (_) {
      return;                       // 非 JSON 直接忽略，不信任客户端
    }
    if (!msg || typeof msg.t !== 'string') return;

    // 建房 / 进房：{ t: 'hello', roomCode: '1234', create?: true, cid, name, skin }
    // cid = 客户端本地持久 id：同一台设备重连时按它回到原座位，直接恢复对局
    if (msg.t === 'hello') {
      if (client.room) return;      // 已经在房间里，忽略重复 hello
      client.name = String(msg.name || '').slice(0, 16);
      client.skin = Number(msg.skin) || 0;
      client.cid = String(msg.cid || '').slice(0, 48);
      let r;
      try {
        r = hub.join(client, { ...msg, cid: client.cid });
      } catch (e) {
        console.error('[rope-duo] join 异常', e);
        r = { ok: false, error: 'server_error' };
      }
      if (!r.ok) {
        ws.send(JSON.stringify({ t: 'error', error: r.error }));
        return;
      }
      ws.send(JSON.stringify({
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
      }));
      return;
    }

    // 轻量心跳（客户端也可以发）
    if (msg.t === 'ping') {
      ws.send(JSON.stringify({ t: 'pong', at: Date.now() }));
      return;
    }
    if (msg.t === 'bye') {
      hub.leave(client);
      ws.close();
      return;
    }

    if (!client.room) return;       // 没进房间之前只允许 hello / ping

    // 开局：向房间内两个人广播，只广播、不改房间状态
    if (msg.t === 'start') {
      try {
        const r = hub.start(client);
        if (!r.ok) ws.send(JSON.stringify({ t: 'error', error: r.error }));
      } catch (e) {
        console.error('[rope-duo] start 处理异常', e);
        try { ws.send(JSON.stringify({ t: 'error', error: 'server_error' })); } catch (_) { /* 忽略 */ }
      }
      return;
    }

    try {
      hub.relay(client, msg);
    } catch (e) {
      // 单条消息转发失败绝不能连累房间状态
      console.error('[rope-duo] relay 异常', e);
    }
  });

  ws.on('close', () => hub.leave(client));
  ws.on('error', () => hub.leave(client));
});

// 心跳巡检：清理半开连接（手机切后台、地铁断网最常见）
const beat = setInterval(() => {
  for (const ws of wss.clients) {
    const client = ws.__ropeClient;
    if (!client) continue;
    if (client.alive === false) {
      ws.terminate();
      continue;
    }
    client.alive = false;
    try { ws.ping(); } catch (_) { /* 忽略 */ }
  }
}, HEARTBEAT_MS);
beat.unref();

server.listen(PORT, HOST, () => {
  console.log(`[rope-duo] ws://${HOST}:${PORT}${WS_PATH}  (health: http://${HOST}:${PORT}/health)`);
  console.log(`[rope-duo] build 20261229-2 | GET /agora-token 已注册 | agora-token=${RtcTokenBuilder ? 'OK' : 'LOAD_FAILED(' + agoraTokenLoadError + ')'}`
    + ` | AGORA_APP_ID=${process.env.AGORA_APP_ID ? '已配置' : '缺失'} | AGORA_APP_CERT=${process.env.AGORA_APP_CERT ? '已配置' : '缺失'}`);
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

// Railway 前面的反向代理对空闲连接更敏感：HTTP 层保活放宽，
// WebSocket 靠上面的 30s ping 维持；两者一起保证长连接不被中间层掐掉。
server.keepAliveTimeout = 120000;
server.headersTimeout = 125000;
server.requestTimeout = 0;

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
