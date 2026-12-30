// 联机层：真实的 WebSocket 客户端（服务器已部署在 Railway）
// 协议与 rope-duo-server 对齐：
//  · 高频通道（input / state）：{ seq, k } 与 { seq, ts, x, y, vx, vy, h, f, fc, iv } 只发必要字段，
//    客户端状态 30~60Hz（好网每帧；弱网也不低于 30Hz；站定同样保持节拍，起跳瞬间不会留下采样空档）、
//    输入变化立即发；服务端只按房间转发给其他人，不回显。
//  · 低频消息（chat / emoji / level / start / 事件）：发送者本机立即显示，同时发给服务端转发给队友。
//  · 远端状态：按发送端时间轴做插值（播放头 = 最新快照 + 单程延迟估计，不设固定延迟缓冲；
//    超出最新快照的部分按物理外推：空中抛物线/着地线性，最多 180ms；温和速率微调追赶），
//    序号回退 / 过期的包直接丢弃；突发或弱网恢复时平滑追赶，不会瞬移闪现。
//  · 离散动作事件（evt，低频原样转发）：起跳/落地发生当帧就发，接收端不等插值立刻播动作并做短暂抛物线预演。
//  · 重连：断线后无限自动重试（退避到 12s 封顶，带抖动），切后台回前台 / 网络恢复立即重连；
//    服务端按 cid 把原座位还给你（原房间、原关卡、原角色/房主状态）；被新页面顶替时停止重连。
const Net = (() => {
  const DEFAULT_SERVER = 'wss://chain-production-40119ce8.up.railway.app';
  const LAN_PORT = 8090;           // 局域网直连中转（rope-duo-lan-relay，部署在提供静态页面的电脑上）
  // 本地联调：index.html?ws=ws://127.0.0.1:8080 可临时指向自己的服务器（显式指定时不再探测局域网中转）
  const EXPLICIT_SERVER = (() => {
    try {
      const q = String((typeof location !== 'undefined' && location.search) || '');
      const m = q.match(/[?&]ws=([^&]+)/);
      return m ? decodeURIComponent(m[1]) : '';
    } catch (_) {
      return '';
    }
  })();
  // 页面本身由局域网电脑（192.168.x / 10.x / 172.16-31.x / localhost）以 http 提供时，
  // 优先连同一台电脑上的 8090 局域网中转（延迟 ~1-5ms，不再绕行公网 Railway 的 100~300ms）；
  // 中转没开/连不上会在几百毫秒内自动回退公网服务器，不影响原有联机流程。
  function lanServer() {
    try {
      if (typeof location === 'undefined') return '';
      if (location.protocol !== 'http:') return '';        // https 页面不能连 ws://（混合内容会被浏览器拦截）
      const h = String(location.hostname || '');
      const priv = h === 'localhost' || /^127\./.test(h) || /^10\./.test(h) ||
        /^192\.168\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h);
      return priv ? ('ws://' + h + ':' + LAN_PORT) : '';
    } catch (_) {
      return '';
    }
  }
  const LAN_SERVER = lanServer();
  const SERVERS = EXPLICIT_SERVER ? [EXPLICIT_SERVER]
    : (LAN_SERVER && LAN_SERVER !== DEFAULT_SERVER ? [LAN_SERVER, DEFAULT_SERVER] : [DEFAULT_SERVER]);
  const LAN_IDX = (!EXPLICIT_SERVER && LAN_SERVER && SERVERS[0] === LAN_SERVER) ? 0 : -1;
  const SERVER = SERVERS[0];
  const PATH = '/ws';

  const MSG = {
    HELLO: 'hello',        // 加入房间：{ roomCode, create, cid, name, skin }
    INPUT: 'input',        // 自己的输入（高频）：{ seq, k }  k = 6 位输入位掩码
    STATE: 'state',        // 自己的角色状态（高频）：{ seq, ts, x, y, vx, vy, h, f, fc, iv }
    LEVEL: 'level',        // 关卡同步：{ index }
    CAKE: 'cake',          // 蛋糕：{ index, got }
    CHECKPOINT: 'checkpoint', // 复活点：{ x, y }
    CHAT: 'chat',          // 文字聊天：{ mid, text }
    EMOJI: 'emoji',        // 表情：{ mid, id }
    RESPAWN: 'respawn',    // 有人失败重生：让两边一起复位，避免各算各的
    START: 'start',        // 开局：服务端转发给房间里的其他人
    PROFILE: 'profile',    // 角色形象：{ skin, name }，保证两端看到同一只角色
    VOICE: 'voice',        // 语音（预留）：{ chunk } / { on } / { hear }
    EVT: 'evt'             // 离散动作事件（低频、原样转发）：起跳/落地发生当帧立即发，不等状态包节拍
  };

  // 输入位掩码（input.k）：与 main.js 的 sendNetInput 对齐
  const K_LEFT = 1;
  const K_RIGHT = 2;
  const K_JUMP_HELD = 4;
  const K_JUMP_PRESS = 8;
  const K_CRAWL_HELD = 16;
  const K_CRAWL_PRESS = 32;
  // 状态位掩码（state.f）：与 main.js 的 sendNetState 对齐
  const F_FALLING = 1;
  const F_CRAWLING = 2;
  const F_GROUND = 4;
  const F_CLIMB = 8;
  const F_CLIMB_LEFT = 16;   // 贴墙方向：置位 = -1（朝左），否则 +1

  // —— 远端状态插值参数 ——
  // 低延迟优先：不设固定 33~50ms 的「延迟缓冲」把画面整体往后压，而是按「最新快照 + 估计单程网络延迟(≈RTT/2)」播放：
  // 网络稳（局域网/好网）时单程延迟只有几毫秒，播放头几乎贴着最新快照（缓冲≈0）；
  // 链路差（RTT 高）时自适应放宽领先量（上限 90→120ms），用物理外推去补网络延迟；
  // 空中外推按重力走抛物线（配合主循环扫掠钳制），跳跃弧线在领先窗口内与真实轨迹吻合；外推总上限 180ms 兜底抖动。
  const SYNC_MAX_SNAPS = 48;       // 每个槽位最多缓存的快照数（60Hz 约 0.8 秒、30Hz 约 1.6 秒）
  const SYNC_LEAD_MAX = 120;       // 播放头领先最新快照的最大预测时间（ms）：补偿单程网络延迟
  const SYNC_EXTRAP_MAX = 180;     // 超过最新快照后最多外推多久（ms）：兜住到达抖动/突发（配合抛物线外推误差很小）
  const SYNC_STALE_MS = 1500;      // 多久没收到对方状态就认为状态作废（先冻结，不乱动）
  const EXTRAP_GRAV = 1350;        // 外推用重力（与 Player.update 一致）：空中段抛物线 y = y0 + vy·t + ½g·t²
  const EXTRAP_VY_MAX = 560;       // 外推下落速度上限（与 Player.update 一致）

  // —— 断线重连参数 ——
  const RETRY_DELAYS = [500, 1000, 2000, 3000, 5000, 8000, 10000, 12000];
  const RETRY_CAP = 12000;         // 无限重试，最长间隔 12 秒封顶
  const SLOW_NOTICE_AT = 6;        // 第几次重试时提醒一次「网络似乎断了，仍在重试」
  const PING_EVERY_MS = 2000;      // 应用层心跳：每 2 秒一次，同时测 RTT（播放头预测/降频判定都要用最新 RTT）
  const DEAD_AFTER_MS = 30000;     // 30 秒没收到任何消息（含 pong）判定链路已死

  // —— 设备持久 id：同一台手机/同一页重连时，服务端靠它把座位还给你 ——
  const CID_KEY = 'ropeDuo.cid';
  function loadCid() {
    try {
      let v = localStorage.getItem(CID_KEY);
      if (!v) {
        v = 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
        localStorage.setItem(CID_KEY, v);
      }
      return v;
    } catch (_) {
      return 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    }
  }
  const CID = loadCid();

  const listeners = new Map();
  const remote = [
    { left: false, right: false, jumpHeld: false, crawlHeld: false },
    { left: false, right: false, jumpHeld: false, crawlHeld: false }
  ];
  const remoteFresh = [false, false];
  const inputSeq = [-1, -1];
  // getRemoteInput 复用对象（每帧 0 分配）
  const remoteIn = [
    { left: false, right: false, jumpHeld: false, jumpPressed: false, crawlHeld: false, crawlPressed: false },
    { left: false, right: false, jumpHeld: false, jumpPressed: false, crawlHeld: false, crawlPressed: false }
  ];

  // —— 远端状态快照缓冲（按槽位）——
  const snaps = [[], []];
  function makeSync() {
    return {
      lastSeq: -1, last: null, lastAt: 0,
      jitter: 0,                     // 到达间隔抖动估计（ms）
      init: false, playT: 0, playAt: 0, rate: 1   // 播放时钟（发送端时间轴）与追赶速率
    };
  }
  const sync = [makeSync(), makeSync()];
  // 复活代过滤：每端每次复活/复位/重连进入新生代（2 bit，放在状态包 f 位 32/64）。
  // expectEp[slot] >= 0 时只接受该代的状态包，在途的旧代包（死亡坑里的旧位置）直接丢弃，直到超时兜底。
  const expectEp = [-1, -1];
  const epDrop = [0, 0];

  function resetSlot(slot) {
    const s = slot & 1;
    snaps[s].length = 0;
    const st = sync[s];
    st.lastSeq = -1; st.last = null; st.lastAt = 0;
    st.jitter = 0;
    st.init = false; st.playT = 0; st.playAt = 0; st.rate = 1;
    inputSeq[s] = -1;
  }

  let ws = null;
  let hello = null;          // 连接后要发的 hello 内容
  let retries = 0;           // 断线重连计数
  let retryTimer = null;
  let pingTimer = null;
  let connTimer = null;
  let probeTimer = null;
  let lastRecvAt = 0;
  let pingSentAt = 0;
  let manualClose = false;
  let replacedByOther = false;
  let preferredIdx = -1;     // 上次成功连上的服务器下标（下次重连/换房优先）
  let lanDownUntil = 0;      // 局域网中转刚失败后的冷却截止时间（now() 时钟）

  const now = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());
  // 统一流程日志：[net] create / join / leave / welcome + roomId，方便确认房间流程
  function logNet(evt, data) {
    try {
      if (typeof console !== 'undefined' && console.log) console.log('[net] ' + evt + ' ' + JSON.stringify(data || {}));
    } catch (_) { /* 忽略 */ }
  }
  const emit = (type, payload) => {
    const fn = listeners.get(type);
    if (fn) {
      try { fn(payload); } catch (e) { console.error('[net] listener error', type, e); }
    }
  };

  // —— 低频消息去重：同一条 mid 只生效一次（重连/弱网下不重复显示聊天、不重复播音效）——
  const seenMid = new Map();   // 'from:type:mid' -> 到达时间
  function isDupMid(from, type, mid) {
    const key = (from & 1) + ':' + type + ':' + String(mid).slice(0, 40);
    if (seenMid.has(key)) return true;
    seenMid.set(key, now());
    if (seenMid.size > 300) {
      let drop = seenMid.size - 200;
      for (const k of seenMid.keys()) {
        if (drop-- <= 0) break;
        seenMid.delete(k);
      }
    }
    return false;
  }

  // —— 远端状态：入库、丢过期包、按发送端时间轴采样 ——
  function parseState(m, st, at) {
    const x = Number(m.x);
    const y = Number(m.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    // 新协议：紧凑位掩码 f / fc / iv；旧协议：falling / crawling / ground / climb / facing / inv / climbDir
    let f = 0;
    if (m.f != null && Number.isFinite(Number(m.f))) {
      f = Number(m.f) | 0;
    } else {
      if (m.falling) f |= F_FALLING;
      if (m.crawling) f |= F_CRAWLING;
      if (m.ground) f |= F_GROUND;
      if (m.climb) f |= F_CLIMB;
      if (Number(m.climbDir) < 0) f |= F_CLIMB_LEFT;
    }
    let fc = 1;
    if (m.fc != null && Number.isFinite(Number(m.fc))) fc = Number(m.fc) < 0 ? -1 : 1;
    else if (m.facing != null && Number.isFinite(Number(m.facing))) fc = Number(m.facing) < 0 ? -1 : 1;
    const ivRaw = Number(m.iv != null ? m.iv : m.inv);

    // 序号：新版每包自增；旧版没有 seq，按到达顺序补一个
    let seq = Number(m.seq);
    if (!Number.isFinite(seq) || seq <= 0) seq = st.lastSeq < 0 ? 1 : st.lastSeq + 1;
    // 时间戳：新版带发送端 ts；旧版没有，用到达间隔合成时间轴（退化成按到达时间插值）
    let ts = Number(m.ts);
    if (!Number.isFinite(ts)) ts = st.last ? st.last.ts + Math.max(0, at - st.last.at) : at;

    return {
      seq, ts, at, x, y,
      vx: Number.isFinite(Number(m.vx)) ? Number(m.vx) : 0,
      vy: Number.isFinite(Number(m.vy)) ? Number(m.vy) : 0,
      h: Number.isFinite(Number(m.h)) && Number(m.h) > 0 ? Number(m.h) : 14,
      f, fc,
      iv: Number.isFinite(ivRaw) ? Math.max(0, Math.min(99, ivRaw)) : 0
    };
  }

  function pushState(slot, m) {
    const s = slot & 1;
    const st = sync[s];
    const at = now();
    // 复活代过滤：只认期望的新代；旧代在途包直接丢弃（兼容旧协议/老客户端：f 缺失或长期等不到新代则放行）
    const fRaw = Number(m.f);
    const ep = (m.f != null && Number.isFinite(fRaw)) ? ((fRaw | 0) >> 5) & 3 : -1;
    if (expectEp[s] >= 0 && ep >= 0 && ep !== expectEp[s]) {
      if (++epDrop[s] > 150) { expectEp[s] = -1; epDrop[s] = 0; }   // 约 3~5 秒仍无新代：放弃锁定兜底
      return;
    }
    if (expectEp[s] >= 0 && ep >= 0) epDrop[s] = 0;
    const before = st.last;
    const seqIn = Number(m.seq);
    const tsIn = Number(m.ts);
    if (before) {
      // 发送端重连/刷新导致序号或时间戳大幅回退 → 视为新会话，清空重建（首包直接对齐）
      const seqBack = Number.isFinite(seqIn) && seqIn > 0 && before.seq > 0 && seqIn < before.seq - 30;
      const tsBack = Number.isFinite(tsIn) && tsIn > 0 && tsIn < before.ts - 400;
      if (seqBack || tsBack) resetSlot(s);
      // 过期 / 乱序包：直接丢弃，绝不覆盖新状态
      else if (Number.isFinite(seqIn) && seqIn > 0 && seqIn <= before.seq) return;
    }
    const snap = parseState(m, st, at);
    if (!snap) return;
    if (st.last && snap.ts - st.last.ts > SYNC_STALE_MS) {
      // 发送端时间轴出现超过 1.5 秒的大空档（长时间卡顿/断网）：当作新会话重建，避免播放时钟在超长空档里慢慢追赶
      resetSlot(s);
    }
    const prev = st.last;
    if (prev) {
      if (snap.ts <= prev.ts) snap.ts = prev.ts + 0.1;   // 同一时间戳（时钟精度粗）不打断时间轴
      // 抖动估计：到达间隔与发送间隔的偏差（EWMA，仅诊断用；播放头已改为向前预测，不再加缓冲延迟）
      const dev = Math.abs((at - prev.at) - (snap.ts - prev.ts));
      st.jitter += (dev - st.jitter) * 0.12;
    }
    const buf = snaps[s];
    buf.push(snap);
    while (buf.length > SYNC_MAX_SNAPS) buf.shift();
    st.last = snap;
    st.lastSeq = snap.seq;
    st.lastAt = at;
  }

  // 在发送端时间轴上采样：两帧之间线性插值，落后用速率微调平滑追赶，超前按物理外推（上限 SYNC_EXTRAP_MAX）。
  // 复用同一个结果对象（每帧 0 分配）：调用方当帧读完字段即可，不要长期持有引用。
  const sampleOut = { x: 0, y: 0, vx: 0, vy: 0, h: 14, f: 0, fc: 1, iv: 0, seq: 0, ts: 0, lag: 0 };
  function writeSample(o, a, b, k, overSec, lagMs) {
    const near = k < 0.5 ? a : b;      // 朝向/爬行/下落等离散状态取离当前更近的一帧
    if (overSec) {
      // 外推：空中段（既没着地、没坠落、也没攀爬）用重力做抛物线，跳跃弧线/顶点在领先窗口内与真实轨迹吻合，
      // 不再按初速度直线「飘上去」；下落/攀爬/着地用最后速度线性外推（预测点穿进平台由主循环扫掠钳制推回表面）
      const airborne = !(b.f & (F_FALLING | F_GROUND | F_CLIMB));
      const g = airborne ? EXTRAP_GRAV : 0;
      o.x = b.x + b.vx * overSec;
      o.y = b.y + b.vy * overSec + 0.5 * g * overSec * overSec;
      o.vx = b.vx;
      let vy = b.vy + g * overSec;
      if (vy > EXTRAP_VY_MAX) vy = EXTRAP_VY_MAX;
      o.vy = vy;
    } else {
      o.x = a.x + (b.x - a.x) * k;
      o.y = a.y + (b.y - a.y) * k;
      o.vx = a.vx + (b.vx - a.vx) * k;
      o.vy = a.vy + (b.vy - a.vy) * k;
    }
    o.h = near.h; o.f = near.f; o.fc = near.fc; o.iv = near.iv;
    o.seq = b.seq; o.ts = b.ts;
    o.lag = lagMs;
    return o;
  }

  function sampleState(slot) {
    const s = slot & 1;
    const buf = snaps[s];
    const st = sync[s];
    if (!buf.length || !st.last) return null;
    const latest = buf[buf.length - 1];
    const tNow = now();
    if (tNow - latest.at > SYNC_STALE_MS) {
      st.playAt = tNow;                // 状态作废期间不累计播放时钟的「欠账」，恢复时不会突然一大步
      return null;
    }
    // 播放头目标：最新快照 + 估计单程延迟（RTT/2），即对端「现在」的时间点；
    // 用最后已知速度短时外推补上网络延迟（领先上限 SYNC_LEAD_MAX，外推总上限 SYNC_EXTRAP_MAX）。
    const owdRaw = Math.max(0, Math.min(200, (Number(api.rtt) || 0) * 0.5));
    const owd = Math.min(SYNC_LEAD_MAX, owdRaw);
    if (!st.init) {
      st.init = true;
      st.playT = latest.ts + owd;
      st.playAt = tNow;
      st.rate = 1;
    }
    // 播放时钟按当前速率推进
    let t = st.playT + (tNow - st.playAt) * st.rate;
    st.playAt = tNow;
    // 相位校正：朝「最新包 + 单程延迟」平滑加减速（绝不硬拽），方向突变导致的外推过冲由内/外层平滑吸收
    const want = latest.ts + owd;
    const err = want - t;
    let rate = 1 + err * 0.0035;
    const maxR = err > 400 ? 1.45 : 1.22;
    const minR = err < -250 ? 0.8 : 0.88;
    if (rate > maxR) rate = maxR;
    else if (rate < minR) rate = minR;
    st.rate = rate;
    if (t > latest.ts + SYNC_EXTRAP_MAX) t = latest.ts + SYNC_EXTRAP_MAX;   // 不能跑到最新包前面太远
    if (t < buf[0].ts) t = buf[0].ts;   // 比缓冲里最老的帧还早：从最老帧开始（采样结果一致，只是同步时钟）
    st.playT = t;

    // 画面滞后估计（ms）：采样点相对对端「现在」落后多少 = 尚未收到的传输延迟 + 最新包到达后经过的时间 - 领先外推量。
    // 外层的绳长限制/拖拽判定用「对端按速度再走 lag 毫秒」的预测点，避免被滞后的快照提前卡住
    const lagMs = Math.max(0, Math.min(250, (latest.ts - t) + (tNow - latest.at) + owdRaw));

    // 找 t 所在的两帧
    let a = null;
    let b = null;
    for (let i = buf.length - 1; i > 0; i--) {
      if (buf[i - 1].ts <= t) { a = buf[i - 1]; b = buf[i]; break; }
    }
    if (!a) {
      // 只有一帧，或 t 比最老的一帧还早：若已越过它则按速度短暂外推（上限 SYNC_EXTRAP_MAX），否则先保持第一帧
      if (t > latest.ts) {
        const over = Math.max(0, Math.min(SYNC_EXTRAP_MAX, t - latest.ts)) / 1000;
        return writeSample(sampleOut, latest, latest, 0, over, lagMs);
      }
      return writeSample(sampleOut, buf[0], buf[0], 0, 0, lagMs);
    }
    if (t <= b.ts) {
      const span = b.ts - a.ts;
      const k = span > 0 ? Math.max(0, Math.min(1, (t - a.ts) / span)) : 1;
      return writeSample(sampleOut, a, b, k, 0, lagMs);
    }
    // 外推：t 超过最新帧（最多 SYNC_EXTRAP_MAX 毫秒），按最后已知速度短时预测，避免「停一下再走」
    const over = Math.max(0, Math.min(SYNC_EXTRAP_MAX, t - latest.ts)) / 1000;
    return writeSample(sampleOut, latest, latest, 0, over, lagMs);
  }

  // 解码远端输入位掩码：写入复用对象（只被 setRemoteInput 立即消费）
  const _decIn = { left: false, right: false, jumpHeld: false, jumpPressed: false, crawlHeld: false, crawlPressed: false };
  function decodeInputMask(m, out) {
    let k;
    if (m.k != null && Number.isFinite(Number(m.k))) k = Number(m.k) | 0;
    else k = (m.left ? K_LEFT : 0) | (m.right ? K_RIGHT : 0) |
      (m.jumpHeld ? K_JUMP_HELD : 0) | (m.jumpPressed ? K_JUMP_PRESS : 0) |
      (m.crawlHeld ? K_CRAWL_HELD : 0) | (m.crawlPressed ? K_CRAWL_PRESS : 0);
    out.left = !!(k & K_LEFT);
    out.right = !!(k & K_RIGHT);
    out.jumpHeld = !!(k & K_JUMP_HELD);
    out.jumpPressed = !!(k & K_JUMP_PRESS);
    out.crawlHeld = !!(k & K_CRAWL_HELD);
    out.crawlPressed = !!(k & K_CRAWL_PRESS);
    return out;
  }

  function stopPing() {
    if (pingTimer) { clearInterval(pingTimer); pingTimer = null; }
  }
  function clearConnTimer() {
    if (connTimer) { clearTimeout(connTimer); connTimer = null; }
  }
  function clearProbe() {
    if (probeTimer) { clearTimeout(probeTimer); probeTimer = null; }
  }

  // socket 真的断了（浏览器回调 onclose）：统一收尾
  function handleClosed(sock) {
    if (ws !== sock) return;           // 已经被更新的连接取代/已主动收尾：旧 socket 的关闭事件不再处理
    const wasConnected = api.connected;
    const wasReplaced = replacedByOther;
    api.connected = false;
    ws = null;
    clearConnTimer();
    clearProbe();
    api.clearRemote();
    stopPing();
    pingSentAt = 0;
    emit('close', { wasConnected, replaced: wasReplaced });
    if (!manualClose && hello) scheduleReconnect();
  }

  // 已判定链路失效（30 秒无消息 / 探活超时）：先本地收尾并立刻进入重连，再关底层 socket。
  // 离线/半开链路上 ws.close() 的 onclose 要等浏览器的关闭握手超时（可能几十秒），不能干等它。
  function dropConnection(sock) {
    if (ws !== sock) return;
    handleClosed(sock);
    if (sock && sock.readyState !== 3) { try { sock.close(); } catch (_) { /* 忽略 */ } }
  }

  function sendPingNow() {
    if (!ws || ws.readyState !== 1) return;
    pingSentAt = now();
    try { ws.send(JSON.stringify({ t: 'ping', ts: pingSentAt })); } catch (_) { /* 忽略 */ }
  }

  // 应用层心跳：每 8 秒 ping 一次（顺带测 RTT，弱网据此降频）；
  // 30 秒收不到任何消息（含 pong）就判定链路已死，主动断开走重连。
  function startPing() {
    stopPing();
    sendPingNow();
    pingTimer = setInterval(() => {
      if (!ws || ws.readyState !== 1) return;
      if (lastRecvAt && now() - lastRecvAt > DEAD_AFTER_MS) {
        dropConnection(ws);
        return;
      }
      sendPingNow();
    }, PING_EVERY_MS);
  }

  // 断线自动重连：沿用原房间码 + 原 cid 回到同一个座位。
  // 无限重试（退避 0.5s → 12s 封顶，带随机抖动）；离线时不空转，等 online 事件或几秒后再看。
  function scheduleReconnect() {
    if (manualClose || !hello || retryTimer) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      emit('reconnecting', { attempt: retries + 1, delay: 4000, offline: true });
      retryTimer = setTimeout(() => {
        retryTimer = null;
        scheduleReconnect();
      }, 4000);
      return;
    }
    const base = retries < RETRY_DELAYS.length ? RETRY_DELAYS[retries] : RETRY_CAP;
    const delay = Math.round(base * (0.85 + Math.random() * 0.3));
    retries++;
    emit('reconnecting', { attempt: retries, delay });
    if (retries === SLOW_NOTICE_AT) emit('reconnect_failed', { attempt: retries, willRetry: true });
    retryTimer = setTimeout(() => {
      retryTimer = null;
      api.open(true);
    }, delay);
  }

  // 切后台回前台 / 网络恢复 / 页面重新可见：立刻探活或重连，不等退避计时器
  function kick() {
    if (manualClose || !hello) return;
    if (ws && ws.readyState === 1 && api.connected) {
      const idle = now() - lastRecvAt;
      if (idle > 10000) {
        // 连接可能已被中间层静默丢弃：立刻探活，2.5 秒内仍无任何回包就主动断开重连
        sendPingNow();
        if (!probeTimer) {
          const sock = ws;
          probeTimer = setTimeout(() => {
            probeTimer = null;
            if (ws === sock && now() - lastRecvAt > 10000) dropConnection(sock);
          }, 2500);
        }
      } else {
        sendPingNow();
      }
      return;
    }
    if (ws && ws.readyState === 0) return;          // 正在连接中
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
    api.open(true);
  }

  function bindLifecycle() {
    try {
      if (typeof document !== 'undefined' && document.addEventListener) {
        document.addEventListener('visibilitychange', () => {
          if (!document.hidden) kick();
        });
      }
      if (typeof window !== 'undefined' && window.addEventListener) {
        window.addEventListener('online', () => kick());
        window.addEventListener('pageshow', () => kick());
        window.addEventListener('focus', () => kick());
      }
    } catch (_) { /* 非浏览器环境（测试）忽略 */ }
  }

  const api = {
    MSG,
    SERVER,
    CID,
    role: 0,             // 0 = 1P(房主)，1 = 2P
    host: true,          // 自己是不是房主（掉线后房主会移交给留在房里的人）
    hostSlot: 0,
    resumed: false,      // 这次进房是不是「回到原来的座位」
    roomLevel: -1,       // 房间当前关卡（-1 = 还没选关）
    roomStarted: false,
    mode: 'solo',
    roomCode: '',
    connected: false,
    peers: 0,
    lastError: '',
    lan: false,          // 当前是否走的局域网直连中转（true = 手机与提供页面的电脑同一 Wi-Fi，延迟 ~1-5ms）
    rtt: 0,              // 应用层心跳测得的往返延迟（ms，EWMA）
    jitter: 0,           // RTT 抖动（ms）

    // 建房 / 加入：create=true 时由服务器分配房间码
    connect(opts = {}) {
      const target = {
        roomCode: String(opts.roomCode || '').trim(),
        create: !!opts.create,
        cid: CID,
        name: String(opts.name || '玩家').slice(0, 16),
        skin: Number(opts.skin) || 0
      };
      // 关键修复：点「加入/创建」时如果本机已经在某个房间里（比如刚创建了自己的空房间），
      // 先自动退出旧房、清掉本地房间码/房主/座位状态，再向服务器请求加入目标房间码。
      // 不再走旧的 cached welcome 回放，绝不出现「输对方码却被刷回自己房间」。
      if (ws || this.connected || this.roomCode) this.leaveRoom('switch');
      manualClose = false;
      replacedByOther = false;
      retries = 0;
      hello = target;
      if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
      logNet(target.create ? 'create' : 'join', { roomId: target.create ? '(auto)' : target.roomCode, cid: CID.slice(0, 10) });
      return this.open(false);
    },

    // 主动退出当前房间：清掉本地房间码/房主/座位状态，并通知服务端 bye（空房由服务端销毁）。
    // 不触发自动重连；返回退出的旧房间码（没有则为空串）。
    leaveRoom(reason) {
      const oldCode = this.roomCode;
      const sock = ws;
      manualClose = true;
      hello = null;
      stopPing();
      clearConnTimer();
      clearProbe();
      if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
      ws = null;
      pingSentAt = 0;
      this.connected = false;
      this.role = 0;
      this.host = true;
      this.hostSlot = 0;
      this.resumed = false;
      this.roomLevel = -1;
      this.roomStarted = false;
      this.roomCode = '';
      this.peers = 0;
      this.lastError = '';
      this.lan = false;
      this.clearRemote();
      if (sock) {
        try { sock.onopen = null; sock.onmessage = null; sock.onclose = null; sock.onerror = null; } catch (_) { /* 忽略 */ }
        try { if (sock.readyState === 1) sock.send(JSON.stringify({ t: 'bye' })); } catch (_) { /* 忽略 */ }
        try { sock.close(); } catch (_) { /* 忽略 */ }
      }
      if (oldCode || sock) logNet('leave', { roomId: oldCode || '-', reason: reason || '' });
      return oldCode;
    },

    // 真正建立连接；isRetry=true 表示断线重连（沿用原房间码，不再建房）
    // 多服务器候选：局域网页面先试同机 8090 中转（快），失败立刻自动回退公网 Railway；
    // 上次成功的服务器下次优先（preferredIdx），局域网刚失败过会冷却 30 秒不再拖慢连接。
    open(isRetry) {
      // 已有正在连接/已连通的 socket：不重复建连（换房请走 connect，它会先 leaveRoom 清理旧房）
      if (ws && (ws.readyState === 0 || ws.readyState === 1)) return true;
      const nowT = now();
      const order = [];
      if (preferredIdx >= 0 && preferredIdx < SERVERS.length) order.push(preferredIdx);
      for (let i = 0; i < SERVERS.length; i++) {
        if (order.indexOf(i) >= 0) continue;
        if (i === LAN_IDX && nowT < lanDownUntil) continue;     // 局域网中转刚连不上：先跳过，直连公网
        order.push(i);
      }
      if (!order.length) order.push(SERVERS.length - 1);

      const startAttempt = (k) => {
        if (k >= order.length) {
          this.lastError = 'network';
          ws = null;
          if (!isRetry) emit('error', { error: 'network' });
          if (!manualClose && hello) scheduleReconnect();
          return;
        }
        const idx = order[k];
        let sock = null;
        try { sock = new WebSocket(SERVERS[idx] + PATH); } catch (_) { sock = null; }
        if (!sock) { startAttempt(k + 1); return; }
        ws = sock;
        const hasNext = k + 1 < order.length;
        clearProbe();
        sock.onopen = () => {
          if (ws !== sock) return;
          const h = hello || { roomCode: '', create: true, cid: CID, name: '玩家', skin: 0 };
          try {
            sock.send(JSON.stringify({ t: MSG.HELLO, roomCode: h.roomCode, create: h.create, cid: h.cid || CID, name: h.name, skin: h.skin }));
          } catch (_) { /* 忽略 */ }
          lastRecvAt = now();
          startPing();
        };
        // 连上了却迟迟进不了房（服务器没回 welcome）也要处理，不能永远卡在「正在连接服务器…」
        clearConnTimer();
        const timeoutMs = (idx === LAN_IDX && hasNext) ? 700 : 9000;   // 局域网中转探测超时要短，尽快回退公网
        connTimer = setTimeout(() => {
          connTimer = null;
          if (ws !== sock || this.connected) return;
          if (idx === LAN_IDX) { lanDownUntil = now() + 30000; if (preferredIdx === LAN_IDX) preferredIdx = -1; }
          try { sock.onopen = sock.onmessage = sock.onclose = sock.onerror = null; sock.close(); } catch (_) { /* 忽略 */ }
          if (hasNext) {
            ws = null;
            startAttempt(k + 1);
            return;
          }
          this.lastError = 'network';
          ws = null;
          try { sock.close(); } catch (_) { /* 忽略 */ }
          // 首次连接失败才提示用户；自动重连途中的超时不算致命错误，onclose 会继续重试
          if (!isRetry) emit('error', { error: 'network' });
          if (!manualClose && hello) scheduleReconnect();
        }, timeoutMs);
        sock.onmessage = (ev) => {
          if (ws !== sock) return;
          lastRecvAt = now();
          let m;
          try { m = JSON.parse(ev.data); } catch (_) { return; }
          if (!m || typeof m.t !== 'string') return;

          if (m.t === 'welcome') {
            this.connected = true;
            preferredIdx = idx;
            this.lan = (idx === LAN_IDX);
            clearConnTimer();
            clearProbe();
            this.role = m.slot | 0;
            this.hostSlot = (m.hostSlot == null ? 0 : m.hostSlot | 0);
            this.host = (m.host == null ? this.role === 0 : !!m.host);
            this.resumed = !!m.resumed;
            this.roomLevel = (typeof m.level === 'number' ? m.level : -1);
            this.roomStarted = !!m.started;
            this.roomCode = String(m.roomCode || '');
            this.peers = m.peers | 0;
            retries = 0;
            this.lastError = '';
            // 重连时沿用服务器分配的座位，别再用 create
            if (hello) { hello.roomCode = this.roomCode; hello.create = false; }
            logNet(isRetry ? 'rejoin' : 'welcome', { roomId: this.roomCode, slot: this.role, host: this.host, peers: this.peers, resumed: this.resumed, lan: this.lan });
            emit('welcome', { ...m, reconnected: !!isRetry, lan: this.lan });
            return;
          }
          if (m.t === 'pong') {
            if (pingSentAt) {
              const sample = now() - pingSentAt;
              pingSentAt = 0;
              if (sample >= 0 && sample < 60000) {
                if (this.rtt > 0) this.jitter = this.jitter * 0.8 + Math.abs(sample - this.rtt) * 0.2;
                this.rtt = this.rtt > 0 ? this.rtt * 0.7 + sample * 0.3 : sample;
              }
            }
            return;
          }
          if (m.t === 'replaced') {
            // 同一玩家在别的页面/设备重新连接了：旧连接让位，本页停止自动重连，绝不互相抢座
            manualClose = true;
            replacedByOther = true;
            logNet('replaced', { roomId: this.roomCode || '-' });
            emit('replaced', {});
            return;
          }
          if (m.t === 'server_down') {
            emit('server_down', m);
            return;
          }
          if (m.t === 'role') {
            // 房主掉线 → 服务端把房主移交给留在房里的人
            this.hostSlot = m.hostSlot == null ? (m.slot | 0) : (m.hostSlot | 0);
            this.host = this.role === this.hostSlot;
            emit('role', { slot: this.hostSlot, host: this.host, peers: this.peers });
            return;
          }
          if (m.t === 'error') {
            this.lastError = m.error || 'unknown';
            // 房间满 / 房间码非法：重试也没用，停止自动重连
            if (m.error === 'room_full' || m.error === 'bad_code') manualClose = true;
            logNet('error', { error: this.lastError, roomId: this.roomCode || '-' });
            emit('error', m);
            return;
          }
          // —— 高频输入：位掩码解码；过期序号丢弃；按槽位写入远端输入 ——
          if (m.t === MSG.INPUT) {
            const from = m.from | 0;
            if (from === this.role) return;                 // 自己的回声不接受
            const seq = Number(m.seq) | 0;
            if (seq > 0) {
              if (seq <= inputSeq[from & 1]) return;        // 过期输入包
              inputSeq[from & 1] = seq;
            }
            this.setRemoteInput(from, decodeInputMask(m, _decIn));
            return;
          }
          // —— 高频状态：进插值缓冲，过期包在 pushState 里丢弃 ——
          if (m.t === MSG.STATE) {
            const from = m.from | 0;
            if (from === this.role) return;
            pushState(from, m);
            return;
          }

          // —— 低频消息（chat / emoji / start / level / 事件）——
          if (m.from != null && (Number(m.from) | 0) === this.role) return;       // 自己的回声不接受
          if (m.mid && isDupMid(m.from | 0, m.t, m.mid)) return;                  // 重复消息只生效一次
          // 人数必须跟着真实事件走，否则界面会「已就位」和「没人加入」自相矛盾
          if (m.t === 'peer_join' || m.t === 'peer_resume') this.peers = 2;
          else if (m.t === 'peer_leave') this.peers = 1;
          else if (m.t === MSG.START) this.peers = 2;
          if (m.t === 'peer_join' || m.t === 'peer_resume' || m.t === 'peer_leave') {
            if (m.hostSlot != null) {
              this.hostSlot = m.hostSlot | 0;
              this.host = this.role === this.hostSlot;
            }
          }

          emit(m.t, m);       // chat / emoji / level / cake / checkpoint / respawn / start / peer_join / peer_leave
        };
        sock.onclose = () => {
          if (ws !== sock) return;
          // 还没收到 welcome 就断了：先尝试下一个候选服务器，全部失败才走断线重连
          if (!this.connected && hasNext && !manualClose && hello) {
            clearConnTimer();
            if (idx === LAN_IDX) { lanDownUntil = now() + 30000; if (preferredIdx === LAN_IDX) preferredIdx = -1; }
            try { sock.onopen = sock.onmessage = sock.onclose = sock.onerror = null; } catch (_) { /* 忽略 */ }
            ws = null;
            startAttempt(k + 1);
            return;
          }
          handleClosed(sock);
        };
        sock.onerror = () => {
          if (ws !== sock) return;
          this.lastError = this.lastError || 'network';
          // 错误后浏览器会紧跟着触发 onclose：由 onclose 负责切换候选/重连/首次失败提示
        };
      };
      startAttempt(0);
      return true;
    },

    close() {
      return this.leaveRoom('close');
    },

    // 切后台回前台 / 网络恢复时调用：立刻探活或重连（net.js 内部已自动监听，这里给外部留个手动入口）
    kick,

    // 当前链路档位：good / fair / weak
    quality() {
      if (!this.connected || !ws || ws.readyState !== 1) return 'weak';
      const buffered = ws.bufferedAmount || 0;
      if (buffered > 16384) return 'weak';
      if (this.rtt > 320 || this.jitter > 80) return 'weak';
      if (buffered > 4096 || this.rtt > 160 || this.jitter > 40) return 'fair';
      return 'good';
    },
    // 状态发送频率：好网 60Hz（每帧），一般 40Hz，弱网 30Hz。
    // 不再降到 12Hz：弱网时 80ms 才一个状态包，「站定→起跳 / 起跳→落地」这种边缘会被插值摊成
    // 「先慢慢蹭、再突然弹出去」，在对方视角里就是跳起来闪现。
    stateHz() {
      const q = this.quality();
      return q === 'good' ? 60 : (q === 'fair' ? 40 : 30);
    },
    // 按住输入期间的补发频率（输入变化本身仍然立即发）
    inputHz() {
      const q = this.quality();
      return q === 'good' ? 12 : (q === 'fair' ? 8 : 5);
    },

    // 发消息：没连上就静默丢弃（本地双人测试不需要服务器）
    send(type, payload) {
      if (!this.connected || !ws || ws.readyState !== 1) return false;
      const fast = (type === MSG.STATE || type === MSG.INPUT);
      const buffered = ws.bufferedAmount || 0;
      // 弱网积压：高频包直接丢弃不排队（下一帧会有新状态）；低频消息只在极端积压时丢弃
      if (fast && buffered > 8192) return false;
      if (!fast && buffered > 65536) return false;
      try {
        // 直接复用调用方传入的 payload 对象补上类型字段（所有调用点都是临时字面量），不再 {...payload} 浅拷贝
        if (payload && typeof payload === 'object') {
          payload.t = type;
          ws.send(JSON.stringify(payload));
        } else {
          ws.send(JSON.stringify({ t: type }));
        }
        return true;
      } catch (_) {
        return false;
      }
    },

    on(type, fn) { listeners.set(type, fn); },

    // —— 远程输入 ——
    setRemoteInput(slot, ctrl) {
      const i = slot & 1;
      const r = remote[i];
      if (ctrl.jumpPressed && !r.jumpHeld) remoteFresh[i] = true;
      if (ctrl.crawlPressed && !r.crawlHeld) remoteFresh[i] = true;
      r.left = !!ctrl.left; r.right = !!ctrl.right;
      r.jumpHeld = !!ctrl.jumpHeld; r.crawlHeld = !!ctrl.crawlHeld;
    },
    getRemoteInput(slot) {
      const i = slot & 1;
      const r = remote[i];
      const o = remoteIn[i];
      o.left = r.left; o.right = r.right;
      o.jumpHeld = r.jumpHeld; o.jumpPressed = remoteFresh[i] && r.jumpHeld;
      o.crawlHeld = r.crawlHeld; o.crawlPressed = remoteFresh[i] && r.crawlHeld;
      return o;
    },
    endFrame() { remoteFresh[0] = false; remoteFresh[1] = false; },
    clearRemote() {
      for (const r of remote) { r.left = r.right = r.jumpHeld = r.crawlHeld = false; }
      remoteFresh[0] = false;
      remoteFresh[1] = false;
      this.clearState();
    },
    // 清空远端状态缓冲（复活/换关/断线时调用）：下一包直接从新位置开始，不会被旧快照拉回去
    clearState() {
      resetSlot(0);
      resetSlot(1);
    },
    // 复活代：之后只接受该槽位「这一代」的状态包（ep 0..3；-1 = 不限，接受任意代）
    setExpectEpoch(slot, ep) {
      const s = slot & 1;
      const v = Number(ep);
      expectEp[s] = (v >= 0 && v <= 3) ? (v | 0) : -1;
      epDrop[s] = 0;
    },
    getExpectEpoch(slot) { return expectEp[slot & 1]; },

    // —— 对方角色状态（插值后的采样结果）——
    // 返回 { x, y, vx, vy, h, f, fc, iv, seq, ts, lag } 或 null（还没收到 / 对方断线太久）
    // 注意：返回的是复用对象，只保证当次调用有效，需要跨帧使用时请自行拷贝字段值
    sampleState(slot) { return sampleState(slot); },
    hasState(slot) { const st = sync[slot & 1]; return !!st.last && now() - st.lastAt <= SYNC_STALE_MS; },
    stateAge(slot) { const st = sync[slot & 1]; return st.last ? now() - st.lastAt : 1e9; }
  };

  bindLifecycle();
  return api;
})();
