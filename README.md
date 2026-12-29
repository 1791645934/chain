# 绳命相连 Rope Duo · 联机服务器

双人联机用的 WebSocket 服务器。**只做两件事**：房间配对 + 消息转发，
物理与关卡逻辑仍然跑在各自客户端里（每个人只模拟自己操控的角色，对方位置由状态快照插值回放）。

服务端保证单实例运行（端口被占用直接报错退出），运行参数：

| 环境变量 | 默认 | 说明 |
|---|---|---|
| `PORT` | `8080` | 监听端口（Railway/Render 会自动注入） |
| `HEARTBEAT_MS` | `30000` | WS 协议级心跳间隔：一轮没回应就 `terminate()` 回收半开连接 |
| `AGORA_APP_ID` / `AGORA_APP_CERT` | — | 声网动态 Token 凭证（`GET /agora-token`） |
| `AGORA_TOKEN_TTL` | `86400` | Token 有效期（秒） |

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
# {"ok":true,"service":"rope-duo-server","build":"20261229-3","rooms":0,"players":0,
#  "relayed":0,"fastDropped":0,"replaced":0,
#  "net":{"keepAliveMs":120000,"headersMs":125000,"perMessageDeflate":false,"noDelay":true,"heartbeatMs":30000},
#  "agoraToken":{...}}
```

启动日志里应同时出现：

```
[rope-duo] build 20261229-3 | GET /agora-token 已注册 | ...
[rope-duo] net: keepAliveTimeout=120000 headersTimeout=125000 perMessageDeflate=off noDelay=on heartbeat=30000ms single-instance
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

## 连接层要点（server.js）

- `server.keepAliveTimeout = 120000`、`headersTimeout = 125000`（必须大于 keepAlive），`requestTimeout = 0`、`timeout = 0`：避免 Railway 代理复用长连接时被 Node 先掐断。
- `new WebSocketServer({ server, path: '/ws', maxPayload: 96KB, perMessageDeflate: false })`：禁用压缩，状态包只有几十字节，省掉压缩缓冲带来的延迟。
- 每个新连接对底层 socket 执行 `setNoDelay(true)`：关闭 Nagle，小包立刻发出，不会被攒成 1 秒的突发。
- 心跳：服务端每 `HEARTBEAT_MS` 发一次 WS ping；上一轮之后既没 pong 也没任何消息的连接直接 `terminate()`，触发 `leave()` 释放座位。
- 每条消息的处理都包在 try-catch 里：非法 JSON / 缺字段 / 超大对象只丢这一条，不会拖垮服务。
- 同一玩家（`hello.cid`，客户端持久 id）重新连接时：旧连接先收到 `{t:'replaced'}` 再被 `close(4001)`，座位立刻让出；旧连接在别的房间也会被摘除并通知对方。客户端收到 `replaced` 后停止自动重连，避免两个页面互抢。

## 转发规则

**高频通道**（`state` / `input`）：只转发给同房间「其他人」，绝不回显给发送者；收到立刻发出（不攒包、不加延迟）；
服务端做白名单裁剪（只保留必要字段，多塞的关卡数据/绳子点/大对象一律丢弃）、数值规整、令牌桶限速（60 条/秒，突发 30）。

**低频消息**（`chat` / `emoji` / `mutter` / `level` / `profile` / `start` / 事件）：发送者本机已经立即显示，
服务端只按房间转发给其他玩家；`chat`/`emoji`/`mutter` 携带客户端生成的 `mid`，接收端据此去重；`start` 只发给其他人。

## 协议

所有消息都是一行 JSON，字段 `t` 表示类型。转发时服务器会自动补 `from`（发送者座位 0 / 1）。

| t | 方向 | 载荷 | 说明 |
|---|---|---|---|
| `hello` | C→S | `{ roomCode?: '1234', create?: true, cid, name, skin }` | 建房/进房；`cid` 用于重连回原座位；`create` 为真时服务器分配房间码 |
| `welcome` | S→C | `{ slot, roomCode, peers, host, hostSlot, resumed, level, started, others, profiles }` | `slot` 0 = 1P，1 = 2P；`resumed` = 回到原座位 |
| `error` | S→C | `{ error: 'room_full' \| 'bad_code' \| 'need_peer' \| 'not_in_room' \| 'server_error' }` | 失败原因 |
| `peer_join` / `peer_resume` / `peer_leave` | S→C | `{ slot, name?, skin?, hostSlot, profiles? }` | 对方进房 / 重连回原座位 / 离开；`peer_leave` 时若房主走了会带新的 `hostSlot` |
| `replaced` | S→C | `{}` | 同一 cid 在别处重连，本连接即将被关闭（4001） |
| `ping` / `pong` | 双向 | `{ ts? }` → `{ ts, at }` | 应用层心跳，客户端据此测 RTT；WS 协议级 ping/pong 由服务端主动发起 |
| `input` | 高频转发 | `{ seq, k }` | `k` 位掩码：1 左 2 右 4 跳按住 8 跳按下 16 爬按住 32 爬按下（兼容旧版布尔字段，服务端会折算） |
| `state` | 高频转发 | `{ seq, ts, x, y, vx, vy, h, f, fc, iv }` | `ts` 发送端毫秒时间戳；`f` 位掩码：1 下落 2 爬行 4 着地 8 攀爬 16 贴墙朝左；`fc` 朝向 ±1；`iv` 无敌剩余秒数（兼容旧版 falling/crawling/ground/climb/facing/climbDir/inv） |
| `start` | 转发（仅其他人） | `{}` | 房主点「开始联机」；发送者本机已立即进入选关 |
| `level` | 转发 | `{ index }` | 同步关卡（`-1` = 回到选关）；服务端记下房间当前关卡，重连的人直接回到这一关 |
| `profile` | 转发 | `{ name, skin }` | 角色形象；服务端记录，重连/后进的人看到同一只角色 |
| `cake` | 转发 | `{ index, got }` | 蛋糕被吃掉 |
| `checkpoint` | 转发 | `{ x, y }` | 复活点推进 |
| `respawn` | 转发 | `{ reason }` | 有人失败重生，两边一起复位 |
| `crate` / `monster` | 转发 | `{ ... }` | 木箱 / 怪兽状态同步 |
| `chat` | 低频转发 | `{ mid, text }` | 文字聊天（≤80 字） |
| `emoji` | 低频转发 | `{ mid, id }` | 表情（0~63） |
| `mutter` | 低频转发 | `{ mid, cat, text }` | 角色嘀咕气泡（≤40 字） |
| `voice` | 转发 | `{ ... }` | 语音控制/分片（预留） |

## 客户端（`rope-duo/src/net.js`）

协议、重连、插值都已经实现在前端 `src/net.js` / `src/main.js` 里，无需再手写接入：

- 高频：`input` 变化立即发、按住按 `inputHz()`（好网 12Hz / 弱网 5Hz）补发；`state` 移动中按 `stateHz()`（好网 30Hz / 一般 20Hz / 弱网 12Hz）持续发，站定 4Hz。
- 远端回放：按发送端时间轴做插值，自适应缓冲 65~130ms，最多外推 100ms，落后用 ±20%~35% 速率追赶；序号回退的过期包直接丢弃。
- 重连：无限自动重试（0.5s → 12s 封顶，带抖动），切后台回前台 / 网络恢复立刻探活重连，恢复原房间/原座位/原关卡。
- 弱网：按心跳 RTT/抖动/发送积压自动降频，积压时高频包直接丢弃不排队。
- 本地联调可用 `index.html?ws=ws://127.0.0.1:8080` 临时指向本机服务器。
