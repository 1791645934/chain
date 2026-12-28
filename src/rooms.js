// 房间管理：4 位房间码，每间最多 2 人（1P / 2P），掉线自动补位并通知对方
const MAX_PEERS = 2;
const ROOM_CODE_RE = /^\d{4}$/;

class RoomHub {
  constructor() {
    this.rooms = new Map();   // code -> { code, peers: [client|null, client|null], createdAt }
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

  /**
   * 客户端加入（或创建）房间
   * @returns {{ ok: boolean, code?: string, slot?: number, error?: string }}
   */
  join(client, { roomCode, create }) {
    let code = create ? this.newCode() : String(roomCode || '').trim();
    if (!code) return { ok: false, error: 'bad_code' };
    if (!ROOM_CODE_RE.test(code)) return { ok: false, error: 'bad_code' };

    let room = this.rooms.get(code);
    if (!room) {
      room = { code, peers: [null, null], createdAt: Date.now() };
      this.rooms.set(code, room);
    }

    const slot = room.peers.indexOf(null);
    if (slot < 0) return { ok: false, error: 'room_full' };

    room.peers[slot] = client;
    client.room = room;
    client.slot = slot;

    // 已经在房间里的另一位，收到「有人进来了」
    const other = room.peers[1 - slot];
    if (other && other.ws.readyState === 1) {
      send(other, { t: 'peer_join', slot, name: client.name || '', skin: client.skin || 0 });
    }
    return { ok: true, code, slot };
  }

  // 离开：清空座位、通知对方、房间没人了就删掉
  leave(client) {
    const room = client.room;
    if (!room) return;
    const slot = client.slot;
    if (room.peers[slot] === client) room.peers[slot] = null;
    client.room = null;
    client.slot = -1;

    const other = room.peers[1 - slot];
    if (other && other.ws.readyState === 1) send(other, { t: 'peer_leave', slot });

    if (room.peers.every((p) => !p)) this.rooms.delete(room.code);
  }

  // 开局广播：只发消息，绝不动房间状态（不清座位、不断线）
  start(client) {
    const room = client.room;
    if (!room) return { ok: false, error: 'not_in_room' };
    const n = room.peers.filter(Boolean).length;
    if (n < 2) return { ok: false, error: 'need_peer' };
    for (const peer of room.peers) {
      if (!peer || peer.ws.readyState !== 1) continue;
      send(peer, { t: 'start', by: client.slot });
    }
    return { ok: true };
  }

  // 把一条消息转发给房间里的其他人（不回显给自己）
  relay(client, msg) {
    const room = client.room;
    if (!room) return;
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
