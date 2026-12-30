// 房间管理：4 位房间码，每间最多 2 人（1P / 2P）
// 规则：
//  · 一方掉线后房间不清空，留下的人自动继任房主；
//  · 掉线方用同一房间码重连时按 cid 回到原座位，直接恢复对局；
//  · 同一 cid（同一台设备/同一个玩家）建立新连接时，旧连接立刻让出席位并被关闭，
//    不管旧连接挂在原房间还是别的房间，都不会残留占位；
//  · 两人都离开后房间再保留一段时间（GRACE_MS）等待重连，超时才回收。
const MAX_PEERS = 2;
const ROOM_CODE_RE = /^\d{4}$/;
const GRACE_MS = 600000;   // 房间空置保留时长：10 分钟内重连都能回原房间、原关卡
const MOVE_TTL_MS = 15000; // 「房主主动换房」的旧房码跟随有效期：兜住双方同时互输对方房码的交叉竞态

// —— 高频状态通道（位置/速度/朝向/输入）——
// 只按房间转发给「其他人」、绝不回显给发送者；白名单裁剪：客户端多塞的字段
// （关卡数据、绳子全量点、大对象……）一律丢掉，不往下传。
const FAST_TYPES = new Set(['state', 'input']);
// 高频通道限速：令牌桶。新版客户端状态包 30~60Hz（好网每帧 60 条）+ 输入变化/按住补发 5~12 条/秒，
// 峰值约 72 条/秒；上限放宽到 150 条/秒、桶容量 75，正常对局绝不会因为限速丢状态包
// （丢一个状态包就会让对方插值断档/卡顿），同时仍能挡住异常刷包。超出的直接丢，不排队不攒包。
const FAST_RATE = 150;
const FAST_BURST = 75;

function toInt(v) {
  const n = Number(v);
  return Number.isFinite(n) ? (n | 0) : 0;
}

// 把高频消息裁成「只有必要字段」的最小对象；字段非法返回 null（整包丢弃）
// 同时兼容旧版前端字段：新版前端只发紧凑字段（f / fc / iv / k），旧版发的布尔字段按需收敛后保留。
function sanitizeFast(type, msg) {
  if (type === 'input') {
    let k;
    if (msg.k != null && Number.isFinite(Number(msg.k))) {
      k = toInt(msg.k) & 0x3f;
    } else {
      // 旧版前端：{ left, right, jumpHeld, jumpPressed, crawlHeld, crawlPressed } 折算成位掩码
      k = (msg.left ? 1 : 0) | (msg.right ? 2 : 0) |
        (msg.jumpHeld ? 4 : 0) | (msg.jumpPressed ? 8 : 0) |
        (msg.crawlHeld ? 16 : 0) | (msg.crawlPressed ? 32 : 0);
    }
    const out = { t: 'input', seq: toInt(msg.seq), k };
    return out;
  }
  if (type !== 'state') return null;
  const x = Number(msg.x);
  const y = Number(msg.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;   // 没有坐标的状态包没有意义
  const out = { t: 'state', x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10 };
  if (msg.seq != null) out.seq = toInt(msg.seq);
  if (msg.ts != null && Number.isFinite(Number(msg.ts))) out.ts = Number(msg.ts);
  for (const key of ['vx', 'vy', 'h']) {
    if (msg[key] != null && Number.isFinite(Number(msg[key]))) out[key] = Math.round(Number(msg[key]) * 10) / 10;
  }
  if (msg.f != null && Number.isFinite(Number(msg.f))) out.f = toInt(msg.f) & 0xff;
  if (msg.fc != null && Number.isFinite(Number(msg.fc))) out.fc = Number(msg.fc) < 0 ? -1 : 1;
  if (msg.iv != null && Number.isFinite(Number(msg.iv))) out.iv = Math.max(0, Math.min(99, Number(msg.iv)));
  // —— 旧版前端兼容字段（新版不再发送；只保留固定几个，值做 0/1 或 ±1 收敛）——
  for (const key of ['falling', 'crawling', 'ground', 'climb']) {
    if (msg[key] != null) out[key] = msg[key] ? 1 : 0;
  }
  for (const key of ['facing', 'climbDir']) {
    if (msg[key] != null && Number.isFinite(Number(msg[key]))) out[key] = Number(msg[key]) < 0 ? -1 : 1;
  }
  if (msg.inv != null && Number.isFinite(Number(msg.inv))) out.inv = Math.max(0, Math.min(99, Number(msg.inv)));
  return out;
}

class RoomHub {
  constructor() {
    this.rooms = new Map();   // code -> room
    this.grace = new Map();   // code -> 回收定时器
    this.byCid = new Map();   // cid -> 当前持有该玩家身份的连接（同一玩家只允许一条活跃连接）
    this.moved = new Map();   // 旧房码 -> { to, at }：房主主动换房后短时间内的跟随目标
    this.recentLeft = new Map(); // cid -> { code, at }：刚主动退掉并销毁掉的空房码
    this.counters = { relayed: 0, fastDropped: 0, replaced: 0 };
  }

  // 记录「房间 from 里的房主主动换到了 to」：短时间内有人拿旧房码来加入时直接跟到 to
  recordMove(from, to) {
    if (!from || !to || from === to) return;
    this.moved.set(String(from), { to: String(to), at: Date.now() });
    if (this.moved.size > 300) {
      const cutoff = Date.now() - MOVE_TTL_MS;
      for (const [k, v] of this.moved) {
        if (v.at < cutoff) this.moved.delete(k);
      }
      while (this.moved.size > 300) {
        const first = this.moved.keys().next().value;
        this.moved.delete(first);
      }
    }
  }

  // 旧房码 → 现在应该加入的房间码（没有记录 / 已过期 / 新房间已不存在 → null）
  movedTarget(code) {
    const mv = this.moved.get(code);
    if (!mv) return null;
    if (Date.now() - mv.at > MOVE_TTL_MS) { this.moved.delete(code); return null; }
    if (!mv.to || !this.rooms.has(mv.to)) return null;
    return mv.to;
  }

  stats() {
    let players = 0;
    for (const r of this.rooms.values()) players += r.peers.filter(Boolean).length;
    return {
      rooms: this.rooms.size,
      players,
      relayed: this.counters.relayed,
      fastDropped: this.counters.fastDropped,
      replaced: this.counters.replaced
    };
  }

  // 生成一个没被任何房间占用的 4 位房间码（绝不复用别人还没满的房间，避免新人被塞进别人的房间）
  newCode() {
    for (let i = 0; i < 200; i++) {
      const code = String(1000 + Math.floor(Math.random() * 9000));
      if (!this.rooms.has(code)) return code;
    }
    for (let n = 1000; n <= 9999; n++) {
      const code = String(n);
      if (!this.rooms.has(code)) return code;
    }
    return null;
  }

  // 新房间：记录座位、cid、形象、房主与对局进度
  createRoom(code) {
    const room = {
      code,
      peers: [null, null],
      cids: [null, null],              // 每个座位上次的客户端持久 id（重连认人用）
      profiles: [null, null],          // 每个座位最近一次上报的 { name, skin }
      hostSlot: 0,                     // 房主座位：房主走了就移交给留下的人
      level: -1,                       // 当前关卡（-1 = 还没开局选关）
      started: false,
      createdAt: Date.now()
    };
    this.rooms.set(code, room);
    return room;
  }

  // 同一玩家的旧连接让位：从房间摘除 + 通知旧客户端「已被顶替」+ 关掉旧 socket
  // targetCode = 新连接即将加入的房间码：
  //  · 旧连接就在目标房间 → 原地摘位（不通知对方、房主不变），后面 join 接管同一座位；
  //  · 旧连接挂在别的房间 → 走正常 leave（通知对方 + 必要时移交房主），
  //    旧房如果因此变空立刻销毁（destroyIfEmpty），不留旧房主状态。
  evict(old, targetCode) {
    if (!old) return;
    if (old.cid && this.byCid.get(old.cid) === old) this.byCid.delete(old.cid);
    if (old.room) {
      if (old.room.code === targetCode) {
        const r = old.room;
        if (r.peers[old.slot] === old) r.peers[old.slot] = null;
        old.room = null;
        old.slot = -1;
      } else {
        this.leave(old, { destroyIfEmpty: true });
      }
    }
    this.counters.replaced++;
    const sock = old.ws;
    if (!sock) return;
    try {
      if (sock.readyState === 1) {
        // 先告知原因：旧客户端收到 replaced 后不再自动重连，避免两个页面互相抢座位
        sock.send(JSON.stringify({ t: 'replaced' }));
        sock.close(4001, 'replaced');
      } else {
        sock.terminate();
      }
    } catch (_) { /* 忽略 */ }
    // 兜底：1.5 秒后还没关掉的旧 socket 直接掐断，绝不留僵尸连接
    const timer = setTimeout(() => {
      try { sock.terminate(); } catch (_) { /* 忽略 */ }
    }, 1500);
    if (timer.unref) timer.unref();
  }

  /**
   * 客户端加入（或创建）房间
   * @returns {{ ok: boolean, code?: string, slot?: number, error?: string,
   *             resumed?: boolean, host?: boolean, hostSlot?: number,
   *             level?: number, started?: boolean, others?: Array, profiles?: Array }}
   */
  join(client, { roomCode, create, cid }) {
    const createMode = !!create;
    let wanted = String(roomCode == null ? '' : roomCode).trim();
    const myCid = cid ? String(cid) : '';
    if (!createMode && !ROOM_CODE_RE.test(wanted)) return { ok: false, error: 'bad_code' };

    // 旧房码跟随：对方刚主动换到别的房间（旧空房已销毁），拿旧房码来加入的人直接跟到新房，
    // 避免「两人同时创建后互输对方房间码」交叉竞态时各进各的空房。
    if (!createMode) {
      const follow = this.movedTarget(wanted);
      if (follow) wanted = follow;
    }

    // —— 同一条连接已经在某个房间里 ——
    //  · 目标还是当前房间（且不是重新建房）→ 幂等：刷新资料后原座位返回；
    if (client.room && !createMode && client.room.code === wanted) {
      const old = client.room;
      const slot0 = client.slot;
      this.clearGrace(old.code);
      if (myCid) { old.cids[slot0] = myCid; this.byCid.set(myCid, client); }
      old.profiles[slot0] = { name: client.name || '', skin: client.skin | 0 };
      return this.summary(old, slot0, true, '', false);
    }

    // 目标房间已满且里面没有我的历史座位 → 直接报满，不白白退出当前房间
    if (!createMode) {
      const tgt = this.rooms.get(wanted);
      if (tgt && !tgt.peers.includes(null) && !(myCid && tgt.cids.indexOf(myCid) >= 0)) {
        return { ok: false, error: 'room_full' };
      }
    }

    //  · 否则（换房 / 重新建房）：先把这条连接从旧房间移除并清掉旧房主状态，
    //    旧房如果因此变空立刻销毁（不留空壳房）；有人留在旧房则正常移交房主并通知对方。
    let leftFrom = '';
    let leftDestroyed = false;
    if (client.room) {
      leftFrom = client.room.code;
      const info = this.leave(client, { destroyIfEmpty: true });
      leftDestroyed = !!(info && info.destroyed);
    }

    let code;
    if (createMode) {
      code = this.newCode();           // 脱离旧房之后再取新码，保证拿到的是没人用的房间号
      if (!code) return { ok: false, error: 'server_error' };
    } else {
      code = wanted;
    }

    let room = this.rooms.get(code);

    // 离开旧房后目标可能已变化（极端并发）：再确认一次满员
    if (room && !room.peers.includes(null) && !(myCid && room.cids.indexOf(myCid) >= 0)) {
      return { ok: false, error: 'room_full' };
    }

    // —— 同一玩家（cid）的另一条旧连接：先顶掉旧连接，旧连接立刻让出席位 ——
    if (myCid) {
      const prev = this.byCid.get(myCid);
      if (prev && prev !== client) this.evict(prev, code);
    }

    if (!room) room = this.createRoom(code);
    this.clearGrace(code);              // 房间重新有人，取消回收

    // —— 优先按 cid 回到原座位：掉线重连直接放行，不需要对方确认 ——
    let slot = -1;
    let resumed = false;
    if (myCid) {
      const old = room.cids.indexOf(myCid);
      if (old >= 0) {
        // 同一台设备还挂着一条旧连接（正常情况下上面 evict 已处理，这里双保险）
        const stale = room.peers[old];
        if (stale && stale !== client) this.evict(stale, code);
        slot = old;
        resumed = true;
      }
    }
    if (slot < 0) {
      slot = room.peers.indexOf(null);
      if (slot < 0) return { ok: false, error: 'room_full' };
    }

    room.peers[slot] = client;
    room.cids[slot] = myCid || null;    // 没带 cid 的新玩家占座后清掉旧 cid，避免旧设备回来误踢
    if (myCid) this.byCid.set(myCid, client);
    room.profiles[slot] = { name: client.name || '', skin: client.skin | 0 };
    client.room = room;
    client.slot = slot;

    // 记录换房轨迹：旧空房刚被房主主动销毁的，短时间内拿旧房码来加入的人直接跟到新房
    if (leftFrom && leftDestroyed && leftFrom !== room.code) this.recordMove(leftFrom, room.code);
    if (myCid) {
      const rl = this.recentLeft.get(myCid);
      if (rl) {
        this.recentLeft.delete(myCid);
        if (Date.now() - rl.at < MOVE_TTL_MS && rl.code !== room.code) this.recordMove(rl.code, room.code);
      }
    }

    // 房主判定：房主位有人就不动；房主位空着（房主掉线了/刚退出），这次进来的人接管
    if (!room.peers[room.hostSlot]) room.hostSlot = slot;

    // 通知房内另一位：有人进来 / 有人重连回来
    for (let i = 0; i < MAX_PEERS; i++) {
      if (i === slot) continue;
      const peer = room.peers[i];
      if (!peer || peer.ws.readyState !== 1) continue;
      send(peer, {
        t: resumed ? 'peer_resume' : 'peer_join',
        slot,
        name: client.name || '',
        skin: client.skin | 0,
        resumed,
        profiles: room.profiles.slice(),
        hostSlot: room.hostSlot
      });
    }

    return this.summary(room, slot, resumed, leftFrom, leftDestroyed);
  }

  // 组装 join 的返回（也供 server.js 打日志：leftFrom / leftDestroyed 记录换房前的旧房）
  summary(room, slot, resumed, leftFrom, leftDestroyed) {
    const others = [];
    for (let i = 0; i < MAX_PEERS; i++) {
      if (i === slot || !room.peers[i]) continue;
      others.push({ slot: i, ...(room.profiles[i] || { name: '', skin: 0 }) });
    }
    return {
      ok: true,
      code: room.code,
      slot,
      resumed,
      host: room.hostSlot === slot,
      hostSlot: room.hostSlot,
      level: room.level,
      started: room.started,
      others,
      profiles: room.profiles.slice(),
      leftFrom: leftFrom || '',
      leftDestroyed: !!leftDestroyed
    };
  }

  // 离开：座位清空；房主走了就把房主移交给留下的人。
  // opts.destroyIfEmpty=true（主动退房 / 换房 / bye）：房间空了立刻销毁并取消回收计时；
  // 默认（掉线 / 断线）：空房保留 GRACE_MS 等待重连。
  leave(client, opts) {
    const room = client.room;
    if (!room) return { left: false };
    const slot = client.slot;
    if (room.peers[slot] !== client) {
      client.room = null;
      client.slot = -1;
      return { left: false };
    }
    room.peers[slot] = null;
    client.room = null;
    client.slot = -1;
    if (client.cid && this.byCid.get(client.cid) === client) this.byCid.delete(client.cid);

    const remaining = [];
    for (let i = 0; i < MAX_PEERS; i++) {
      const p = room.peers[i];
      if (p && p.ws && p.ws.readyState === 1) remaining.push(i);
    }

    if (remaining.length) {
      if (room.hostSlot === slot) room.hostSlot = remaining[0];   // 房主移交
      for (const i of remaining) {
        send(room.peers[i], {
          t: 'peer_leave',
          slot,
          hostSlot: room.hostSlot,
          host: i === room.hostSlot
        });
      }
      this.clearGrace(room.code);
      return { left: true, code: room.code, slot, destroyed: false, remaining: remaining.length, hostSlot: room.hostSlot };
    }
    // 没人了：主动退房/换房 → 立刻销毁空房；掉线 → 保留一段时间等重连
    if (opts && opts.destroyIfEmpty) {
      this.destroyRoom(room.code);
      if (client.cid) {
        this.recentLeft.set(client.cid, { code: room.code, at: Date.now() });
        if (this.recentLeft.size > 300) {
          const cutoff = Date.now() - MOVE_TTL_MS;
          for (const [k, v] of this.recentLeft) {
            if (v.at < cutoff) this.recentLeft.delete(k);
          }
        }
      }
      return { left: true, code: room.code, slot, destroyed: true, remaining: 0 };
    }
    this.scheduleCleanup(room.code);
    return { left: true, code: room.code, slot, destroyed: false, remaining: 0, graced: true };
  }

  // 立刻销毁房间（连同回收计时器）
  destroyRoom(code) {
    this.clearGrace(code);
    return this.rooms.delete(code);
  }

  scheduleCleanup(code) {
    if (this.grace.has(code)) return;
    const timer = setTimeout(() => {
      this.grace.delete(code);
      const room = this.rooms.get(code);
      if (room && !room.peers.some(Boolean)) this.rooms.delete(code);
    }, GRACE_MS);
    if (timer.unref) timer.unref();
    this.grace.set(code, timer);
  }

  clearGrace(code) {
    const t = this.grace.get(code);
    if (t) {
      clearTimeout(t);
      this.grace.delete(code);
    }
  }

  // 开局：记下房间进度，只转发给房间里的「其他玩家」。
  // 发送者本机点下去就已经立即进入选关，不再等服务端回显，所以这里不回发给发送者。
  start(client) {
    const room = client.room;
    if (!room) return { ok: false, error: 'not_in_room' };
    if (room.peers.filter(Boolean).length < 2) return { ok: false, error: 'need_peer' };
    room.started = true;
    for (const peer of room.peers) {
      if (!peer || peer === client) continue;
      if (peer.ws.readyState !== 1) continue;
      send(peer, { t: 'start', by: client.slot, from: client.slot });
    }
    return { ok: true };
  }

  // 把一条消息转发给房间里的其他人（不回显给自己），顺手记下房间进度
  relay(client, msg) {
    const room = client.room;
    if (!room) return;
    const type = msg.t;

    // —— 高频状态通道：白名单裁剪 + 限速 + 立即转发给同房间其他人 ——
    if (FAST_TYPES.has(type)) {
      const nowT = Date.now();
      if (client.fastTokens == null) { client.fastTokens = FAST_BURST; client.fastAt = nowT; }
      const elapsed = Math.max(0, nowT - client.fastAt) / 1000;
      if (elapsed > 0) {
        client.fastTokens = Math.min(FAST_BURST, client.fastTokens + elapsed * FAST_RATE);
        client.fastAt = nowT;
      }
      if (client.fastTokens < 1) { this.counters.fastDropped++; return; }
      client.fastTokens -= 1;
      const out = sanitizeFast(type, msg);
      if (!out) { this.counters.fastDropped++; return; }
      out.from = client.slot;
      this.deliver(room, client, out);
      return;
    }

    // —— 低频消息：文字 / 表情 / 嘀咕 / 选关 / 事件 ——
    // 发送者本机已经立即显示，这里只转发给房间里的其他人
    let out;
    if (type === 'level') {
      const i = Number(msg.index);
      // 记录进度：重连的人一进来就能同步到同一关
      if (Number.isFinite(i) && i >= -1) room.level = i | 0;   // -1 = 回到选关，房间不再处于对局中
      out = { t: 'level', index: Number.isFinite(i) ? (i | 0) : -1 };
    } else if (type === 'profile') {
      // 记录形象：重连的人一进来就能同步到同一只角色
      room.profiles[client.slot] = {
        name: String(msg.name || '').slice(0, 16),
        skin: Number(msg.skin) || 0
      };
      out = { t: 'profile', name: room.profiles[client.slot].name, skin: room.profiles[client.slot].skin };
    } else if (type === 'chat') {
      const text = String(msg.text == null ? '' : msg.text).slice(0, 80);
      if (!text.trim()) return;
      out = { t: 'chat', text, mid: String(msg.mid == null ? '' : msg.mid).slice(0, 40) };
    } else if (type === 'emoji') {
      const id = Number(msg.id);
      if (!Number.isFinite(id) || id < 0 || id > 63) return;
      out = { t: 'emoji', id: id | 0, mid: String(msg.mid == null ? '' : msg.mid).slice(0, 40) };
    } else if (type === 'mutter') {
      const text = String(msg.text == null ? '' : msg.text).slice(0, 40);
      if (!text) return;
      out = {
        t: 'mutter',
        text,
        cat: String(msg.cat == null ? 'walk' : msg.cat).slice(0, 16),
        mid: String(msg.mid == null ? '' : msg.mid).slice(0, 40)
      };
    } else {
      // 其他低频事件（cake / checkpoint / respawn / crate / monster / voice …）原样转发
      out = { ...msg, t: type };
    }
    out.from = client.slot;
    this.deliver(room, client, out);
  }

  // 立即发给房间里的其他人（绝不回显给发送者）；JSON 只序列化一次
  deliver(room, sender, out) {
    let data;
    try {
      data = JSON.stringify(out);
    } catch (_) {
      return;
    }
    for (const peer of room.peers) {
      if (!peer || peer === sender) continue;
      if (!peer.ws || peer.ws.readyState !== 1) continue;
      try {
        peer.ws.send(data);
        this.counters.relayed++;
      } catch (_) { /* 连接已经断了，交给心跳回收 */ }
    }
  }
}

function send(client, obj) {
  try {
    if (client.ws.readyState === 1) client.ws.send(JSON.stringify(obj));
  } catch (_) {
    /* 连接已经断了，交给心跳回收 */
  }
}

module.exports = { RoomHub, MAX_PEERS, FAST_TYPES };
