// 房间管理：4 位房间码，每间最多 2 人（1P / 2P）
// 规则：
//  · 一方掉线后房间不清空，留下的人自动继任房主；
//  · 掉线方用同一房间码重连时按 cid 回到原座位，直接恢复对局；
//  · 两人都离开后房间再保留一段时间（GL）等待重连，超时才回收。
const MAX_PEERS = 2;
const ROOM_CODE_RE = /^\d{4}$/;
const GRACE_MS = 120000;   // 房间空置保留时长：2 分钟内重连都能回原房间

class RoomHub {
  constructor() {
    this.rooms = new Map();   // code -> room
    this.grace = new Map();   // code -> 回收定时器
  }

  stats() {
    let players = 0;
    for (const r of this.rooms.values()) players += r.peers.filter(Boolean).length;
    return { rooms: this.rooms.size, players };
  }

  // 生成一个没被占用的 4 位房间码
  newCode() {
    for (let i = 0; i < 200; i++) {
      const code = String(1000 + Math.floor(Math.random() * 9000));
      const room = this.rooms.get(code);
      if (!room) return code;
      if (room.peers.filter(Boolean).length < MAX_PEERS) return code;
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

  /**
   * 客户端加入（或创建）房间
   * @returns {{ ok: boolean, code?: string, slot?: number, error?: string,
   *             resumed?: boolean, host?: boolean, hostSlot?: number,
   *             level?: number, started?: boolean, others?: Array, profiles?: Array }}
   */
  join(client, { roomCode, create, cid }) {
    const code = create ? this.newCode() : String(roomCode || '').trim();
    if (!code) return { ok: false, error: 'bad_code' };
    if (!ROOM_CODE_RE.test(code)) return { ok: false, error: 'bad_code' };

    let room = this.rooms.get(code);
    if (!room) room = this.createRoom(code);
    this.clearGrace(code);              // 房间重新有人，取消回收

    // —— 优先按 cid 回到原座位：掉线重连直接放行，不需要对方确认 ——
    let slot = -1;
    let resumed = false;
    const myCid = cid ? String(cid) : '';
    if (myCid) {
      const old = room.cids.indexOf(myCid);
      if (old >= 0) {
        // 同一台设备还挂着一条旧连接（切后台再回来很常见）：接管座位
        const stale = room.peers[old];
        if (stale && stale !== client) {
          room.peers[old] = null;
          try { stale.ws.close(); } catch (_) { /* 忽略 */ }
        }
        slot = old;
        resumed = true;
      }
    }
    if (slot < 0) {
      slot = room.peers.indexOf(null);
      if (slot < 0) return { ok: false, error: 'room_full' };
    }

    room.peers[slot] = client;
    if (myCid) room.cids[slot] = myCid;
    room.profiles[slot] = { name: client.name || '', skin: client.skin | 0 };
    client.room = room;
    client.slot = slot;

    // 房主判定：房主位有人就不动；房主位空着（房主掉线了），这次进来的人接管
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

    const others = [];
    for (let i = 0; i < MAX_PEERS; i++) {
      if (i === slot || !room.peers[i]) continue;
      others.push({ slot: i, ...(room.profiles[i] || { name: '', skin: 0 }) });
    }

    return {
      ok: true,
      code,
      slot,
      resumed,
      host: room.hostSlot === slot,
      hostSlot: room.hostSlot,
      level: room.level,
      started: room.started,
      others,
      profiles: room.profiles.slice()
    };
  }

  // 离开：座位清空但房间保留；房主走了就把房主移交给留下的人
  leave(client) {
    const room = client.room;
    if (!room) return;
    const slot = client.slot;
    if (room.peers[slot] !== client) {
      client.room = null;
      client.slot = -1;
      return;
    }
    room.peers[slot] = null;
    client.room = null;
    client.slot = -1;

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
      return;
    }
    // 两个人都走了：房间先留着，等他们用同一房间码回来
    this.scheduleCleanup(room.code);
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

  // 开局广播：只发消息，绝不动房间状态（不清座位、不断线）
  start(client) {
    const room = client.room;
    if (!room) return { ok: false, error: 'not_in_room' };
    const n = room.peers.filter(Boolean).length;
    if (n < 2) return { ok: false, error: 'need_peer' };
    room.started = true;
    for (const peer of room.peers) {
      if (!peer || peer.ws.readyState !== 1) continue;
      send(peer, { t: 'start', by: client.slot });
    }
    return { ok: true };
  }

  // 把一条消息转发给房间里的其他人（不回显给自己），顺手记下房间进度
  relay(client, msg) {
    const room = client.room;
    if (!room) return;
    // 记录进度和形象，重连的人一进来就能同步到同一关、同一只角色
    if (msg.t === 'level') {
      const i = Number(msg.index);
      if (Number.isFinite(i) && i >= -1) room.level = i | 0;   // -1 = 回到选关，房间不再处于对局中
    } else if (msg.t === 'profile') {
      room.profiles[client.slot] = {
        name: String(msg.name || '').slice(0, 16),
        skin: Number(msg.skin) || 0
      };
    }
    for (const peer of room.peers) {
      if (!peer || peer === client) continue;
      if (peer.ws.readyState !== 1) continue;
      send(peer, { ...msg, from: client.slot });
    }
  }
}

function send(client, obj) {
  try {
    client.ws.send(JSON.stringify(obj));
  } catch (_) {
    /* 连接已经断了，交给心跳回收 */
  }
}

module.exports = { RoomHub, MAX_PEERS };
