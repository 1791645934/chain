# 绳命相连 Rope Duo · 联机服务器

双人联机用的 WebSocket 服务器。**只做两件事**：房间配对 + 消息转发，
物理与关卡逻辑仍然跑在各自客户端里（P2 以「远程输入」的形式驱动）。

## 需要上传的文件

```
rope-duo-server/
├── package.json
├── package-lock.json     # npm install 之后自动生成，一起提交
├── server.js
├── src/
│   └── rooms.js
├── .gitignore
├── .env.example
├── Dockerfile
└── README.md             # 就是本文件
```

不要提交 `node_modules/`（已在 `.gitignore` 里）。

## 本地运行

```bash
npm install
npm start                  # 默认 http://localhost:8080/ws
PORT=9000 npm start        # 换端口
```

自检：

```bash
curl http://localhost:8080/health
# {"ok":true,"service":"rope-duo-server","rooms":0,"players":0}
```

## 部署

### Railway / Render / Fly.io

构建命令 `npm install`，启动命令 `npm start`，平台会注入 `PORT`，直接监听即可。
WebSocket 与 HTTP 共用同一端口，不需要额外配置。

### 自己的 VPS（nginx 反代 + HTTPS）

```nginx
location /ws {
    proxy_pass http://127.0.0.1:8080/ws;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_read_timeout 600s;
}
```

页面是 https 时，前端必须用 `wss://`，否则浏览器会拦。

### Docker

```bash
docker build -t rope-duo-server .
docker run -p 8080:8080 rope-duo-server
```

## 协议

所有消息都是一行 JSON，字段 `t` 表示类型。客户端 → 服务器 → 房间里的另一个人。

| t | 方向 | 载荷 | 说明 |
|---|---|---|---|
| `hello` | C→S | `{ roomCode?: '1234', create?: true, name, skin }` | 建房/进房；`create` 为真时服务器分配房间码 |
| `welcome` | S→C | `{ slot, roomCode, peers }` | `slot` 0 = 1P，1 = 2P |
| `error` | S→C | `{ error: 'room_full' \| 'bad_code' }` | 进房失败 |
| `peer_join` / `peer_leave` | S→C | `{ slot, name?, skin? }` | 对方进/出房间 |
| `input` | 转发 | `{ left, right, jumpHeld, jumpPressed, crawlHeld, crawlPressed }` | 每帧输入，高频 |
| `state` | 转发 | `{ x, y, vx, vy, h, falling, clinging }` | 位置校正（可选） |
| `level` | 转发 | `{ index, seed }` | 同步关卡 |
| `cake` | 转发 | `{ index, got }` | 蛋糕被吃掉 |
| `checkpoint` | 转发 | `{ x, y }` | 复活点推进 |
| `chat` | 转发 | `{ text }` | 文字聊天 |
| `emoji` | 转发 | `{ id }` | 表情 |
| `voice` | 转发 | `{ chunk }` | 语音分片（base64，< 96KB） |
| `ping` / `pong` | 双向 | `{}` | 心跳 |

转发时服务器会自动补 `from`（0 / 1），方便客户端区分是谁发的。

## 客户端接入（`src/net.js` 里替换三个函数）

```js
let ws = null;

Net.connect = function (roomCode, create) {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  ws = new WebSocket(`${proto}//${location.host}/ws`);
  ws.onopen = () => {
    this.connected = true;
    ws.send(JSON.stringify({ t: 'hello', roomCode, create, name: '小狐', skin: 0 }));
  };
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.t === 'welcome') { this.role = m.slot; this.roomCode = m.roomCode; return; }
    if (m.t === 'input') { this.setRemoteInput(m.from, m); return; }
    const fn = listeners.get(m.t);        // listeners 就是原来 Net.on 存的那张表
    if (fn) fn(m);
  };
  ws.onclose = () => { this.connected = false; this.clearRemote(); };
};

Net.send = function (type, payload) {
  if (!this.connected || !ws) return false;
  ws.send(JSON.stringify({ t: type, ...payload }));
  return true;
};
```

接好之后，把 `main.js` 里「本地双人」那段 `Net.setRemoteInput(1, {...})` 删掉，
P2 就会自动吃服务器转发过来的输入；聊天、表情、语音的现有 UI 也能直接生效。
