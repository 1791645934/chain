// 牵引绳：真实分段物理碰撞模型（Verlet/PBD 质点链 + 线段连续碰撞 + 平台边缘稳定锚点）
//
// 结构：
//  · 绳子拆成 count=16 个质点（15 段，12～20 段范围内），段自然长度 rest/(count-1)=78/15，
//    段硬上限 maxLen/(count-1)=124/15；Verlet/PBD 距离约束 + 重力 + 轴向弹簧/阻尼，保留伸长、收缩、回弹。
//  · 所有实心平台/浮台/墙体（world.blocks，含未开启闸门、激活升降台）都按膨胀 AABB 做碰撞体：
//    节点按圆角推出，每一小段按线段做 Liang–Barsky 相交检测 + MTV 推回；每个物理子步都对「上一位置→当前位置」
//    做保守推进扫掠（线段-矩形），单子步最大位移限制在最小平台厚度的一小部分（< 14px），杜绝高速/下坠/猛拉隧穿。
//  · 绳子被平台挡住时生成稳定拐点锚点（锚点记录所属 block + 角索引），物理绳长、自然长度、最大拉伸与
//    收缩回弹全部按碰撞后的折线 A→锚点…→B 的总长计算，不是两端直线距离。
//  · 同伦保持：旧锚点路径仍净空时只做「拉直」简化，不因为另一侧更短而全局重算翻边；旧路径被挡时只修被挡段；
//    只有 A-B 直线真正净空（角色绕过边缘）才解除锚点。质点链另用绕 block 中心的闭合环绕数（winding）
//    校验同伦，异常时沿当前锚点路径重置，防止瞬移翻边。
//  · 达到 maxLen 硬上限后，两端沿绕行路径端切线被拉回（≤0.8px 微步、分轴贴墙滑动），只能往回/原路绕行；
//    两端都被卡死时 deadlocked=true（位置保持不穿模，dist 记录真实折线长）。
const ROPE_PAD = 2.9;      // 锚点拐点离平台的外扩距离
const ROPE_CLEAR = 2.7;    // 路径边净空判定
const ROPE_BODY_R = 2.5;   // 绳链物理碰撞半径（< CLEAR 2.7，> 视觉阴影半径 2.3）
const ROPE_GRAVITY = 1150; // 质点重力 px/s^2
const ROPE_DAMP = 1.6;     // 质点线性阻尼 1/s
const ROPE_STRETCH_K = 150; // 段拉伸弹簧（仅 l > 自然段长 时拉）
const ROPE_STRETCH_C = 3.2; // 段轴向阻尼
const ROPE_STRETCH_FMAX = 1400;
const ROPE_SOFT = 0.32;    // PBD 距离约束每次迭代的松弛比例（保留弹性）
const ROPE_PBD_ITERS = 8;

class Rope {
  // 兼容旧构造：new Rope(124)；也支持 new Rope(124, 78) 或 new Rope({ rest:78, maxLen:124, count:16 })
  constructor(len = 124, opts = {}) {
    let rest = 78, maxLen = 124, count = 16, stiffness = 46, damping = 3.4, maxForce = 2600;
    // 弹性模式（可选规则）：默认关闭；开启后绳子像橡皮筋，跳跃/坠落时把同伴猛地拽过来
    let elastic = false;
    let eK = 100, eNL = 50, eC = 20, eFmax = 6000;   // 强弹性段：k·s + k2·s² + c·拉伸速度，封顶 eFmax
    let eDrive = 0.12;                                // 带动者自己只承受的拉力比例（保住他自己的跳跃）
    let eV0 = 105, eVk = 2.0, eVmax = 320;            // 被带动者沿绳向内速度上限 = eV0 + s·eVk（≤ eVmax）
    let eHold = 0.3;                                  // 腾空触发后继续保持弹性拉拽的时间（秒）
    let softK = 24, softC = 1.2, softFmax = 1800;     // 两人都在地面时的柔和弹簧（允许像普通模式一样拉开）
    const eo = (len && typeof len === 'object') ? len : ((opts && typeof opts === 'object') ? opts : null);
    if (eo) {
      if (eo.elastic != null) elastic = !!eo.elastic;
      if (eo.eK != null) eK = eo.eK;
      if (eo.eNL != null) eNL = eo.eNL;
      if (eo.eC != null) eC = eo.eC;
      if (eo.eFmax != null) eFmax = eo.eFmax;
      if (eo.eDrive != null) eDrive = eo.eDrive;
      if (eo.eV0 != null) eV0 = eo.eV0;
      if (eo.eVk != null) eVk = eo.eVk;
      if (eo.eVmax != null) eVmax = eo.eVmax;
      if (eo.eHold != null) eHold = eo.eHold;
      if (eo.softK != null) softK = eo.softK;
      if (eo.softC != null) softC = eo.softC;
      if (eo.softFmax != null) softFmax = eo.softFmax;
    }
    if (len && typeof len === 'object') {
      const o = len;
      maxLen = (o.maxLen != null ? o.maxLen : (o.len != null ? o.len : 124));
      rest = (o.rest != null ? o.rest : 78);
      count = (o.count != null ? o.count : 16);
      if (o.stiffness != null) stiffness = o.stiffness;
      if (o.damping != null) damping = o.damping;
      if (o.maxForce != null) maxForce = o.maxForce;
    } else if (typeof opts === 'number') {
      maxLen = len; rest = opts;
    } else if (opts && typeof opts === 'object') {
      maxLen = len;
      rest = (opts.rest != null ? opts.rest : (Math.abs(maxLen - 124) < 1e-6 ? 78 : maxLen * 78 / 124));
      count = (opts.count != null ? opts.count : 16);
      if (opts.stiffness != null) stiffness = opts.stiffness;
      if (opts.damping != null) damping = opts.damping;
      if (opts.maxForce != null) maxForce = opts.maxForce;
    }
    count = Math.max(12, Math.min(20, Math.round(count)));

    this.maxLen = maxLen;           // 最大拉伸硬上限
    this.rest = rest;               // 自然长度
    this.len = maxLen;              // 旧字段兼容：旧代码里 len 表示固定/最大绳长
    this.maxReach = maxLen;         // 超过最大绳长 = 脱手
    this.stiffness = stiffness;     // 玩家端张力弹簧（按绕行折线长）
    this.damping = damping;
    this.maxForce = maxForce;

    // 弹性模式（elastic=false 时下列字段不参与计算）
    this.elastic = elastic;
    this.eK = eK;
    this.eNL = eNL;
    this.eC = eC;
    this.eFmax = eFmax;
    this.eDrive = eDrive;
    this.eV0 = eV0;
    this.eVk = eVk;
    this.eVmax = eVmax;
    this.eHoldMax = eHold;
    this.softK = softK;
    this.softC = softC;
    this.softFmax = softFmax;
    this.eDriver = 0;               // 0 未定 / 1 = a 是带动者 / 2 = b 是带动者（带迟滞锁存）
    this.eHold = 0;                 // >0 时即使双方落地也继续保持强弹性
    this._yankedT = 0;              // 联机弹性绳：本地最近一次「正被对方拽着走」的记忆（秒），防止被拽位移反抢驱动者
    this.lastElasticF = 0;          // 上一次 applyForces 的弹性拉力（音效/视觉/调试用）

    this.count = count;
    this.segLen = rest / (count - 1);
    this.segMax = maxLen / (count - 1);
    this.nodes = [];
    this._ax = new Float64Array(count);
    this._ay = new Float64Array(count);

    this.tension = 0;
    this.dist = 0;                  // 当前绕行折线总长（物理绳长）
    this.chainLen = 0;              // 质点链实际总长
    this.alarm = false;
    this.overT = 0;
    this.slipped = false;
    this.tautNow = false;
    this.path = null;
    this.anchors = [];              // 稳定锚点：{x,y,block,corner,pad}
    this.lastMids = [];             // 兼容旧字段（与 anchors 同一个数组）
    this._midsClear = ROPE_CLEAR;
    this.deadlocked = false;
    this.pulling = false;
    this.wrapped = false;
    this.blocked = false;
    this.chainTouch = false;
    this.lastContact = null;

    this._pendingDt = 0;
    this._seeded = false;
    this._stepTouched = false;
    this._lastContactCount = 0;
    this.topologyRepairs = 0;
    this.sweepHits = 0;
    this.segmentHits = 0;
    this.ready = false;
    this._pa = null; this._pb = null;   // 当前两端角色（applyForces 记录：链端点顺序 + 身体碰撞用）
    this._rc = null;                    // route 计算结果缓存（同帧多子步端点不变时直接复用）
    this._acc = 0;                      // 质点链固定步长累积器（秒）
    this._minTBlocks = null; this._minTVal = 14;   // _minThickness 缓存（blocks 数组引用变化才重算）
    this._lc = { x: 0, y: 0, block: null, nx: 0, ny: 0 };   // lastContact 复用对象（避免每次碰撞都新建）
    this._mtv = { dx: 0, dy: 0, depth: 0 };                 // _segRectMTV 复用结果
    this._ex = { chain: 0, seg: 0 };                        // _hardCapExcess 复用结果
    this._seen = [];                                        // _checkTopology 复用数组
    this._liteTopoAt = 0;                                   // 轻量链同伦校验节流计时
    this._visAlpha = 1;                                     // 轻量链绘制插值系数：0 = 上一步起点 px/py，1 = 当前 x/y
    this._dpts = null;                                      // 轻量链绘制插值点缓存（避免每帧新建对象）
    // 联机绳长预判（lead）：对端画面位置比真实位置滞后（缓冲 + 单程网络延迟），
    // 硬上限/张力/拖拽判定改用「对端按速度再走 lag 毫秒」的预测端点；-1 = 关闭（单机/本地双人）
    this._leadEnd = -1; this._leadX = 0; this._leadY = 0;
    // 联机普通绳（非弹性）标记：true 时绳子只做「最大长度硬限制」——
    //  · 未到 maxLen 不施加弹簧/阻尼/地面拖拽力（双方各自正常移动，不互相拉走）；
    //  · 达到 maxLen 只阻止本地继续往外走、取消外向速度；远端快照前移造成的既有超额不算在本地头上（不拉走原地不动的一方）；
    //  · 有人坠落绷紧时只保留报警/音效（pulling/slipped），不主动拖拽站立的另一方。
    // 单机 / 本地双人 / 弹性绳（elastic=true）保持原逻辑（netHard=false）。
    this.netHard = false;
    this.netLocalEnd = -1;          // 联机时本地角色所在的绳端（0 = P1, 1 = P2；-1 = 非联机/未知）
  }

  reset(a, b, world) {
    this.tension = 0;
    this.dist = 0;
    this.chainLen = 0;
    this.eDriver = 0;
    this.eHold = 0;
    this._yankedT = 0;
    this.lastElasticF = 0;
    this.alarm = false;
    this.overT = 0;
    this.slipped = false;
    this.path = null;
    this._setAnchors([]);
    this._midsClear = ROPE_CLEAR;
    this.deadlocked = false;
    this.pulling = false;
    this.wrapped = false;
    this.blocked = false;
    this.chainTouch = false;
    this.lastContact = null;
    this.tautNow = false;
    this._pendingDt = 0;
    this._seeded = false;
    this._stepTouched = false;
    this._lastContactCount = 0;
    this.topologyRepairs = 0;
    this.sweepHits = 0;
    this.segmentHits = 0;
    this._rc = null;
    this._acc = 0;
    this._liteTopoAt = 0;
    this._visAlpha = 1;
    this._pa = a || null;
    this._pb = b || null;
    this._leadEnd = -1; this._leadX = 0; this._leadY = 0;
    if (a) a._ropePrev = null;
    if (b) b._ropePrev = null;

    const ax = a ? a.x + a.w / 2 : 0;
    const ay = a ? a.y + a.h * 0.42 : 0;
    const bx = b ? b.x + b.w / 2 : 0;
    const by = b ? b.y + b.h * 0.42 : 0;
    this.nodes = [];
    for (let i = 0; i < this.count; i++) {
      const t = i / (this.count - 1);
      const x = ax + (bx - ax) * t;
      const y = ay + (by - ay) * t;
      this.nodes.push({ x, y, px: x, py: y, vx: 0, vy: 0 });
    }
    if (a && b) {
      const A = { x: ax, y: ay }, B = { x: bx, y: by };
      this.path = [A, B];
      this.dist = this._pathLen(this.path);
      this.chainLen = this._chainLength();
      this._seeded = false;
      if (world) {
        const path = this.route(A, B, world);
        this.path = path;
        this.dist = this._pathLen(path);
        this._seedChainAlong(path, world);
        this._seeded = true;
        this._finalizeState(a, b, world, path);
      }
    }
    this.ready = true;
  }

  // ===================== 基础几何 =====================

  _anchor(p) {
    return { x: p.x + p.w / 2, y: p.y + p.h * 0.42 };
  }

  _pathLen(pts) {
    let L = 0;
    for (let i = 1; i < pts.length; i++) {
      L += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    }
    return L;
  }

  _chainLength() {
    const n = this.nodes;
    let L = 0;
    for (let i = 1; i < n.length; i++) L += Math.hypot(n[i].x - n[i - 1].x, n[i].y - n[i - 1].y);
    return L;
  }

  _chainLengthOf(pts) {
    let L = 0;
    for (let i = 1; i < pts.length; i++) L += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    return L;
  }

  // 线段-盒（Liang–Barsky，严格进入内部才算相交；贴边走不算穿透）
  _segHitsBox(ax, ay, bx, by, x0, y0, x1, y1) {
    if ((ax <= x0 && bx <= x0) || (ax >= x1 && bx >= x1) ||
        (ay <= y0 && by <= y0) || (ay >= y1 && by >= y1)) return false;
    const dx = bx - ax, dy = by - ay;
    let t0 = 0, t1 = 1;
    if (Math.abs(dx) < 1e-9) {
      if (ax <= x0 || ax >= x1) return false;
    } else {
      let a = (x0 - ax) / dx, b = (x1 - ax) / dx;
      if (a > b) { const tmp = a; a = b; b = tmp; }
      if (a > t0) t0 = a;
      if (b < t1) t1 = b;
      if (t0 >= t1) return false;
    }
    if (Math.abs(dy) < 1e-9) {
      if (ay <= y0 || ay >= y1) return false;
    } else {
      let a = (y0 - ay) / dy, b = (y1 - ay) / dy;
      if (a > b) { const tmp = a; a = b; b = tmp; }
      if (a > t0) t0 = a;
      if (b < t1) t1 = b;
      if (t0 >= t1) return false;
    }
    return t1 - t0 > 1e-6 && t0 < 1 && t1 > 0;
  }

  segHitsRect(ax, ay, bx, by, s, pad) {
    return this._segHitsBox(ax, ay, bx, by, s.x - pad, s.y - pad, s.x + s.w + pad, s.y + s.h + pad);
  }

  segClear(ax, ay, bx, by, blocks, pad = ROPE_CLEAR) {
    for (let i = 0; i < blocks.length; i++) {
      if (this.segHitsRect(ax, ay, bx, by, blocks[i], pad)) return false;
    }
    return true;
  }

  _pointBlockedR(x, y, blocks, pad) {
    for (let i = 0; i < blocks.length; i++) {
      const s = blocks[i];
      if (x > s.x - pad && x < s.x + s.w + pad && y > s.y - pad && y < s.y + s.h + pad) return true;
    }
    return false;
  }

  _cross(ax, ay, bx, by, cx, cy) {
    return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  }

  _onSeg(ax, ay, bx, by, px, py) {
    return px >= Math.min(ax, bx) - 1e-9 && px <= Math.max(ax, bx) + 1e-9 &&
           py >= Math.min(ay, by) - 1e-9 && py <= Math.max(ay, by) + 1e-9;
  }

  _segIntersectIncl(ax, ay, bx, by, cx, cy, dx, dy) {
    const d1 = this._cross(ax, ay, bx, by, cx, cy);
    const d2 = this._cross(ax, ay, bx, by, dx, dy);
    const d3 = this._cross(cx, cy, dx, dy, ax, ay);
    const d4 = this._cross(cx, cy, dx, dy, bx, by);
    if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) &&
        ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true;
    if (Math.abs(d1) < 1e-9 && this._onSeg(ax, ay, bx, by, cx, cy)) return true;
    if (Math.abs(d2) < 1e-9 && this._onSeg(ax, ay, bx, by, dx, dy)) return true;
    if (Math.abs(d3) < 1e-9 && this._onSeg(cx, cy, dx, dy, ax, ay)) return true;
    if (Math.abs(d4) < 1e-9 && this._onSeg(cx, cy, dx, dy, bx, by)) return true;
    return false;
  }

  _closestOnSeg(px, py, ax, ay, bx, by) {
    const dx = bx - ax, dy = by - ay;
    const l2 = dx * dx + dy * dy;
    let t = l2 > 1e-12 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0;
    if (t < 0) t = 0; else if (t > 1) t = 1;
    return { x: ax + dx * t, y: ay + dy * t };
  }

  // 两条线段最近点对（不相交时最小值必在某个端点到另一线段）
  _closestSegSeg(ax, ay, bx, by, cx, cy, dx, dy) {
    if (this._segIntersectIncl(ax, ay, bx, by, cx, cy, dx, dy)) {
      return { d2: 0, px: ax, py: ay, qx: ax, qy: ay };
    }
    let best = null;
    const test = (px, py, qx, qy) => {
      const ex = px - qx, ey = py - qy;
      const d2 = ex * ex + ey * ey;
      if (!best || d2 < best.d2) best = { d2, px, py, qx, qy };
    };
    let q = this._closestOnSeg(ax, ay, cx, cy, dx, dy); test(ax, ay, q.x, q.y);
    q = this._closestOnSeg(bx, by, cx, cy, dx, dy); test(bx, by, q.x, q.y);
    q = this._closestOnSeg(cx, cy, ax, ay, bx, by); test(q.x, q.y, cx, cy);
    q = this._closestOnSeg(dx, dy, ax, ay, bx, by); test(q.x, q.y, dx, dy);
    return best;
  }

  // 线段到膨胀矩形的距离与法线（法线由矩形指向线段）；相关时 dist=0
  _segRectDistInfo(ax, ay, bx, by, x0, y0, x1, y1) {
    if (this._segHitsBox(ax, ay, bx, by, x0, y0, x1, y1)) {
      return { dist: 0, nx: 0, ny: 0, px: ax, py: ay, qx: ax, qy: ay };
    }
    const edges = [
      [x0, y0, x1, y0], [x1, y0, x1, y1],
      [x1, y1, x0, y1], [x0, y1, x0, y0]
    ];
    let bestD2 = Infinity, nx = 0, ny = 0, bx0 = 0, by0 = 0, bqx = 0, bqy = 0;
    for (let i = 0; i < 4; i++) {
      const e = edges[i];
      if (this._segIntersectIncl(ax, ay, bx, by, e[0], e[1], e[2], e[3])) {
        return { dist: 0, nx: 0, ny: 0, px: ax, py: ay, qx: ax, qy: ay };
      }
      const c = this._closestSegSeg(ax, ay, bx, by, e[0], e[1], e[2], e[3]);
      if (c.d2 < bestD2) {
        bestD2 = c.d2;
        nx = c.px - c.qx; ny = c.py - c.qy;
        bx0 = c.px; by0 = c.py; bqx = c.qx; bqy = c.qy;
      }
    }
    const dist = Math.sqrt(Math.max(0, bestD2));
    if (dist > 1e-9) { nx /= dist; ny /= dist; } else { nx = 0; ny = 0; }
    return { dist, nx, ny, px: bx0, py: by0, qx: bqx, qy: bqy };
  }

  // 线段对膨胀矩形的 MTV（SAT：矩形两条轴 + 线段法线，取最小平移），
  // 含线段法线轴可让「斜切拐角」沿对角法线退出，避免整段被水平/垂直大幅甩开。
  _segRectMTV(ax, ay, bx, by, s, pad) {
    const x0 = s.x - pad, x1 = s.x + s.w + pad;
    const y0 = s.y - pad, y1 = s.y + s.h + pad;
    const minX = Math.min(ax, bx), maxX = Math.max(ax, bx);
    const minY = Math.min(ay, by), maxY = Math.max(ay, by);
    const out = this._mtv;
    let best = Infinity, mdx = 0, mdy = 0;
    const lx = maxX - x0, rx = x1 - minX;
    if (lx < rx) { best = lx; mdx = -lx; mdy = 0; } else { best = rx; mdx = rx; mdy = 0; }
    const uy = maxY - y0, dyv = y1 - minY;
    if (uy < dyv) { if (uy < best) { best = uy; mdx = 0; mdy = -uy; } }
    else if (dyv < best) { best = dyv; mdx = 0; mdy = dyv; }
    const sx = bx - ax, sy = by - ay;
    const len = Math.hypot(sx, sy);
    if (len > 1e-9) {
      const nx = sy / len, ny = -sx / len;
      const sp = ax * nx + ay * ny;
      const r1 = x0 * nx + y0 * ny, r2 = x1 * nx + y0 * ny;
      const r3 = x1 * nx + y1 * ny, r4 = x0 * nx + y1 * ny;
      const rmin = Math.min(r1, r2, r3, r4), rmax = Math.max(r1, r2, r3, r4);
      if (sp > rmin && sp < rmax) {
        const low = sp - rmin, high = rmax - sp;
        if (low < high) { if (low < best) { best = low; mdx = -nx * low; mdy = -ny * low; } }
        else if (high < best) { best = high; mdx = nx * high; mdy = ny * high; }
      }
    }
    const bl = Math.hypot(mdx, mdy);
    if (bl > 1e-9) {
      const eps = 1e-3;
      mdx += mdx / bl * eps;
      mdy += mdy / bl * eps;
    }
    out.dx = mdx; out.dy = mdy; out.depth = best;
    return out;
  }

  // 线段连续扫掠：线段端点从 (ax,ay)-(bx,by) 线性运动到 (cx,cy)-(dx,dy)，
  // 返回首次接触膨胀矩形的时间 t 与法线。用保守推进（conservative advancement）；
  // 起点已贴边时改用稠密采样，避免沿墙滑动被误判为碰撞。
  _sweepSegRect(ax, ay, bx, by, cx, cy, dx, dy, s, pad) {
    const x0 = s.x - pad, x1 = s.x + s.w + pad;
    const y0 = s.y - pad, y1 = s.y + s.h + pad;
    const mA = Math.hypot(cx - ax, cy - ay);
    const mB = Math.hypot(dx - bx, dy - by);
    const maxDisp = Math.max(mA, mB);
    if (maxDisp < 1e-9) return null;
    const at = (t) => ({
      ax: ax + (cx - ax) * t, ay: ay + (cy - ay) * t,
      bx: bx + (dx - bx) * t, by: by + (dy - by) * t
    });

    const s0 = at(0);
    if (this._segHitsBox(s0.ax, s0.ay, s0.bx, s0.by, x0, y0, x1, y1)) {
      return { hit: true, t: 0, nx: 0, ny: 0 };
    }
    const di0 = this._segRectDistInfo(s0.ax, s0.ay, s0.bx, s0.by, x0, y0, x1, y1);
    if (di0.dist <= 1e-5) {
      // 起点贴着碰撞边界：沿运动方向稠密采样，只有真正进入内部才拦截
      const K = 10;
      let prevT = 0;
      for (let k = 1; k <= K; k++) {
        const t = k / K;
        const p = at(t);
        if (this._segHitsBox(p.ax, p.ay, p.bx, p.by, x0, y0, x1, y1)) {
          let lo = prevT, hi = t;
          for (let b = 0; b < 7; b++) {
            const mid = (lo + hi) * 0.5;
            const m = at(mid);
            if (this._segHitsBox(m.ax, m.ay, m.bx, m.by, x0, y0, x1, y1)) hi = mid; else lo = mid;
          }
          return { hit: true, t: hi, nx: di0.nx, ny: di0.ny };
        }
        prevT = t;
      }
      return null;
    }

    let t = 0;
    let lastNx = di0.nx, lastNy = di0.ny;
    for (let it = 0; it < 48; it++) {
      const p = at(t);
      if (this._segHitsBox(p.ax, p.ay, p.bx, p.by, x0, y0, x1, y1)) {
        return { hit: true, t, nx: lastNx, ny: lastNy };
      }
      const di = this._segRectDistInfo(p.ax, p.ay, p.bx, p.by, x0, y0, x1, y1);
      if (di.dist > 1e-7) { lastNx = di.nx; lastNy = di.ny; }
      const rem = maxDisp * (1 - t);
      if (di.dist > rem + 1e-6) return null;
      if (di.dist <= 1e-7) {
        // 刚好触到边界：若后续并没有进入，就不算碰撞（避免掠角被卡住）
        // 这里保守返回接触，由调用方决定是否回退；起点贴边的处理会在下一子步放行。
        return { hit: true, t, nx: di.nx, ny: di.ny };
      }
      let adv = di.dist / maxDisp;
      if (adv < 1e-5) adv = 1e-5;
      t += adv;
      if (t >= 1 - 1e-9) {
        const e = at(1);
        if (this._segHitsBox(e.ax, e.ay, e.bx, e.by, x0, y0, x1, y1)) {
          return { hit: true, t: 1, nx: lastNx, ny: lastNy };
        }
        return null;
      }
    }
    return null;
  }

  // ===================== 绕行路径与稳定锚点 =====================

  _setAnchors(list) {
    this.anchors = list || [];
    this.lastMids = this.anchors;
  }

  _corner(s, k, pad) {
    const x = (k === 1 || k === 3) ? s.x + s.w + pad : s.x - pad;
    const y = (k >= 2) ? s.y + s.h + pad : s.y - pad;
    return { x, y };
  }

  _matchBlock(blocks, ref) {
    if (!ref) return null;
    for (let i = 0; i < blocks.length; i++) if (blocks[i] === ref) return blocks[i];
    for (let i = 0; i < blocks.length; i++) {
      const b = blocks[i];
      if (Math.abs(b.x - ref.x) < 0.01 && Math.abs(b.y - ref.y) < 0.01 &&
          Math.abs(b.w - ref.w) < 0.01 && Math.abs(b.h - ref.h) < 0.01) return b;
    }
    return null;
  }

  // 刷新锚点（block 还在、角点仍净空；重算坐标），返回仍有效的锚点列表
  _refreshAnchors(blocks, clear) {
    const out = [];
    let changed = false;
    const list = this.anchors || [];
    for (let i = 0; i < list.length; i++) {
      const m = list[i];
      const s = this._matchBlock(blocks, m.block);
      if (!s) { changed = true; continue; }
      const k = m.corner | 0;
      const pad = Number.isFinite(m.pad) ? m.pad : ROPE_PAD;
      const c = this._corner(s, k, pad);
      let inside = false;
      for (let j = 0; j < blocks.length; j++) {
        const o = blocks[j];
        if (o === s) continue;
        if (c.x > o.x - clear && c.x < o.x + o.w + clear &&
            c.y > o.y - clear && c.y < o.y + o.h + clear) { inside = true; break; }
      }
      if (inside) { changed = true; continue; }
      out.push({ x: c.x, y: c.y, block: s, corner: k, pad });
    }
    return { list: out, changed };
  }

  // 可见性图 + Dijkstra（候选拐点带 block/corner 元数据，锚点稳定绑定到平台角）
  buildRoute(a, b, blocks, limit, pad = ROPE_PAD, clear = ROPE_CLEAR) {
    const finite = Number.isFinite(limit);
    const ext = finite ? limit + pad + 1 : 0;
    const minX = Math.min(a.x, b.x) - ext;
    const maxX = Math.max(a.x, b.x) + ext;
    const minY = Math.min(a.y, b.y) - ext;
    const maxY = Math.max(a.y, b.y) + ext;

    const cand = [];
    for (let i = 0; i < blocks.length; i++) {
      const s = blocks[i];
      if (finite &&
          (s.x - pad > maxX || s.x + s.w + pad < minX ||
           s.y - pad > maxY || s.y + s.h + pad < minY)) continue;
      cand.push(s);
    }

    const pts = [{ x: a.x, y: a.y }, { x: b.x, y: b.y }];
    for (let ci = 0; ci < cand.length; ci++) {
      const s = cand[ci];
      for (let k = 0; k < 4; k++) {
        const c = this._corner(s, k, pad);
        let inside = false;
        for (let oi = 0; oi < blocks.length; oi++) {
          const o = blocks[oi];
          if (c.x > o.x - clear && c.x < o.x + o.w + clear &&
              c.y > o.y - clear && c.y < o.y + o.h + clear) { inside = true; break; }
        }
        if (inside) continue;
        if (finite &&
            Math.hypot(c.x - a.x, c.y - a.y) + Math.hypot(c.x - b.x, c.y - b.y) > limit + 1e-6) continue;
        let dup = false;
        for (let i = 2; i < pts.length; i++) {
          if (Math.abs(pts[i].x - c.x) < 0.05 && Math.abs(pts[i].y - c.y) < 0.05) { dup = true; break; }
        }
        if (!dup) pts.push({ x: c.x, y: c.y, block: s, corner: k, pad });
      }
    }

    const n = pts.length;
    if (n <= 2) return null;
    const adj = new Array(n);
    for (let i = 0; i < n; i++) adj[i] = [];
    for (let i = 0; i < n; i++) {
      const p = pts[i];
      for (let j = i + 1; j < n; j++) {
        const q = pts[j];
        if (!this.segClear(p.x, p.y, q.x, q.y, blocks, clear)) continue;
        const d = Math.hypot(q.x - p.x, q.y - p.y);
        adj[i].push({ to: j, d });
        adj[j].push({ to: i, d });
      }
    }

    const dist = new Float64Array(n).fill(Infinity);
    const prev = new Int32Array(n).fill(-1);
    const used = new Uint8Array(n);
    dist[0] = 0;
    for (let k = 0; k < n; k++) {
      let u = -1, du = Infinity;
      for (let i = 0; i < n; i++) {
        if (!used[i] && dist[i] < du) { du = dist[i]; u = i; }
      }
      if (u < 0) break;
      if (u === 1) break;
      used[u] = 1;
      for (let ei = 0; ei < adj[u].length; ei++) {
        const e = adj[u][ei];
        const nd = du + e.d;
        if (nd < dist[e.to]) { dist[e.to] = nd; prev[e.to] = u; }
      }
    }
    if (!isFinite(dist[1])) return null;
    const rev = [];
    for (let cur = 1; cur !== -1; cur = prev[cur]) rev.push(Object.assign({}, pts[cur]));
    rev.reverse();
    return { path: rev, len: dist[1] };
  }

  _pathFree(pts, blocks, clear = ROPE_CLEAR) {
    for (let i = 1; i < pts.length; i++) {
      if (!this.segClear(pts[i - 1].x, pts[i - 1].y, pts[i].x, pts[i].y, blocks, clear)) return false;
    }
    return true;
  }

  pathFree(pts, world) {
    const blocks = (world && world.blocks) || [];
    return this._pathFree(pts, blocks, ROPE_CLEAR);
  }

  // 同一绕行侧内拉直：只删除「跳过它仍然净空」的拐点，绝不换边
  simplifyPath(pts, blocks, clear = ROPE_CLEAR) {
    const cur = [];
    for (let k = 0; k < pts.length; k++) {
      const p = pts[k];
      const l = cur[cur.length - 1];
      if (!l || Math.abs(l.x - p.x) > 1e-4 || Math.abs(l.y - p.y) > 1e-4) cur.push(Object.assign({}, p));
    }
    if (cur.length < 2) {
      return [{ x: pts[0].x, y: pts[0].y }, { x: pts[pts.length - 1].x, y: pts[pts.length - 1].y }];
    }
    // 端点必须是普通点（不带 block 元数据）
    delete cur[0].block; delete cur[0].corner; delete cur[0].pad;
    delete cur[cur.length - 1].block; delete cur[cur.length - 1].corner; delete cur[cur.length - 1].pad;
    let changed = true, guard = 0;
    while (changed && guard++ < 24) {
      changed = false;
      for (let i = 1; i < cur.length - 1; ) {
        if (this.segClear(cur[i - 1].x, cur[i - 1].y, cur[i + 1].x, cur[i + 1].y, blocks, clear)) {
          cur.splice(i, 1);
          changed = true;
        } else i++;
      }
    }
    return cur;
  }

  // 修复旧锚点路径：只把被挡住的段替换成该段最短路，其余锚点保持不动
  repairPath(a, b, blocks, clear = ROPE_CLEAR, anchorList = null) {
    const list = anchorList || this.anchors || [];
    let pts = [{ x: a.x, y: a.y }];
    for (let i = 0; i < list.length; i++) {
      const m = list[i];
      pts.push({ x: m.x, y: m.y, block: m.block, corner: m.corner, pad: m.pad });
    }
    pts.push({ x: b.x, y: b.y });
    const rPad = Math.min(ROPE_PAD, clear + 0.2);
    const rClear = Math.min(ROPE_CLEAR, clear);
    for (let pass = 0; pass < 4; pass++) {
      let changed = false;
      const out = [pts[0]];
      for (let i = 1; i < pts.length; i++) {
        const p = out[out.length - 1], q = pts[i];
        if (this.segClear(p.x, p.y, q.x, q.y, blocks, clear)) {
          out.push(Object.assign({}, q));
          continue;
        }
        const r = this.buildRoute(p, q, blocks, null, rPad, rClear);
        if (!r) return null;
        for (let k = 1; k < r.path.length - 1; k++) out.push(Object.assign({}, r.path[k]));
        out.push(Object.assign({}, q));
        changed = true;
      }
      // 去掉相邻重复点（保留后一个，若后一个带锚点元数据则优先后一个）
      const clean = [out[0]];
      for (let i = 1; i < out.length; i++) {
        const prev = clean[clean.length - 1], q = out[i];
        if (Math.abs(prev.x - q.x) < 1e-4 && Math.abs(prev.y - q.y) < 1e-4) {
          if (q.block || i === out.length - 1) clean[clean.length - 1] = q;
        } else clean.push(q);
      }
      pts = clean;
      if (!changed) break;
    }
    return this._pathFree(pts, blocks, clear) ? pts : null;
  }

  // 无旧锚点时：可见性图求最短路并锁定拐点
  _freshRoute(a, b, world, blocks) {
    const nearLimit = (this.maxLen || 124) + 40;
    let best = this.buildRoute(a, b, blocks, nearLimit);
    if (!best || best.len > nearLimit + 1e-6) {
      const full = this.buildRoute(a, b, blocks, null);
      if (full) best = full;
    }
    let clearUsed = ROPE_CLEAR;
    if (!best) {
      best = this.buildRoute(a, b, blocks, null, 1.2, 1.2);
      clearUsed = 1.2;
    }
    const direct = [{ x: a.x, y: a.y }, { x: b.x, y: b.y }];
    if (!best) {
      this._setAnchors([]);
      this._midsClear = ROPE_CLEAR;
      return direct;
    }
    const simp = this.simplifyPath(best.path, blocks, clearUsed);
    this._midsClear = clearUsed;
    this._setAnchors(simp.slice(1, -1));
    return simp;
  }

  route(a, b, world) {
    if (!world) {
      this._setAnchors([]);
      this._midsClear = ROPE_CLEAR;
      this._rc = null;
      return [{ x: a.x, y: a.y }, { x: b.x, y: b.y }];
    }
    const blocks = world.blocks || [];
    // 缓存：applyForces / enforce / updateVisual 会用几乎相同的端点反复调用 route；
    // 端点量化（单机/弹性 0.25px；联机轻量链 1px，视觉无感）+ blocks 数组引用都没变时直接复用上次结果（锚点状态保持不变），
    // 不再每帧/每子步全量重算绕行路径。
    const q = (this.netHard && !this.elastic) ? 1 : 4;
    const rax = Math.round(a.x * q), ray = Math.round(a.y * q);
    const rbx = Math.round(b.x * q), rby = Math.round(b.y * q);
    const rc = this._rc;
    if (rc && rc.blocks === blocks && rc.ax === rax && rc.ay === ray && rc.bx === rbx && rc.by === rby) return rc.path;
    const path = this._computeRoute(a, b, world, blocks);
    this._rc = { blocks, ax: rax, ay: ray, bx: rbx, by: rby, path };
    return path;
  }

  _computeRoute(a, b, world, blocks) {
    const direct = [{ x: a.x, y: a.y }, { x: b.x, y: b.y }];
    const directClear = this.segClear(a.x, a.y, b.x, b.y, blocks, ROPE_CLEAR);
    if (directClear) {
      // 两端真正绕开了平台边缘：直线已无障碍，解除全部锚点（只在此时换边/解挂）
      this._setAnchors([]);
      this._midsClear = ROPE_CLEAR;
      return direct;
    }
    // 联机普通绳（轻量链）：绕行路径走便宜版，不做可见性图 + Dijkstra（联机绕行时实测是绳物理的最大开销）
    if (this.netHard && !this.elastic) return this._computeRouteLite(a, b, world, blocks, direct);
    let clear = this._midsClear || ROPE_CLEAR;
    if (clear < 1.2) clear = ROPE_CLEAR;

    if (this.anchors && this.anchors.length) {
      const ref = this._refreshAnchors(blocks, clear);
      if (ref.list.length) {
        const keep = [direct[0]];
        for (let i = 0; i < ref.list.length; i++) keep.push(ref.list[i]);
        keep.push(direct[1]);
        if (this._pathFree(keep, blocks, clear)) {
          const simp = this.simplifyPath(keep, blocks, clear);
          this._setAnchors(simp.slice(1, -1));
          return simp;
        }
        const rep = this.repairPath(a, b, blocks, clear, ref.list);
        if (rep) {
          const simp = this.simplifyPath(rep, blocks, clear);
          this._setAnchors(simp.slice(1, -1));
          return simp;
        }
      }
    }
    return this._freshRoute(a, b, world, blocks);
  }

  // 联机普通绳（轻量链）专用绕行：只要「贴着挡路平台拐角、长度接近真实」的近似路径。
  //  · 已有拐点仍净空：直接沿用（不跑 simplifyPath，拐点保持稳定、不因拉直来回增减导致反复重建）；
  //  · 否则用贪心拐角绕行（最多 3 跳，每跳在挡路平台的 4 个净空角里挑绕行最短的）；
  //  · 贪心失败才落到完整可见性图，且 300ms 节流；节流窗口内沿用上一条绕行路径的形状（只换两端）。
  // 硬上限/张力/挂绕判定只依赖路径长度与锚点，误差最多一个平台拐角，换来联机时绳物理开销大幅下降。
  _computeRouteLite(a, b, world, blocks, direct) {
    const clear = (this._midsClear && this._midsClear >= 1.2) ? this._midsClear : ROPE_CLEAR;
    if (this.anchors && this.anchors.length) {
      const ref = this._refreshAnchors(blocks, clear);
      if (ref.list.length) {
        const keep = [direct[0]];
        for (let i = 0; i < ref.list.length; i++) keep.push(ref.list[i]);
        keep.push(direct[1]);
        if (this._pathFree(keep, blocks, clear)) {
          this._setAnchors(ref.list);
          return keep;
        }
      }
    }
    const detour = this._liteDetour(a, b, blocks, direct);
    if (detour) {
      this._midsClear = ROPE_CLEAR;
      this._setAnchors(detour.slice(1, -1));
      return detour;
    }
    const now = (typeof performance !== 'undefined' && performance && performance.now)
      ? performance.now() : Date.now();
    const last = Number.isFinite(this._liteRouteAt) ? this._liteRouteAt : -1e9;
    const prev = this.path;
    if (prev && prev.length > 2 && now - last < 300) {
      // 节流窗口：沿用上一条绕行路径的拐点，只把两端换成当前端点
      const out = [direct[0]];
      for (let i = 1; i < prev.length - 1; i++) out.push(prev[i]);
      out.push(direct[1]);
      this._setAnchors(out.slice(1, -1));
      return out;
    }
    this._liteRouteAt = now;
    return this._freshRoute(a, b, world, blocks);
  }

  // 贪心拐角绕行（轻量链专用）：每跳只看挡在当前段上的平台，挑一个净空且绕行最短的角，
  // 最多 3 跳；找不到净空角就返回 null 交给完整重建。
  _liteDetour(a, b, blocks, direct) {
    const out = [direct[0]];
    let cx = a.x, cy = a.y;
    const bx = b.x, by = b.y;
    for (let hop = 0; hop < 3; hop++) {
      if (this.segClear(cx, cy, bx, by, blocks, ROPE_CLEAR)) {
        if (out.length < 2) return null;
        out.push({ x: bx, y: by });
        return out;
      }
      let best = null, bestScore = Infinity;
      for (let i = 0; i < blocks.length; i++) {
        const s = blocks[i];
        if (!this.segHitsRect(cx, cy, bx, by, s, ROPE_CLEAR)) continue;
        for (let k = 0; k < 4; k++) {
          const c = this._corner(s, k, ROPE_PAD);
          let inside = false;
          for (let j = 0; j < blocks.length; j++) {
            const o = blocks[j];
            if (o === s) continue;
            if (c.x > o.x - ROPE_CLEAR && c.x < o.x + o.w + ROPE_CLEAR &&
                c.y > o.y - ROPE_CLEAR && c.y < o.y + o.h + ROPE_CLEAR) { inside = true; break; }
          }
          if (inside) continue;
          if (!this.segClear(cx, cy, c.x, c.y, blocks, ROPE_CLEAR)) continue;
          const straight = this.segClear(c.x, c.y, bx, by, blocks, ROPE_CLEAR);
          const score = Math.hypot(c.x - cx, c.y - cy) + Math.hypot(bx - c.x, by - c.y) + (straight ? 0 : 20);
          if (score < bestScore) { bestScore = score; best = { x: c.x, y: c.y, block: s, corner: k, pad: ROPE_PAD, straight }; }
        }
      }
      if (!best) return null;
      if (Math.hypot(best.x - cx, best.y - cy) < 0.5) return null;
      out.push({ x: best.x, y: best.y, block: best.block, corner: best.corner, pad: best.pad });
      cx = best.x; cy = best.y;
      if (best.straight) { out.push({ x: bx, y: by }); return out; }
    }
    return null;
  }

  // 兼容旧接口：现在物理绳形由质点链决定，不再靠 drapeRoute 覆盖
  drapeRoute(a, b, world) {
    return this.route(a, b, world);
  }

  // ===================== 玩家硬上限与扫掠 =====================

  _prevValid(prev, body, world) {
    if (!prev) return false;
    if (!Number.isFinite(prev.x) || !Number.isFinite(prev.y) || !Number.isFinite(prev.h)) return false;
    return world.rectFree(prev.x, prev.y, body.w, prev.h);
  }

  _bodyStep(body, tx, ty, th, world) {
    const w = body.w;
    if (world.rectFree(tx, ty, w, th)) { body.x = tx; body.y = ty; body.h = th; return true; }
    let ok = true;
    if (tx !== body.x) {
      if (world.rectFree(tx, body.y, w, th)) body.x = tx;
      else {
        ok = false;
        if (tx > body.x) body.vx = Math.min(0, body.vx || 0);
        else body.vx = Math.max(0, body.vx || 0);
      }
    }
    if (ty !== body.y) {
      if (world.rectFree(body.x, ty, w, th)) body.y = ty;
      else {
        ok = false;
        if (ty > body.y) body.vy = Math.min(0, body.vy || 0);
        else body.vy = Math.max(0, body.vy || 0);
      }
    }
    if (world.rectFree(body.x, body.y, w, th)) body.h = th;
    return ok;
  }

  // 沿路径端切线把身体往绳内拉（≤0.8px 微步、分轴贴墙滑动）；返回实际移动量
  _pullBody(body, route, end, dist, world) {
    if (dist <= 0) return 0;
    const n = route.length;
    if (n < 2) return 0;
    const p = end === 0 ? route[0] : route[n - 1];
    const q = end === 0 ? route[1] : route[n - 2];
    let dx = q.x - p.x, dy = q.y - p.y;
    const l = Math.hypot(dx, dy);
    if (l < 1e-6) return 0;
    dx /= l; dy /= l;
    const steps = Math.max(1, Math.ceil(dist / 0.8));
    const sx = dx * dist / steps, sy = dy * dist / steps;
    const w = body.w, h = body.h;
    let moved = 0;
    for (let i = 0; i < steps; i++) {
      if (world.rectFree(body.x + sx, body.y + sy, w, h)) {
        body.x += sx; body.y += sy; moved += dist / steps;
      } else if (Math.abs(sx) > 1e-6 && world.rectFree(body.x + sx, body.y, w, h)) {
        body.x += sx; moved += Math.abs(sx);
      } else if (Math.abs(sy) > 1e-6 && world.rectFree(body.x, body.y + sy, w, h)) {
        body.y += sy; moved += Math.abs(sy);
      } else break;
    }
    return moved;
  }

  // 取消端点沿绳方向「往外」的速度分量（t 指向路径内部，v·t < 0 为往外拉）
  _cancelOutward(body, route, end) {
    const n = route.length;
    if (n < 2) return;
    const p = end === 0 ? route[0] : route[n - 1];
    const q = end === 0 ? route[1] : route[n - 2];
    let tx = q.x - p.x, ty = q.y - p.y;
    const l = Math.hypot(tx, ty) || 1;
    tx /= l; ty /= l;
    const v = body.vx * tx + body.vy * ty;
    if (v < 0) { body.vx -= tx * v; body.vy -= ty * v; }
  }

  // 折线硬上限位置约束。moveA/moveB 控制哪一端允许被拉回。
  // slack：联机普通绳专用的「非本地造成」的既有超额（远端快照前移带来的部分），硬上限按 maxLen + slack 判定，
  // 本地原地不动时不会因为对端快照变化被拉向对方；单机/弹性绳不传（0）= 原行为。
  _enforceAt(a, b, world, moveA = true, moveB = true, slack = 0) {
    const lite = this.netHard && !this.elastic;
    const maxLen = this.maxLen + (slack > 0 ? slack : 0);
    const eps = 0.02;
    // 联机：对端端用预测端点（真实锚点 + lead 偏移）算硬上限长度，避免本地被滞后的对端画面
    // 提前卡在最大绳长上（本地拽不动 → 对端收不到拖拽速度 → 一停一走）。显示路径/绳长仍按真实锚点
    const leadOn = this._leadStraight(a, b, world);
    const mkRoute = () => {
      const A = this._anchor(a), B = this._anchor(b);
      if (!leadOn) return this.route(A, B, world);
      if (this._leadEnd === 0) { A.x += this._leadX; A.y += this._leadY; }
      else { B.x += this._leadX; B.y += this._leadY; }
      return [A, B];
    };
    const store = (r, l) => {
      if (leadOn) {
        const dp = this.route(this._anchor(a), this._anchor(b), world);
        this.path = dp;
        this.dist = this._pathLen(dp);
      } else {
        this.path = r;
        this.dist = l;
      }
      return leadOn ? this.path : r;
    };
    let route = mkRoute();
    let L = this._pathLen(route);
    if (L <= maxLen + eps) {
      const cr = store(route, L);
      this.deadlocked = false;
      if (L > maxLen - 0.6) {
        if (moveA) this._cancelOutward(a, cr, 0);
        if (moveB) this._cancelOutward(b, cr, 1);
      }
      return false;
    }
    for (let iter = 0; iter < (lite ? 5 : 16); iter++) {
      if (L <= maxLen + eps) break;
      const before = L;
      if (moveA && moveB) {
        this._pullBody(a, route, 0, (L - maxLen) * 0.5 + 0.02, world);
        route = mkRoute();
        L = this._pathLen(route);
        if (L - maxLen > eps) {
          this._pullBody(b, route, 1, (L - maxLen) + 0.02, world);
          route = mkRoute();
          L = this._pathLen(route);
        }
      } else if (moveA) {
        this._pullBody(a, route, 0, (L - maxLen) + 0.02, world);
        route = mkRoute();
        L = this._pathLen(route);
      } else if (moveB) {
        this._pullBody(b, route, 1, (L - maxLen) + 0.02, world);
        route = mkRoute();
        L = this._pathLen(route);
      } else break;
      if (before - L < 1e-3) break;
    }
    const dead = L > maxLen + 0.05;
    const cr = store(route, L);
    this.deadlocked = dead;
    if (L > maxLen - 0.6) {
      if (moveA) this._cancelOutward(a, cr, 0);
      if (moveB) this._cancelOutward(b, cr, 1);
    }
    return dead;
  }

  // ===================== 质点链动力学 =====================

  _minThickness(world) {
    const blocks = (world && world.blocks) || [];
    if (blocks === this._minTBlocks) return this._minTVal;   // 同一份 blocks 直接复用（闸门/升降台变化才重建数组）
    let t = Infinity;
    for (let i = 0; i < blocks.length; i++) {
      const s = blocks[i];
      if (s.w > 0 && s.w < t) t = s.w;
      if (s.h > 0 && s.h < t) t = s.h;
    }
    const v = isFinite(t) && t > 0 ? t : 14;
    this._minTBlocks = blocks;
    this._minTVal = v;
    return v;
  }

  // 单子步节点/端点位移上限：严格小于最小平台厚度 T（14px）
  _playerStepLimit(world) {
    const T = this._minThickness(world);
    return Math.max(0.2, Math.min(0.9, T * 0.25));
  }

  _nodeStepLimit(world) {
    const T = this._minThickness(world);
    return Math.max(0.2, Math.min(2.2, T * 0.35, this.segLen * 0.75));
  }

  _takeDt(fallback) {
    let dt = this._pendingDt;
    this._pendingDt = 0;
    if (!(dt > 0) || !isFinite(dt)) dt = fallback;
    if (!(dt > 0) || !isFinite(dt)) dt = 1 / 120;
    return Math.min(dt, 0.1);
  }

  // 把质点沿路径折线摆放：路径每个拐点都放一个节点（保证拐点处由节点真实折弯，
  // 不会出现跨拐点弦切进平台），其余节点按各段长度比例分配到各条直边上。
  // 摆放后整条折线长度 = 路径长度（≤ maxLen），且每段都落在净空路径上。
  _placeChainOnPath(path) {
    const N = this.count, nodes = this.nodes, last = N - 1;
    const segs = path.length - 1;
    const lens = new Array(segs);
    let total = 0;
    for (let i = 0; i < segs; i++) {
      lens[i] = Math.hypot(path[i + 1].x - path[i].x, path[i + 1].y - path[i].y);
      total += lens[i];
    }
    if (total < 1e-6) {
      for (let i = 0; i < N; i++) {
        nodes[i].x = path[0].x; nodes[i].y = path[0].y;
      }
      return;
    }
    if (segs <= last) {
      const alloc = new Array(segs);
      for (let j = 0; j < segs; j++) alloc[j] = 1;
      let extra = last - segs;
      for (let e = 0; e < extra; e++) {
        let bi = 0, bv = -1;
        for (let j = 0; j < segs; j++) {
          const sc = lens[j] / alloc[j];
          if (sc > bv) { bv = sc; bi = j; }
        }
        alloc[bi]++;
      }
      nodes[0].x = path[0].x; nodes[0].y = path[0].y;
      let idx = 0;
      for (let j = 0; j < segs; j++) {
        const p = path[j], q = path[j + 1], m = alloc[j];
        for (let t = 1; t <= m; t++) {
          idx++;
          const u = t / m;
          nodes[idx].x = p.x + (q.x - p.x) * u;
          nodes[idx].y = p.y + (q.y - p.y) * u;
        }
      }
      return;
    }
    // 拐点比节点还多（极罕见）：退回按弧长均匀铺点
    let seg = 0, acc = 0;
    for (let i = 0; i < N; i++) {
      const target = total * i / last;
      while (seg < segs - 1 && target > acc + lens[seg]) { acc += lens[seg]; seg++; }
      const t = lens[seg] > 1e-9 ? Math.max(0, Math.min(1, (target - acc) / lens[seg])) : 0;
      const p = path[seg], q = path[seg + 1];
      nodes[i].x = p.x + (q.x - p.x) * t;
      nodes[i].y = p.y + (q.y - p.y) * t;
    }
  }

  _seedChainAlong(path, world) {
    const N = this.count;
    const nodes = this.nodes;
    this._placeChainOnPath(path);
    for (let i = 0; i < N; i++) {
      nodes[i].px = nodes[i].x;
      nodes[i].py = nodes[i].y;
      nodes[i].vx = 0; nodes[i].vy = 0;
    }
    // 路径点本身已留出 ROPE_CLEAR(2.7) > 绳体半径 2.5 的净空；
    // 若节点恰落在外扩边界附近，再做一次静态碰撞锁定兜底。
    if (world) this._collisionLock(world, ROPE_BODY_R, false);
    this.chainLen = this._chainLength();
  }

  _solveDistances(order, soft, hardOnly) {
    const nodes = this.nodes, N = this.count, last = N - 1;
    const d0 = this.segLen, dMax = this.segMax;
    const start = order > 0 ? 0 : last - 1;
    const end = order > 0 ? last : -1;
    const inc = order > 0 ? 1 : -1;
    const eps = 1e-9;
    for (let i = start; i !== end; i += inc) {
      const p = nodes[i], q = nodes[i + 1];
      let dx = q.x - p.x, dy = q.y - p.y;
      let d = Math.hypot(dx, dy);
      if (d < eps) { dx = 1; dy = 0; d = eps; }
      let target;
      if (hardOnly) {
        if (d <= dMax + 1e-9) continue;
        target = dMax;
      } else {
        if (d > dMax) target = dMax;
        else if (d > d0) target = d - (d - d0) * soft;
        else continue;   // 压缩不推开：绳段只能拉不能顶，多余的链长交给重力自然下垂（不再折叠堆成一团）
        if (target < 0) target = 0;
        if (target > dMax) target = dMax;
      }
      const wp = (i === 0) ? 0 : 1;
      const wq = (i + 1 === last) ? 0 : 1;
      const ws = wp + wq;
      if (ws === 0) continue;
      const diff = (d - target) / d;
      if (wp) { p.x += dx * diff * (wp / ws); p.y += dy * diff * (wp / ws); }
      if (wq) { q.x -= dx * diff * (wq / ws); q.y -= dy * diff * (wq / ws); }
    }
  }

  _solveHardMax() {
    const nodes = this.nodes, last = this.count - 1;
    const dMax = this.segMax;
    let changed = false;
    for (let pass = 0; pass < 2; pass++) {
      const rev = pass === 1;
      for (let k = 0; k < last; k++) {
        const i = rev ? last - 1 - k : k;
        const p = nodes[i], q = nodes[i + 1];
        let dx = q.x - p.x, dy = q.y - p.y;
        let d = Math.hypot(dx, dy);
        if (d <= dMax + 1e-9) continue;
        if (d < 1e-9) { dx = 1; dy = 0; d = 1e-9; }
        const wp = (i === 0) ? 0 : 1;
        const wq = (i + 1 === last) ? 0 : 1;
        const ws = wp + wq;
        if (ws === 0) continue;
        const diff = (d - dMax) / d;
        if (wp) { p.x += dx * diff * (wp / ws); p.y += dy * diff * (wp / ws); }
        if (wq) { q.x -= dx * diff * (wq / ws); q.y -= dy * diff * (wq / ws); }
        changed = true;
      }
    }
    return changed;
  }

  _collideNodes(world, R) {
    const nodes = this.nodes, last = this.count - 1;
    const blocks = (world && world.blocks) || [];
    const passes = (this.netHard && !this.elastic) ? 1 : 2;   // 联机普通绳（轻量链）只推 1 遍，减少迭代
    let changed = false;
    for (let i = 1; i < last; i++) {
      const p = nodes[i];
      for (let pass = 0; pass < passes; pass++) {
        let moved = false;
        for (let bi = 0; bi < blocks.length; bi++) {
          const s = blocks[bi];
          const x0 = s.x - R, x1 = s.x + s.w + R;
          const y0 = s.y - R, y1 = s.y + s.h + R;
          if (p.x > x0 + 1e-9 && p.x < x1 - 1e-9 && p.y > y0 + 1e-9 && p.y < y1 - 1e-9) {
            const dl = p.x - x0, dr = x1 - p.x, du = p.y - y0, dd = y1 - p.y;
            const m = Math.min(dl, dr, du, dd);
            if (m === dl) p.x = x0;
            else if (m === dr) p.x = x1;
            else if (m === du) p.y = y0;
            else p.y = y1;
            changed = true; moved = true;
            this._lastContactCount++;
            this._stepTouched = true;
            const lc = this._lc;
            lc.x = p.x; lc.y = p.y; lc.block = s; lc.nx = 0; lc.ny = 0;
            this.lastContact = lc;
          }
        }
        if (!moved) break;
      }
    }
    if (this._collideBodies(R)) changed = true;
    return changed;
  }

  // 绳链与角色身体的软碰撞（只取中段节点，避开两端手部锚点附近）：
  // 两人靠近/交叠时绳子从身体外侧滑开或自然垂在脚下，不会穿进角色身体里
  _collideBodies(R) {
    const a = this._pa, b = this._pb;
    if (!a && !b) return false;
    const nodes = this.nodes, last = this.count - 1;
    if (last < 6) return false;
    let changed = false;
    for (let bi = 0; bi < 2; bi++) {
      const s = bi === 0 ? a : b;
      if (!s) continue;
      const x0 = s.x - R, x1 = s.x + s.w + R, y0 = s.y - R, y1 = s.y + s.h + R;
      for (let i = 2; i <= last - 2; i++) {
        const p = nodes[i];
        if (p.x <= x0 + 1e-9 || p.x >= x1 - 1e-9 || p.y <= y0 + 1e-9 || p.y >= y1 - 1e-9) continue;
        const dl = p.x - x0, dr = x1 - p.x, du = p.y - y0, dd = y1 - p.y;
        const m = Math.min(dl, dr, du, dd);
        if (m === dl) p.x = x0;
        else if (m === dr) p.x = x1;
        else if (m === du) p.y = y0;
        else p.y = y1;
        changed = true;
      }
    }
    return changed;
  }

  _collideSegments(world, R) {
    const nodes = this.nodes, last = this.count - 1;
    const blocks = (world && world.blocks) || [];
    const passes = (this.netHard && !this.elastic) ? 1 : 2;   // 轻量链 1 遍
    let changed = false;
    for (let pass = 0; pass < passes; pass++) {
      let passChanged = false;
      for (let i = 0; i < last; i++) {
        const p = nodes[i], q = nodes[i + 1];
        for (let bi = 0; bi < blocks.length; bi++) {
          const s = blocks[bi];
          const x0 = s.x - R, x1 = s.x + s.w + R;
          const y0 = s.y - R, y1 = s.y + s.h + R;
          const minX = Math.min(p.x, q.x), maxX = Math.max(p.x, q.x);
          const minY = Math.min(p.y, q.y), maxY = Math.max(p.y, q.y);
          if (maxX <= x0 + 1e-9 || minX >= x1 - 1e-9 || maxY <= y0 + 1e-9 || minY >= y1 - 1e-9) continue;
          if (!this.segHitsRect(p.x, p.y, q.x, q.y, s, R)) continue;
          const mtv = this._segRectMTV(p.x, p.y, q.x, q.y, s, R);
          const mdx = mtv.dx, mdy = mtv.dy;
          const wp = (i === 0) ? 0 : 1;
          const wq = (i + 1 === last) ? 0 : 1;
          const ws = wp + wq;
          if (ws === 0) { this._lastContactCount++; continue; }
          if (wp) { p.x += mdx * (wp / ws); p.y += mdy * (wp / ws); }
          if (wq) { q.x += mdx * (wq / ws); q.y += mdy * (wq / ws); }
          changed = true; passChanged = true;
          this.segmentHits++;
          this._lastContactCount++;
          this._stepTouched = true;
          const lnx = Math.hypot(mdx, mdy);
          const lc = this._lc;
          lc.x = (p.x + q.x) / 2; lc.y = (p.y + q.y) / 2; lc.block = s;
          lc.nx = lnx > 1e-9 ? mdx / lnx : 0; lc.ny = lnx > 1e-9 ? mdy / lnx : 0;
          this.lastContact = lc;
        }
      }
      if (!passChanged) break;
    }
    return changed;
  }

  // 碰撞锁定：反复「推节点/推线段」直至两者同时满足、不再移动。
  // 注意：最大长度是作用在「碰撞后折线总长」上的约束，由 _repairHardCap 负责；
  // 这里不再做逐段硬夹紧，避免在平台拐点处「推出去↔夹回来」死循环。
  _collisionLock(world, R, hard) {
    let any = false;
    const maxK = (this.netHard && !this.elastic) ? 2 : 24;   // 轻量链最多 2 轮，限制单步迭代量
    for (let k = 0; k < maxK; k++) {
      let changed = false;
      if (this._collideNodes(world, R)) changed = true;
      if (this._collideSegments(world, R)) changed = true;
      if (changed) any = true;
      else break;
    }
    return any;
  }

  // 硬上限残差（段长 / 折线总长）：复用结果对象，避免每次新建
  _hardCapExcess() {
    const nodes = this.nodes, last = this.count - 1, dMax = this.segMax;
    let total = 0, mx = 0;
    for (let i = 0; i < last; i++) {
      const d = Math.hypot(nodes[i + 1].x - nodes[i].x, nodes[i + 1].y - nodes[i].y);
      total += d;
      if (d > mx) mx = d;
    }
    const ex = this._ex;
    ex.chain = total - this.maxLen;
    ex.seg = mx - dMax;
    return ex;
  }

  // 硬上限最终兜底：若碰撞后质点链折线总长超过 maxLen，
  // 立即沿当前「稳定锚点路径」（路径折线总长 ≤ maxLen 且带净空）重新落链：
  // 拐点处放节点、其余节点按边长比例分配，再锁定碰撞。只改位置，不改 px/py。
  _repairHardCap(world) {
    const lite = this.netHard && !this.elastic;
    let ex = this._hardCapExcess();
    // 轻量链（联机普通绳）只在总长明显超出时兜底重铺，避免为 0.005px 残差每步重算碰撞锁
    if (ex.chain <= (lite ? 2.5 : 0.005)) return false;
    const path = this.path;
    if (!path || path.length < 2) return false;
    const pl = this._pathLen(path);
    if (pl > this.maxLen + 0.05) return false;
    this._placeChainOnPath(path);
    this._collisionLock(world, ROPE_BODY_R, false);
    this.chainLen = this._chainLength();
    ex = this._hardCapExcess();
    this._lastRepairResidual = Math.max(0, ex.chain);
    return true;
  }

  // 一次质点链子步求解（已积分/端点已移动后调用）
  _solveChain(world, R) {
    const iters = (this.netHard && !this.elastic) ? 2 : ROPE_PBD_ITERS;   // 轻量链 2 轮 PBD
    for (let iter = 0; iter < iters; iter++) {
      this._solveDistances((iter & 1) ? -1 : 1, ROPE_SOFT, false);
      this._collideNodes(world, R);
      this._collideSegments(world, R);
    }
    this._collisionLock(world, R, true);
  }

  // 连续碰撞：检查每个线段从上一位置到当前位置的扫掠路径，
  // 若扫掠穿过膨胀矩形但终点在外部（拐角切角），把自由节点拉回接触时刻位置
  _resolveSweeps(world, R) {
    const blocks = (world && world.blocks) || [];
    const nodes = this.nodes, last = this.count - 1;
    for (let pass = 0; pass < 3; pass++) {
      let changed = false;
      for (let i = 0; i < last; i++) {
        const p = nodes[i], q = nodes[i + 1];
        for (let bi = 0; bi < blocks.length; bi++) {
          const s = blocks[bi];
          // 静态求解后终点若仍相交，交给静态碰撞（这里只处理「扫过但终点在外」）
          if (this.segHitsRect(p.x, p.y, q.x, q.y, s, R)) continue;
          const x0 = s.x - R, x1 = s.x + s.w + R, y0 = s.y - R, y1 = s.y + s.h + R;
          const minX = Math.min(p.px, q.px, p.x, q.x), maxX = Math.max(p.px, q.px, p.x, q.x);
          const minY = Math.min(p.py, q.py, p.y, q.y), maxY = Math.max(p.py, q.py, p.y, q.y);
          if (maxX < x0 - 1e-6 || minX > x1 + 1e-6 || maxY < y0 - 1e-6 || minY > y1 + 1e-6) continue;
          const sw = this._sweepSegRect(p.px, p.py, q.px, q.py, p.x, p.y, q.x, q.y, s, R);
          if (!sw || !sw.hit) continue;
          if (sw.t >= 1 - 1e-5) continue;
          const tt = Math.max(0, Math.min(1, sw.t - 1e-4));
          let moved = false;
          if (i > 0) {
            const nx = p.px + (p.x - p.px) * tt, ny = p.py + (p.y - p.py) * tt;
            if (Math.hypot(nx - p.x, ny - p.y) > 1e-5) { p.x = nx; p.y = ny; moved = true; }
          }
          if (i + 1 < last) {
            const nx = q.px + (q.x - q.px) * tt, ny = q.py + (q.y - q.py) * tt;
            if (Math.hypot(nx - q.x, ny - q.y) > 1e-5) { q.x = nx; q.y = ny; moved = true; }
          }
          if (moved) {
            changed = true;
            this.sweepHits++;
            this._lastContactCount++;
            this._stepTouched = true;
            this.lastContact = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2, block: s, nx: sw.nx || 0, ny: sw.ny || 0 };
          }
        }
      }
      if (!changed) break;
      for (let k = 0; k < 3; k++) {
        this._solveDistances(1, ROPE_SOFT, false);
        this._collideNodes(world, R);
        this._collideSegments(world, R);
      }
      this._collisionLock(world, R, true);
    }
  }

  // 一次链子步：积分自由节点 → 固定端点 → PBD 距离/碰撞 → 扫掠走廊校验
  _stepChainOnce(h, axIn, ayIn, bxIn, byIn, world) {
    const nodes = this.nodes, N = this.count, last = N - 1;
    const R = ROPE_BODY_R;
    const lite = this.netHard && !this.elastic;
    for (let i = 0; i < N; i++) { nodes[i].px = nodes[i].x; nodes[i].py = nodes[i].y; }

    if (h > 1e-7) {
      const ax = this._ax, ay = this._ay;
      for (let i = 0; i < N; i++) { ax[i] = 0; ay[i] = 0; }
      // 段轴向弹簧（只在拉伸时拉）+ 阻尼
      for (let i = 0; i < last; i++) {
        const p = nodes[i], q = nodes[i + 1];
        const dx = q.x - p.x, dy = q.y - p.y;
        const d = Math.hypot(dx, dy);
        if (d <= this.segLen || d < 1e-9) continue;
        const ux = dx / d, uy = dy / d;
        const dv = (q.vx - p.vx) * ux + (q.vy - p.vy) * uy;
        let f = ROPE_STRETCH_K * (d - this.segLen) + ROPE_STRETCH_C * dv;
        if (f < 0) f = 0; else if (f > ROPE_STRETCH_FMAX) f = ROPE_STRETCH_FMAX;
        if (i > 0) { ax[i] += ux * f; ay[i] += uy * f; }
        if (i + 1 < last) { ax[i + 1] -= ux * f; ay[i + 1] -= uy * f; }
      }
      const damp = Math.exp(-ROPE_DAMP * h);
      const maxDisp = this._nodeStepLimit(world) * (lite ? 2 : 1);   // 轻量链步长 1/30s：单步位移上限同比放宽，速度观感不变
      for (let i = 1; i < last; i++) {
        const p = nodes[i];
        p.vx = p.vx * damp + ax[i] * h;
        p.vy = p.vy * damp + (ROPE_GRAVITY + ay[i]) * h;
        let dx = p.vx * h, dy = p.vy * h;
        const dl = Math.hypot(dx, dy);
        if (dl > maxDisp) {
          const sc = maxDisp / dl;
          dx *= sc; dy *= sc;
          p.vx = dx / h; p.vy = dy / h;
        }
        p.x += dx; p.y += dy;
      }
    }

    // 端点固定在角色锚点
    nodes[0].x = axIn; nodes[0].y = ayIn;
    nodes[last].x = bxIn; nodes[last].y = byIn;

    this._solveChain(world, R);
    if (!lite) this._resolveSweeps(world, R);   // 轻量链跳过连续扫掠（视觉/粗略碰撞已够，省下大头迭代）
    // 有界逐段硬上限松弛（只做几轮，末轮以碰撞收尾，保证无穿透；总长由 _repairHardCap 兜底）
    const rounds = lite ? 1 : 4;
    for (let r = 0; r < rounds; r++) {
      const clamped = this._solveHardMax();
      const c1 = this._collideNodes(world, R);
      const c2 = this._collideSegments(world, R);
      if (!clamped && !c1 && !c2) break;
    }
    this._repairHardCap(world);

    if (h > 1e-7) {
      const maxDisp = this._nodeStepLimit(world) * (lite ? 2 : 1);
      const VMAX = 1400;                 // 速度重算的绝对上限：h 很小时位置噪声不再被放大成高速抖动
      for (let i = 0; i < N; i++) {
        const p = nodes[i];
        p.vx = (p.x - p.px) / h;
        p.vy = (p.y - p.py) / h;
        if (i > 0 && i < last) {
          const dl = Math.hypot(p.vx, p.vy) * h;
          if (dl > maxDisp) {
            const sc = maxDisp / dl;
            p.vx *= sc; p.vy *= sc;
          }
        }
        const sp = Math.hypot(p.vx, p.vy);
        if (sp > VMAX) { const sc = VMAX / sp; p.vx *= sc; p.vy *= sc; }
      }
    } else {
      for (let i = 0; i < N; i++) { nodes[i].vx = 0; nodes[i].vy = 0; }
    }
    this.chainLen = this._chainLength();
  }

  // 把链端点从旧锚点推进到新锚点并推进质点链：固定时间步 + 子步。
  // 完整物理：本征积分步长恒为 1/120s（累积器取整），不随帧率/子步切分漂移；
  // 联机普通绳轻量链：固定步长降到 1/30s、每帧最多 1 步（30Hz 推进，绘制时在 px/py → x/y 间插值补满高刷屏），
  // 单步位移上限按步长同比放宽，绳子的下落/跟随速度与 60Hz 时观感一致，计算量约降到原来的 1/3。
  _stepChain(dt, A, B, world) {
    if (!world || !this.nodes || this.nodes.length !== this.count) return;
    const N = this.count, last = N - 1;
    const lite = this.netHard && !this.elastic;
    if (!this._seeded) {
      const path = this.route(A, B, world);
      this.path = path;
      this.dist = this._pathLen(path);
      this._seedChainAlong(path, world);
      this._seeded = true;
      this._acc = 0;
      return;
    }
    // 轻量链（联机普通绳）：固定步长 1/30s、每帧最多 1 步；完整物理保持 1/120s、最多 6 步
    const FIX = lite ? 1 / 30 : 1 / 120;
    const maxSteps = lite ? 1 : 6;
    if (dt > 0 && isFinite(dt)) this._acc += Math.min(dt, 1 / 20);   // 限制最大 delta
    let steps = Math.floor((this._acc + 1e-9) / FIX);
    if (steps <= 0) return;
    if (steps > maxSteps) { steps = maxSteps; this._acc = 0; }       // 卡顿后最多补 maxSteps 步，多余时间丢弃
    else { this._acc -= steps * FIX; if (this._acc < 0) this._acc = 0; }
    const lim = this._nodeStepLimit(world);
    const blocks = world.blocks || [];
    for (let st = 0; st < steps; st++) {
      const n0 = this.nodes[0], nL = this.nodes[last];
      const a0x = n0.x, a0y = n0.y, b0x = nL.x, b0y = nL.y;
      const dA = Math.hypot(A.x - a0x, A.y - a0y);
      const dB = Math.hypot(B.x - b0x, B.y - b0y);
      let k = Math.max(1, Math.ceil(Math.max(dA, dB) / Math.max(0.15, lim * 0.85)));
      if (lite && k > 2) k = 2;                                      // 轻量链端点位移细分最多 2 段
      for (let s = 1; s <= k; s++) {
        const t = s / k;
        let a1x = a0x + (A.x - a0x) * t, a1y = a0y + (A.y - a0y) * t;
        let b1x = b0x + (B.x - b0x) * t, b1y = b0y + (B.y - b0y) * t;
        // 端点插值若会进入平台（远端快照瞬移/切角），直接跳到最终锚点，避免固定端点嵌进平台
        if (this._pointBlockedR(a1x, a1y, blocks, ROPE_BODY_R - 0.05)) { a1x = A.x; a1y = A.y; }
        if (this._pointBlockedR(b1x, b1y, blocks, ROPE_BODY_R - 0.05)) { b1x = B.x; b1y = B.y; }
        this._stepChainOnce(FIX / k, a1x, a1y, b1x, b1y, world);
      }
    }
  }

  // 环绕数（闭合折线，节点数组末尾隐含连回起点），用于校验质点链与锚点路径在同一同伦类
  _winding(poly, cx, cy) {
    const n = poly.length;
    if (n < 3) return 0;
    let sum = 0;
    for (let i = 0; i < n; i++) {
      const p = poly[i], q = poly[(i + 1) % n];
      const a1 = Math.atan2(p.y - cy, p.x - cx);
      const a2 = Math.atan2(q.y - cy, q.x - cx);
      let d = a2 - a1;
      while (d > Math.PI) d -= 2 * Math.PI;
      while (d < -Math.PI) d += 2 * Math.PI;
      sum += d;
    }
    return Math.round(sum / (2 * Math.PI));
  }

  // 质点链同伦校验：若链绕平台的方向与锚点路径不一致（隧穿/翻边），沿当前路径重置
  _checkTopology(world, path) {
    const anchors = this.anchors || [];
    if (!anchors.length || !world) return true;
    const blocks = world.blocks || [];
    const routePath = this.path || path;
    if (!routePath) return true;
    const seen = this._seen || (this._seen = []);
    seen.length = 0;
    let ok = true;
    for (let i = 0; i < anchors.length; i++) {
      const s = this._matchBlock(blocks, anchors[i].block);
      if (!s || seen.indexOf(s) >= 0) continue;
      seen.push(s);
      const cx = s.x + s.w / 2, cy = s.y + s.h / 2;
      const exp = this._winding(routePath, cx, cy);
      const act = this._winding(this.nodes, cx, cy);
      if (exp !== act) { ok = false; break; }
    }
    if (!ok) {
      this.topologyRepairs++;
      const p = path || routePath;
      this._seedChainAlong(p, world);
    }
    return ok;
  }

  _syncChainStart(p0a, p0b, a, b, world) {
    const A = this._anchor(p0a), B = this._anchor(p0b);
    if (!this._seeded || this.nodes.length !== this.count) {
      const path = this.route(A, B, world);
      this.path = path;
      this.dist = this._pathLen(path);
      this._seedChainAlong(path, world);
      this._seeded = true;
      this._acc = 0;
      return;
    }
    const last = this.count - 1;
    const off = Math.hypot(this.nodes[0].x - A.x, this.nodes[0].y - A.y) +
                Math.hypot(this.nodes[last].x - B.x, this.nodes[last].y - B.y);
    if (off > 18) {
      // 链端点与上一物理位置严重脱节（未调用 applyForces 的瞬移/复位）：按当前路径重建
      const path = this.route(A, B, world);
      this.path = path;
      this.dist = this._pathLen(path);
      this._seedChainAlong(path, world);
      this._seeded = true;
      this._acc = 0;
    }
  }

  _finalizeState(a, b, world, path) {
    if (path) this.path = path;
    if (!this.path) this.path = [{ x: a.x + a.w / 2, y: a.y + a.h * 0.42 }, { x: b.x + b.w / 2, y: b.y + b.h * 0.42 }];
    this.dist = this._pathLen(this.path);
    this.chainLen = this._chainLength();
    const A = this._anchor(a), B = this._anchor(b);
    const blocks = (world && world.blocks) || [];
    this.wrapped = this.path.length > 2;
    this.blocked = !!(world && !this.segClear(A.x, A.y, B.x, B.y, blocks, ROPE_CLEAR));
    const span = this.maxLen - this.rest;
    this.tension = span > 0 ? Math.max(0, Math.min(1, (this.dist - this.rest) / span)) : (this.dist > this.rest ? 1 : 0);
    this.tautNow = this.dist >= this.rest - 0.35;
    this.alarm = !!(a.falling || b.falling);
    this.chainTouch = !!this._stepTouched || this._lastContactCount > 0;
  }

  // ===================== 外力 / 硬上限入口（main 调用） =====================

  // 联机对端预测偏移：end = 对端所在的绳端（0 = P1, 1 = P2），(dx, dy) = 对端速度 × 滞后时间。
  // 每帧由 main 的 applyNetState 设置；传其他值清空。只在「显示锚点 + 预测锚点」都直线可通
  // （绳没绕平台）时参与硬上限/张力/拖拽判定，绝不改变绕行锚点与显示路径
  setLead(end, dx, dy) {
    if (end === 0 || end === 1) {
      this._leadEnd = end;
      this._leadX = Number(dx) || 0;
      this._leadY = Number(dy) || 0;
    } else {
      this._leadEnd = -1;
      this._leadX = 0;
      this._leadY = 0;
    }
  }

  _leadStraight(a, b, world) {
    if (this._leadEnd !== 0 && this._leadEnd !== 1) return false;
    if (this._leadX === 0 && this._leadY === 0) return false;
    if (!world || !(world.blocks && world.blocks.length)) return true;
    const blocks = world.blocks;
    const A = this._anchor(a), B = this._anchor(b);
    const ax = A.x + (this._leadEnd === 0 ? this._leadX : 0), ay = A.y + (this._leadEnd === 0 ? this._leadY : 0);
    const bx = B.x + (this._leadEnd === 1 ? this._leadX : 0), by = B.y + (this._leadEnd === 1 ? this._leadY : 0);
    return this.segClear(A.x, A.y, B.x, B.y, blocks, ROPE_CLEAR) &&
           this.segClear(ax, ay, bx, by, blocks, ROPE_CLEAR);
  }

  // 在角色速度积分之前调用：
  //  · 按碰撞后的绕行折线总长计算张力（自然长度 rest=78，最大拉伸 maxLen=124）；
  //  · 拉伸区沿路径端切线施加弹簧+阻尼（真实把双方往绳内拉），在硬上限附近取消外向速度；
  //  · 有人坠落且绳长超过自然长度时给岸上人拖拽力；超过 maxReach 脱手；
  //  · 记录本子步起点供 enforceLimit 扫掠，并累积时间供质点链子步积分。
  applyForces(dt, a, b, world) {
    this.pulling = false;
    this._pa = a; this._pb = b;
    if (!(dt > 0) || !isFinite(dt)) dt = 1 / 120;
    this._pendingDt = Math.min(0.2, this._pendingDt + dt);
    a._ropePrev = { x: a.x, y: a.y, h: a.h };
    b._ropePrev = { x: b.x, y: b.y, h: b.h };
    const A = this._anchor(a), B = this._anchor(b);
    const path = this.route(A, B, world);
    this.path = path;
    const dist = this._pathLen(path);
    this.dist = dist;
    this.chainLen = this._chainLength();
    this.alarm = !!(a.falling || b.falling);

    const p0 = path[0], p1 = path[1];
    const pn = path[path.length - 1], pn1 = path[path.length - 2];
    let tAx = p1.x - p0.x, tAy = p1.y - p0.y;
    let tBx = pn1.x - pn.x, tBy = pn1.y - pn.y;
    const lA = Math.hypot(tAx, tAy) || 1;
    const lB = Math.hypot(tBx, tBy) || 1;
    tAx /= lA; tAy /= lA; tBx /= lB; tBy /= lB;

    const span = this.maxLen - this.rest;
    this.tension = span > 0 ? Math.max(0, Math.min(1, (dist - this.rest) / span)) : (dist > this.rest ? 1 : 0);

    // 联机：绳长限制/张力/拖拽判定改用预测端点算出的 limDist（显示路径/张力仍按真实端点）
    let limDist = dist;
    if (this._leadStraight(a, b, world)) {
      const ax = A.x + (this._leadEnd === 0 ? this._leadX : 0), ay = A.y + (this._leadEnd === 0 ? this._leadY : 0);
      const bx = B.x + (this._leadEnd === 1 ? this._leadX : 0), by = B.y + (this._leadEnd === 1 ? this._leadY : 0);
      limDist = Math.hypot(bx - ax, by - ay);
    }
    const taut = limDist >= this.rest - 0.75;

    const va = a.vx * tAx + a.vy * tAy;
    const vb = b.vx * tBx + b.vy * tBy;

    // 弹性区（rest < dist < maxLen）：沿路径端切线施加弹簧+阻尼
    const stretch = limDist - this.rest;
    this.lastElasticF = 0;
    if (this.elastic) {
      this._elasticForces(dt, a, b, tAx, tAy, tBx, tBy, va, vb, stretch, limDist);
    } else if (!this.netHard && stretch > 0.001 && limDist < this.maxLen + 0.5) {
      // 单机 / 本地双人：普通绳在 rest~maxLen 之间的牵引弹簧 + 阻尼 + 地面被拽跟随
      const stretchVel = -(va + vb);
      let f = this.stiffness * stretch + this.damping * stretchVel;
      if (f < 0) f = 0;
      if (f > this.maxForce) f = this.maxForce;
      a.vx += tAx * f * dt;
      a.vy += tAy * f * dt;
      b.vx += tBx * f * dt;
      b.vy += tBy * f * dt;
      if (!this.alarm) this._applyGroundDrag(a, b, tAx, tAy, tBx, tBy, va, vb, f);
    }

    // 达到最大拉伸硬上限：取消沿绳外向速度，双方不能继续拉远
    if (limDist >= this.maxLen - 0.6) {
      // 联机（普通绳 / 弹性绳）只取消本地一端的外向速度：远端角色的速度由快照驱动，不能被本地绳物理改写
      // （否则远端在本地画面里的速度被清零/改写，预测/动画/弹性判据都会拿错速度）
      const online = this.netLocalEnd >= 0;
      const canCancelA = !online || this.netLocalEnd === 0;
      const canCancelB = !online || this.netLocalEnd === 1;
      if (va < 0 && canCancelA) { a.vx -= tAx * va; a.vy -= tAy * va; }
      if (vb < 0 && canCancelB) { b.vx -= tBx * vb; b.vy -= tBy * vb; }
    }

    const fallen = a.falling ? a : (b.falling ? b : null);
    const stand = a.falling ? b : a;
    if (this.alarm && fallen) {
      if (limDist > this.maxReach + 0.05) {
        this.slipped = true;
        return;
      }
      this.slipped = false;
      if (taut) {
        this.pulling = true;
        // 联机普通绳：绷紧只做报警/音效提示（pulling/slipped），不把站在岸上的另一方主动拖向队友
        if (!this.netHard) {
          this._markDragged(stand, a.falling ? tBx : tAx, a.falling ? tBy : tAy, Math.min(1600, 620 + fallen.fallT * 620));
        }
      }
    } else {
      this.slipped = false;
    }
  }

  // ===================== 弹性模式（橡皮筋规则，仅 this.elastic=true 时生效） =====================
  // 只要有人腾空（跳跃 / 跑跳 / 坠落 / 踩空）且绳子被拉长，就进入强弹性段：
  //  · 拉力 = eK·拉伸 + eNL·拉伸² + eC·拉伸速度，封顶 eFmax，沿路径两端切线分别作用在两人身上；
  //  · 两端分「带动者 / 被带动者」：带动者（往外冲、在空中、在坠落的那一方）只承受 eDrive 比例，
  //    自己的跳跃 / 跑跳基本不被吃掉；被带动者承受全部拉力，被猛地拽向带动者（会离地、滑行）；
  //  · 被带动后的沿绳向内速度封顶 cap = eV0 + 拉伸·eVk（≤ eVmax）：拽得猛但幅度有上界；
  //  · 带动者用迟滞锁存（eDriver），避免空中两人来回抢“带动者”导致同时被全额对拉；
  //  · 腾空触发后 eHold 秒内即使落地也继续保持强弹性（被拽的人滑行收尾）；
  //  · 两人都在地面普通走动/拉扯时不触发强弹性，只施加柔和弹簧（softK/softC/softFmax），
  //    允许像普通模式一样拉开距离，不会变成“粘在一起走不动”。
  _elasticForces(dt, a, b, tAx, tAy, tBx, tBy, va, vb, stretch, dist) {
    if (this._yankedT > 0) this._yankedT = Math.max(0, this._yankedT - dt);
    if (!(stretch > 0.001) || dist >= this.maxLen + 0.5) {
      this.eDriver = 0;
      this.eHold = 0;
      return;
    }
    // 联机弹性绳（netLocalEnd >= 0）：
    //  · 只改本地一端的受力/速度，远端角色的速度与状态一律由快照驱动（本地绳物理不再改写远端速度）；
    //  · 驱动者判定额外看「对方传来的被拽标记（状态位128：_ropePulled）」和「主动跳跃/沿绳向外走意图」：
    //    - 本地正在当跟班（被对方拽着）时，没有主动发力意图就不许抢当驱动者；
    //    - 对方正被拽着且没有主动发力意图时，不把对方当驱动者（否则会被它滞后的被拽位移反拽回来）；
    //    这样 A 拉 → B 的滞后快照到了之后 B 才动 → B 的移动又反拽 A 的来回振荡就被切断了。
    const online = this.netLocalEnd >= 0;
    const localIsA = this.netLocalEnd === 0;
    const moveA = !online || localIsA;
    const moveB = !online || !localIsA;
    const air = !a.onGround || !b.onGround || a.falling || b.falling;
    if (air) this.eHold = this.eHoldMax;
    else if (this.eHold > 0) this.eHold = Math.max(0, this.eHold - dt);
    const stretchVel = -(va + vb);
    if (air || this.eHold > 0) {
      let f = this.eK * stretch + this.eNL * stretch * stretch + this.eC * stretchVel;
      if (f < 0) f = 0;
      if (f > this.eFmax) f = this.eFmax;
      this.lastElasticF = f;
      const outA = va < 0 ? -va : 0;
      const outB = vb < 0 ? -vb : 0;
      const scA = outA + (a.onGround ? 0 : (a.falling ? 120 : 70));
      const scB = outB + (b.onGround ? 0 : (b.falling ? 120 : 70));
      // 驱动者候选（原迟滞逻辑：已锁存时领先 70 才换边；未定时领先 25 且超过 60 才立）
      let cand = 0;
      if (this.eDriver === 1) {
        if (scB > scA + 70) cand = 2;
      } else if (this.eDriver === 2) {
        if (scA > scB + 70) cand = 1;
      } else if (scA > 60 && scA > scB + 25) {
        cand = 1;
      } else if (scB > 60 && scB > scA + 25) {
        cand = 2;
      }
      if (!online) {
        if (cand) this.eDriver = cand;
      } else if (cand) {
        const localP = localIsA ? a : b;
        const remoteP = localIsA ? b : a;
        // 输入意图：主动按跳（本地看起跳缓冲 buffer，远端看 input 包带来的跳跃意图计时）或按住沿绳向外方向
        const outHeld = (p, tx, ty) => {
          const c = p && p.ctrl;
          if (!c) return false;
          const dx = (c.right ? 1 : 0) - (c.left ? 1 : 0);
          return !!dx && dx * (-tx) > 0.2;
        };
        const localJump = !!(localP.ctrl && localP.ctrl.jumpPressed) || localP.buffer > 0;
        const remoteJump = (remoteP._jumpIntentT > 0) || !!(remoteP.ctrl && remoteP.ctrl.jumpPressed);
        const intentLocal = localJump || outHeld(localP, localIsA ? tAx : tBx, localIsA ? tAy : tBy);
        const intentRemote = remoteJump || outHeld(remoteP, localIsA ? tBx : tAx, localIsA ? tBy : tAy);
        const localWasFollower = (localIsA ? this.eDriver === 2 : this.eDriver === 1) || this._yankedT > 0;
        const remotePulled = !!remoteP._ropePulled;
        if ((cand === 1) === localIsA) {
          if (!localWasFollower || intentLocal) {
            this.eDriver = cand;
          }
        } else if (!remotePulled || intentRemote) {
          this.eDriver = cand;
        }
      }
      let sA = this.eDriver === 1 ? this.eDrive : 1;
      let sB = this.eDriver === 2 ? this.eDrive : 1;
      // 联机弹性绳：驱动者未锁定（eDriver=0，刚松弛又重新绷紧的过渡帧）时，
      // 不能就当「没人带动」给本地全额拉力——若对端正被绳子拽着（位128），那本地就是带动者，只吃 eDrive 反作用力。
      if (online && this.eDriver === 0) {
        const remoteP0 = localIsA ? b : a;
        if (remoteP0._ropePulled) {
          if (localIsA) sA = this.eDrive; else sB = this.eDrive;
        }
      }
      if (moveA) {
        a.vx += tAx * f * sA * dt;
        a.vy += tAy * f * sA * dt;
      }
      if (moveB) {
        b.vx += tBx * f * sB * dt;
        b.vy += tBy * f * sB * dt;
      }
      let cap = this.eV0 + stretch * this.eVk;
      if (cap > this.eVmax) cap = this.eVmax;
      if (moveA) {
        const na = a.vx * tAx + a.vy * tAy;
        if (na > cap) { a.vx -= tAx * (na - cap); a.vy -= tAy * (na - cap); }
      }
      if (moveB) {
        const nb = b.vx * tBx + b.vy * tBy;
        if (nb > cap) { b.vx -= tBx * (nb - cap); b.vy -= tBy * (nb - cap); }
      }
      if (online) {
        // 本地这一端正被绳子「拽着走」（跟班且拉力够大）：置位被拽标记，随状态包（位128）发给对端做驱动者判定；
        // 标记要「粘」一点：被拽记忆 _yankedT 还没过期、且自己仍是跟班时继续保持，避免松弛/收力帧位128 闪烁，
        // 让对端误以为本地不是跟班而把本地当驱动者，又被滞后位移反拽回去。
        const localP = localIsA ? a : b;
        const localS = localIsA ? sA : sB;
        const localIsFollower = this.eDriver === (localIsA ? 2 : 1);
        if (localS > 0.5 && f > 100) {
          this._yankedT = 0.22;
          localP._elasticPulled = true;
        } else if (this._yankedT > 0 && (localIsFollower || !localP._elasticPulled)) {
          if (localIsFollower && f > 60) this._yankedT = Math.max(this._yankedT, 0.16);
          localP._elasticPulled = true;
        }
      }
      return;
    }
    // 都在地面：柔和弹簧（与普通模式同构，参数更软），只保证绳子不会无限拉长
    let f = this.softK * stretch + this.softC * stretchVel;
    if (f < 0) f = 0;
    if (f > this.softFmax) f = this.softFmax;
    if (moveA) {
      a.vx += tAx * f * dt;
      a.vy += tAy * f * dt;
    }
    if (moveB) {
      b.vx += tBx * f * dt;
      b.vy += tBy * f * dt;
    }
    if (!this.alarm) this._applyGroundDrag(a, b, tAx, tAy, tBx, tBy, va, vb, f);
  }

  // 标记「被绳子拖拽」：联机只标记本地操控的角色（远端由快照驱动，拖拽态对它的 update 没意义）
  _markDragged(p, dx, dy, force) {
    if (this.netLocalEnd >= 0) {
      const local = this.netLocalEnd === 0 ? this._pa : this._pb;
      if (p !== local) return;
    }
    p.dragged = true;
    p.dragX = dx;
    p.dragY = dy;
    p.dragForce = force;
  }

  // 地面「被拽跟随」（普通绳 / 弹性绳共用，问题 3 的统一优化）：
  // 一方正沿绳往外走/冲、绳子已明显绷紧（f > 240）时，另一方（还站在地上、没在往外走的那个）
  // 进入低摩擦拖拽态（Player.update 里 dragged 把地面摩擦从 1900 降到 260 并沿绳加速到 150px/s），
  // 绳子的拉力立刻转成位移，不再被地面静摩擦吃掉半拍；拉力大小/手感仍由各自弹簧参数决定。
  // 两人同时往外走（都在主动发力）时不触发，保持原有“可以一起把绳拉开到极限”的手感。
  _applyGroundDrag(a, b, tAx, tAy, tBx, tBy, va, vb, f) {
    if (!(f > 240)) return;
    const outA = va < -12 ? -va : 0;   // 沿绳向外（远离对方）的速度分量
    const outB = vb < -12 ? -vb : 0;
    const k = 2.4;
    if (a.onGround && outB > 24 && outA < outB * 0.5) {
      this._markDragged(a, tAx, tAy, Math.min(1700, f * k + 220));
    } else if (b.onGround && outA > 24 && outB < outA * 0.5) {
      this._markDragged(b, tBx, tBy, Math.min(1700, f * k + 220));
    }
  }

  // 离线/主机：每个物理子步结束后调用。两端位置按 ≤_playerStepLimit 扫掠，
  // 每微步做身体碰撞 + 绳长硬上限 + 质点链子步（含线段扫掠/碰撞/锚点拓扑校验）。
  enforceLimit(a, b, world) {
    if (!world || !a || !b) return;
    const dt = this._takeDt(1 / 120);
    const p0a = this._prevValid(a._ropePrev, a, world)
      ? { x: a._ropePrev.x, y: a._ropePrev.y, h: a._ropePrev.h }
      : { x: a.x, y: a.y, h: a.h };
    const p0b = this._prevValid(b._ropePrev, b, world)
      ? { x: b._ropePrev.x, y: b._ropePrev.y, h: b._ropePrev.h }
      : { x: b.x, y: b.y, h: b.h };
    const c1a = { x: a.x, y: a.y, h: a.h };
    const c1b = { x: b.x, y: b.y, h: b.h };
    a._ropePrev = null;
    b._ropePrev = null;
    this._stepTouched = false;
    this._lastContactCount = 0;
    this._syncChainStart(p0a, p0b, a, b, world);

    const pLim = this._playerStepLimit(world);
    const dA = Math.hypot(c1a.x - p0a.x, c1a.y - p0a.y);
    const dB = Math.hypot(c1b.x - p0b.x, c1b.y - p0b.y);
    const n = Math.max(1, Math.ceil(dA / pLim), Math.ceil(dB / pLim), Math.ceil(dt / (1 / 120)));

    a.x = p0a.x; a.y = p0a.y; a.h = p0a.h;
    b.x = p0b.x; b.y = p0b.y; b.h = p0b.h;
    if (!world.rectFree(a.x, a.y, a.w, a.h)) { a.x = c1a.x; a.y = c1a.y; a.h = c1a.h; }
    if (!world.rectFree(b.x, b.y, b.w, b.h)) { b.x = c1b.x; b.y = c1b.y; b.h = c1b.h; }

    let dead = false;
    for (let k = 1; k <= n; k++) {
      const t = k / n;
      this._bodyStep(a, p0a.x + (c1a.x - p0a.x) * t, p0a.y + (c1a.y - p0a.y) * t, p0a.h + (c1a.h - p0a.h) * t, world);
      this._bodyStep(b, p0b.x + (c1b.x - p0b.x) * t, p0b.y + (c1b.y - p0b.y) * t, p0b.h + (c1b.h - p0b.h) * t, world);
      dead = this._enforceAt(a, b, world, true, true);
      this._stepChain(dt / n, this._anchor(a), this._anchor(b), world);
      this._checkTopology(world, this.path);
    }
    this.deadlocked = dead;
    this._finalizeState(a, b, world, this.path);
  }

  // 联机：只允许回拉本地角色（远端为同步后的快照位置，不移动对方身体）；
  // 本地位置同样按 ≤_playerStepLimit 扫掠；质点链端点平滑推进到双方最终锚点。
  // 注意：绳链端点序恒为 (A=P1, B=P2)（与 applyForces/updateVisual 一致）。
  // 客人端 local=P2，这里自动交换成 A=remote, B=local，只移动 local 那一端，
  // 避免端点反序让 _syncChainStart 每帧误判脱节重铺、与 updateVisual 互相拉扯。
  enforceLimitLocal(local, remote, world) {
    if (!world || !local || !remote) return;
    const swap = (this._pb === local && this._pa !== local);
    const A = swap ? remote : local;
    const B = swap ? local : remote;
    const moveA = !swap, moveB = swap;
    const dt = this._takeDt(1 / 120);
    // 扫掠起点：优先用 main 在每帧物理子步前记下的帧起点（_ropeFramePrev），整帧位移都参与扫掠；
    // 没有帧起点时退回最后子步起点 _ropePrev / 当前位置
    const fprev = local._ropeFramePrev && this._prevValid(local._ropeFramePrev, local, world)
      ? local._ropeFramePrev : local._ropePrev;
    const p0l = this._prevValid(fprev, local, world)
      ? { x: fprev.x, y: fprev.y, h: fprev.h }
      : { x: local.x, y: local.y, h: local.h };
    const c1l = { x: local.x, y: local.y, h: local.h };
    const c1r = { x: remote.x, y: remote.y, h: remote.h };
    const p0a = swap ? { x: c1r.x, y: c1r.y, h: c1r.h } : p0l;
    const p0b = swap ? p0l : { x: c1r.x, y: c1r.y, h: c1r.h };
    local._ropePrev = null;
    local._ropeFramePrev = null;
    remote._ropePrev = null;
    this._stepTouched = false;
    this._lastContactCount = 0;
    this._syncChainStart(p0a, p0b, A, B, world);

    // 联机普通绳（netHard）：硬上限只约束「本地自己往外走」，绝不因远端快照前移把原地不动的本地角色拉向对方。
    // 先用「帧起点本地位置 + 当前远端位置（含 lead 预测）」量出帧初既有超额 slack；
    // 硬上限按 maxLen + slack 判定 → 本地不动时刚好不触发回拉，本帧自己多走的部分才被拉回（≤ 原地）。
    // 弹性绳 / 单机（netHard=false）不传 slack，保持原硬上限行为。
    let slack = 0;
    if (this.netHard) {
      const aA = this._anchor(A), aB = this._anchor(B);
      const lx = p0l.x + local.w / 2, ly = p0l.y + p0l.h * 0.42;
      let len0 = 0;
      if (this._leadStraight(A, B, world)) {
        let ax = aA.x, ay = aA.y, bx = aB.x, by = aB.y;
        if (this._leadEnd === 0) { ax += this._leadX; ay += this._leadY; }
        else if (this._leadEnd === 1) { bx += this._leadX; by += this._leadY; }
        if (swap) { bx = lx; by = ly; } else { ax = lx; ay = ly; }
        len0 = Math.hypot(bx - ax, by - ay);
      } else {
        // 绕行：中间稳定锚点不变，只把本地那一端的端点换成帧起点锚点（不重新路由，不扰动锚点状态）
        const r0 = this.route(aA, aB, world);
        const m = r0.length;
        if (m >= 2) {
          if (swap) {
            len0 = Math.hypot(r0[m - 2].x - lx, r0[m - 2].y - ly);
            for (let i = 0; i < m - 2; i++) len0 += Math.hypot(r0[i + 1].x - r0[i].x, r0[i + 1].y - r0[i].y);
          } else {
            len0 = Math.hypot(r0[1].x - lx, r0[1].y - ly);
            for (let i = 1; i < m - 1; i++) len0 += Math.hypot(r0[i + 1].x - r0[i].x, r0[i + 1].y - r0[i].y);
          }
        }
      }
      if (len0 > this.maxLen) slack = len0 - this.maxLen;
    }

    const lite = this.netHard && !this.elastic;   // 联机普通绳（轻量链）：位置约束更轻，质点链由 updateVisual ~30Hz 推进
    const pLim = this._playerStepLimit(world);
    const dL = Math.hypot(c1l.x - p0l.x, c1l.y - p0l.y);
    // 联机入口每帧只从这里进一次：完整物理按 dt 保证至少 4 个物理子步（最高 8 个的基准与 main 一致），
    // 再加上玩家位移微步（单微步 < 平台厚度）做扫掠，质点链每子步积分/碰撞。
    // 轻量链：身体回拉最多 4 个微步（仍在每微步内分轴滑动），不再在微步里推进质点链/同伦校验。
    const subBase = Math.max(4, Math.min(8, Math.ceil(dt / (1 / 180))));
    const n = lite
      ? Math.max(1, Math.min(4, Math.ceil(dL / pLim)))
      : Math.max(subBase, Math.ceil(dL / pLim), Math.ceil(dt / (1 / 120)));

    local.x = p0l.x; local.y = p0l.y; local.h = p0l.h;
    if (!world.rectFree(local.x, local.y, local.w, local.h)) { local.x = c1l.x; local.y = c1l.y; local.h = c1l.h; }

    let dead = false;
    for (let k = 1; k <= n; k++) {
      const t = k / n;
      this._bodyStep(local, p0l.x + (c1l.x - p0l.x) * t, p0l.y + (c1l.y - p0l.y) * t, p0l.h + (c1l.h - p0l.h) * t, world);
      dead = this._enforceAt(A, B, world, moveA, moveB, slack);
      if (!lite) {
        this._stepChain(dt / n, this._anchor(A), this._anchor(B), world);
        this._checkTopology(world, this.path);
      }
    }
    this.deadlocked = dead;
    this._finalizeState(A, B, world, this.path);
  }

  // ===================== 每帧状态同步 + 绘制 =====================

  // 更新状态与安全兜底：物理节点已由 enforceLimit / enforceLimitLocal 推进，
  // 这里不再把节点铺回路径（不是视觉假绳）；只在首帧/外部改动后做碰撞锁定，
  // 并重新计算按绕行折线得到的 dist/tension/wrapped 等状态。
  updateVisual(dt, a, b, world) {
    if (!this.ready) return;
    const lite = this.netHard && !this.elastic;
    const A = this._anchor(a), B = this._anchor(b);
    if (!world) {
      this.nodes[0].x = A.x; this.nodes[0].y = A.y;
      this.nodes[this.count - 1].x = B.x; this.nodes[this.count - 1].y = B.y;
      this.path = [A, B];
      this._finalizeState(a, b, null, this.path);
      return;
    }
    let path;
    if (!this._seeded) {
      path = this.route(A, B, world);
      this.path = path;
      this.dist = this._pathLen(path);
      this._seedChainAlong(path, world);
      this._seeded = true;
      this._acc = 0;
      this._checkTopology(world, path);
    } else {
      path = this.route(A, B, world);
      this.path = path;
      this.dist = this._pathLen(path);
      const last = this.count - 1;
      const d0 = Math.hypot(this.nodes[0].x - A.x, this.nodes[0].y - A.y);
      const dL = Math.hypot(this.nodes[last].x - B.x, this.nodes[last].y - B.y);
      if (d0 > 18 || dL > 18) {
        // 角色被外部直接传送（复位/兜底救援）：按当前路径重新落链
        this._seedChainAlong(path, world);
        this._acc = 0;
        this._checkTopology(world, path);
      } else if (lite) {
        // 联机普通绳（轻量链）：端点每帧钉回手部锚点；质点链 30Hz 推进（固定步 1/30s、每帧最多 1 步、迭代精简），
        // 中间节点在 draw() 里按 _visAlpha 在 px/py → x/y 间线性插值补满高刷屏；不再每帧做全量碰撞锁定 / 硬上限重建。
        if (d0 > 1e-4) { this.nodes[0].x = A.x; this.nodes[0].y = A.y; }
        if (dL > 1e-4) { this.nodes[last].x = B.x; this.nodes[last].y = B.y; }
        this._stepChain(dt > 0 ? dt : 1 / 60, A, B, world);
        this._visAlpha = Math.max(0, Math.min(1, this._acc / (1 / 30)));
        // 同伦校验降频到约 5Hz（链绕错边时才沿当前锚点路径重铺），省掉每帧 atan2 环绕数计算
        this._liteTopoAt += (dt > 0 ? dt : 1 / 60);
        if (this._liteTopoAt >= 0.2) {
          this._liteTopoAt = 0;
          this._checkTopology(world, path);
        }
      } else {
        // 物理步与渲染之间最多差一个固定步：这里只把端点钉回手部锚点，
        // 不再用帧 dt 额外积分一次（避免帧率相关的重复推进/抖动）
        if (d0 > 1e-4) { this.nodes[0].x = A.x; this.nodes[0].y = A.y; }
        if (dL > 1e-4) { this.nodes[last].x = B.x; this.nodes[last].y = B.y; }
        // 世界可能刚改动（闸门/升降台）：做静态碰撞锁定，确保显示与物理节点都不穿平台/角色
        this._collisionLock(world, ROPE_BODY_R, true);
        this._repairHardCap(world);
        this._checkTopology(world, path);
      }
    }
    this._pendingDt = 0;
    this._finalizeState(a, b, world, path);
  }

  draw(ctx) {
    const n = this.nodes;
    if (!n || n.length < 2) return;
    const hot = this.alarm ? 1 : Math.min(1, this.tension);
    // 弹性模式配色：平时冰蓝色（一眼看出是橡皮筋规则），被拉拽发力时发亮变金黄
    const pull = this.elastic ? Math.max(0, Math.min(1, (this.lastElasticF || 0) / this.eFmax)) : 0;
    const last = n.length - 1;
    // 直接画真实物理质点链（逐段直线连接，圆角接头），不再用路径替换节点。
    // 联机普通绳轻量链：物理 30Hz 推进，这里把手部两端用当前锚点、中间节点在 px/py → x/y 间插值，
    // 60/120fps 屏幕上绳子依然连续顺滑（不是视觉假绳，只是把两步之间的运动线性补齐）。
    let pts = n;
    if (this.netHard && !this.elastic && this._visAlpha < 0.999) {
      const a = this._visAlpha;
      let dp = this._dpts;
      if (!dp || dp.length !== n.length) {
        dp = this._dpts = [];
        for (let i = 0; i < n.length; i++) dp.push({ x: 0, y: 0 });
      }
      dp[0].x = n[0].x; dp[0].y = n[0].y;
      dp[last].x = n[last].x; dp[last].y = n[last].y;
      for (let i = 1; i < last; i++) {
        const p = n[i];
        dp[i].x = p.px + (p.x - p.px) * a;
        dp[i].y = p.py + (p.y - p.py) * a;
      }
      pts = dp;
    }

    const trace = () => {
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    };

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (this.alarm) {
      ctx.strokeStyle = 'rgba(255,86,86,.18)';
      ctx.lineWidth = 8.5;
      trace();
      ctx.stroke();
    } else if (pull > 0.2) {
      ctx.strokeStyle = 'rgba(255,214,100,' + (0.14 + 0.2 * pull).toFixed(3) + ')';
      ctx.lineWidth = 8.5 + pull * 2.5;
      trace();
      ctx.stroke();
    }

    ctx.strokeStyle = 'rgba(0,0,0,.30)';
    ctx.lineWidth = 4.6;
    trace();
    ctx.stroke();

    let mainCol = hot > 0.25 ? '#ffb066' : '#efe2c9';
    let dashCol = hot > 0.25 ? 'rgba(255,140,60,.5)' : 'rgba(190,120,90,.4)';
    if (this.elastic) {
      mainCol = pull > 0.2 ? '#ffd76a' : (hot > 0.25 ? '#ffb066' : '#8fe4ff');
      dashCol = pull > 0.2 ? 'rgba(255,228,140,.8)' : (hot > 0.25 ? 'rgba(255,150,70,.5)' : 'rgba(130,205,255,.45)');
    }
    ctx.strokeStyle = mainCol;
    ctx.lineWidth = 2.8;
    trace();
    ctx.stroke();

    ctx.strokeStyle = 'rgba(255,255,255,.5)';
    ctx.lineWidth = 1;
    trace();
    ctx.stroke();

    ctx.setLineDash([3, 5]);
    ctx.lineDashOffset = -(this.chainLen || this.rest) * 0.5;
    ctx.strokeStyle = dashCol;
    ctx.lineWidth = 1.4;
    trace();
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }

  strokePts(ctx, pts, offset) {
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y + offset);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y + offset);
    ctx.stroke();
  }

  strokePath(ctx, offset) {
    this.strokePts(ctx, this.nodes, offset);
  }
}
