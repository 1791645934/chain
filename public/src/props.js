// 关卡道具：
// - Crate 木箱：可拾取、可投掷、可当垫脚平台、可叠高、能挡路；砸中怪兽会让它眩晕
// - Monster 怪兽：在固定范围内来回巡逻，身体碰到角色即失败；头顶被踩 / 被木箱砸中后
//   进入「闪烁的击败/眩晕状态」，持续几秒后恢复巡逻（不是永久杀死）
const CRATE_SIZE = 14;

class Crate {
  constructor(x, yBottom) {
    this.w = CRATE_SIZE;
    this.h = CRATE_SIZE;
    this.home = { x: x, y: yBottom - this.h };
    this.reset();
  }

  reset() {
    this.x = this.home.x;
    this.y = this.home.y;
    this.vx = 0;
    this.vy = 0;
    this.heldBy = null;
    this.thrownT = 0;
    this.spin = 0;
    this.landT = 0;
    this.grounded = false;
  }

  get cx() { return this.x + this.w / 2; }
  get cy() { return this.y + this.h / 2; }

  // crates 传入时做「木箱之间」的碰撞：可以叠高（落在别的箱子顶上），并排时互相挡住
  update(dt, world, crates) {
    this.landT = Math.max(0, this.landT - dt);
    if (this.heldBy) return;
    this.thrownT = Math.max(0, this.thrownT - dt);
    this.vy = Math.min(520, this.vy + 1350 * dt);
    const res = world.moveBody(this, dt);
    let ground = res.ground;
    let hitWall = res.hitWall;

    if (crates) {
      for (const o of crates) {
        if (o === this || o.heldBy) continue;
        const ovx = Math.min(this.x + this.w, o.x + o.w) - Math.max(this.x, o.x);
        const ovy = Math.min(this.y + this.h, o.y + o.h) - Math.max(this.y, o.y);
        if (ovx <= 0 || ovy <= 0) continue;
        // 从上方落到另一个木箱顶面：稳稳叠上去
        if (this.vy >= 0 && this.y < o.y && (this.y + this.h) - o.y <= Math.max(7, ovy + 2)) {
          this.y = o.y - this.h;
          this.vy = 0;
          ground = true;
          continue;
        }
        // 侧面撞上：沿重叠较小的水平方向推开，木箱可以并排挡路
        if (this.cx < o.cx) this.x = Math.min(this.x, o.x - this.w);
        else this.x = Math.max(this.x, o.x + o.w);
        this.vx = 0;
        hitWall = true;
      }
    }

    if (ground) {
      // 投出的箱子「落点即停」：不会滑走，才能指哪放哪当垫脚
      if (this.thrownT > 0) { this.thrownT = 0; this.vx *= 0.1; }
      if (this.vy === 0 && Math.abs(this.vx) < 4) this.vx = 0;
      // 落地摩擦：箱子不会一直滑
      const fr = 700 * dt;
      this.vx = Math.abs(this.vx) <= fr ? 0 : this.vx - Math.sign(this.vx) * fr;
      if (this.landT === 0 && this.vy >= 0) this.landT = 0.1;
    }
    if (hitWall) this.vx = 0;
    this.grounded = ground && Math.abs(this.vy) < 1;
    this.spin += this.vx * dt * 0.02;
    // 掉进深渊就回到原位，避免玩家把关键箱子弄丢卡关
    if (this.y > world.abyssY + 90) this.reset();
  }
}

// 判断玩家手里的木箱能否「叠到面前相邻的木箱上」：可以则返回下面那只箱子，否则返回 null
function crateStackTarget(p, crates, world) {
  if (!p || !p.onGround || Math.abs(p.vx) > 14) return null;
  const feet = p.y + p.h;
  for (const o of crates) {
    if (o.heldBy) continue;
    if (Math.abs(o.vx) > 6 || Math.abs(o.vy) > 6) continue;
    // 目标箱子和角色站在同一高度
    if (Math.abs((o.y + o.h) - feet) > 5) continue;
    // 紧挨在面前（面朝方向）
    const gap = p.facing > 0 ? (o.x - (p.x + p.w)) : (p.x - (o.x + o.w));
    if (gap < -2 || gap > 16) continue;
    // 叠放位置要空着（既不能卡进地形，也不能压到别的木箱 —— 最多两层）
    if (!world.rectFree(o.x, o.y - CRATE_SIZE, o.w, CRATE_SIZE)) continue;
    const tx = o.x, ty = o.y - CRATE_SIZE, ts = CRATE_SIZE;
    let blocked = false;
    for (const c of crates) {
      if (c === o || c.heldBy) continue;
      if (tx < c.x + c.w && tx + ts > c.x && ty < c.y + c.h && ty + ts > c.y) { blocked = true; break; }
    }
    if (blocked) continue;
    // 脚下已经是叠起来的第二层就不再往上叠
    const below = crates.find((c) => c !== o && !c.heldBy &&
      Math.abs((o.y + o.h) - (c.y + c.h)) < 2 && Math.abs(o.x - c.x) < 6);
    if (below) continue;
    return o;
  }
  return null;
}

class Monster {
  constructor(o) {
    this.w = 22;
    this.h = 17;
    this.homeX = o.x;
    this.homeY = o.y;          // 站立面（脚底）
    this.range = o.range != null ? o.range : 48;
    this.speed = o.speed != null ? o.speed : 26;
    this.dir0 = o.dir || 1;
    // 外观种类：walker = 普通怪，spiky = 背上带刺的凶怪（头顶一样可以踩）
    this.type = o.type === 'spiky' ? 'spiky' : 'walker';
    this.reset();
  }

  reset() {
    this.x = this.homeX;
    this.y = this.homeY - this.h;
    this.vx = 0;
    this.vy = 0;
    this.dir = this.dir0;
    this.stunT = 0;
    this.stunMax = Monster.STUN_T;
    this.t = Math.random() * 2;
    this.step = 0;
  }

  // 进入「闪烁的击败/眩晕状态」：持续 STUN_T 秒后自动恢复巡逻
  stun(t) {
    const dur = t != null ? t : Monster.STUN_T;
    if (dur > this.stunT) {
      this.stunT = dur;
      this.stunMax = Math.max(dur, 0.001);
    }
    this.vx = 0;
  }

  get stunned() { return this.stunT > 0; }

  update(dt, world, crates) {
    this.t += dt;
    if (this.stunT > 0) {
      this.stunT = Math.max(0, this.stunT - dt);
      this.vy = Math.min(560, this.vy + 1350 * dt);
      // 眩晕时被踩在脚下 / 掉到地面：保持重力，但不巡逻
      this.vx = 0;
      world.moveBody(this, dt);
      this.step *= 0.9;
      return;
    }
    this.vx = this.dir * this.speed;
    this.vy = Math.min(560, this.vy + 1350 * dt);
    // 木箱挡路：巡逻时撞到地上的木箱就掉头
    if (crates) {
      const nx = this.x + this.vx * dt;
      const probe = this._probe || (this._probe = { x: 0, y: 0, w: 0, h: 0 });
      probe.x = nx + 2; probe.y = this.y + 3; probe.w = this.w - 4; probe.h = this.h - 5;
      for (const cr of crates) {
        if (cr.heldBy) continue;
        if (world.overlapRect(probe, cr)) {
          this.dir *= -1;
          this.vx = 0;
          break;
        }
      }
    }
    const res = world.moveBody(this, dt);
    if (res.hitWall) this.dir *= -1;
    if (this.x < this.homeX - this.range) { this.x = this.homeX - this.range; this.dir = 1; }
    if (this.x > this.homeX + this.range) { this.x = this.homeX + this.range; this.dir = -1; }
    this.step += dt * 8;
    if (this.y > world.abyssY + 60) this.reset();
  }

  hitTest(b) {
    const x = b.x + 2, y = b.y + 3, x2 = x + b.w - 4, y2 = y + b.h - 4;
    return x < this.x + this.w && x2 > this.x &&
           y < this.y + this.h && y2 > this.y;
  }
}
// 眩晕/击败状态持续秒数（几秒后怪兽恢复正常）
Monster.STUN_T = 3.0;
