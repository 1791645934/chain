// 绳命相连 Rope Duo · 双人联机服务器
// 职责很单一：房间配对 + 消息转发（权威物理仍在各自的客户端上跑）
//
// 启动：PORT=8080 node server.js
// 健康检查：GET /health
// 游戏连接：ws://host/ws
const http = require('http');
const { WebSocketServer } = require('ws');
const { RoomHub } = require('./src/rooms');

const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || '0.0.0.0';
const WS_PATH = process.env.WS_PATH || '/ws';
const HEARTBEAT_MS = 30000;     // 心跳间隔：超过两个周期没回应就断开
const MAX_PAYLOAD = 96 * 1024;  // 单条消息上限（约 96KB，够语音分片与状态同步）

const hub = new RoomHub();
let nextId = 1;

const server = http.createServer((req, res) => {
  if (req.url === '/health' || req.url === '/') {
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true, service: 'rope-duo-server', ...hub.stats() }));
    return;
  }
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
});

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
