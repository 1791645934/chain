// 世界与碰撞：矩形 AABB 分轴移动 + 绳子节点的圆形挤出 + 崖壁/贴墙检测
class World {
  constructor(def) {
    this.def = def;
    this.width = def.width;
    this.height = def.height;

    this.solids = def.solids.map((r) => ({ x: r[0], y: r[1], w: r[2], h: r[3], kind: 'solid', tag: r[4] || '' }));
    this.spikes = (def.spikes || []).map((r) => ({ x: r[0], y: r[1], w: r[2], h: r[3] }));
    this.goal = { x: def.goal[0], y: def.goal[1], w: def.goal[2], h: def.goal[3] };
    // 机关：plates [x, y(所在表面顶), w, gateIndex] 被木箱压住 → gates [x, y, w, h] 打开（从碰撞里移除）
    this.plates = (def.plates || []).map((p) => ({ x: p[0], y: p[1], w: p[2], h: 7, gate: p[3] | 0, pressed: false }));
    this.gates = (def.gates || []).map((g) => ({ x: g[0], y: g[1], w: g[2], h: g[3], kind: 'gate', open: false }));
    // 触发平台：lifts [x, y, w, h, plateIndex] —— 对应机关板被木箱压住时浮现成实心平台，松开就收起
    this.lifts = (def.lifts || []).map((l) => ({ x: l[0], y: l[1], w: l[2], h: l[3], kind: 'lift', plate: l[4] | 0, active: false }));
    // 每关固定 CAKES_PER_LEVEL(3) 个蛋糕：多出来的配置直接忽略
    const cakeCap = typeof CAKES_PER_LEVEL === 'number' ? CAKES_PER_LEVEL : 3;
    this.cakes = (def.cakes || []).slice(0, cakeCap).map((c, i) => ({ x: c[0], y: c[1], i, got: false }));
    // 复活点：每关 0～3 个，x/y 是旗子落地的那条地面
    const cps = def.checkpoints || (def.checkpoint ? [def.checkpoint] : []);
    this.cps = cps.map((c) => ({ x: c[0], y: c[1], on: false }));

    // 坠落判定线：低于主地面 18px 进入「坠落牵引」，再低 100px 就是深渊
    const flats = def.solids.filter((r) => r[2] >= 120);
    this.groundTop = flats.length ? Math.max(...flats.map((r) => r[1])) : def.height - 40;
    this.dangerY = this.groundTop + 18;
    this.abyssY = this.groundTop + 118;

    // 陆地平台下方派生「夯实崖壁」：宽块一直延伸到地下，不能是悬空薄板
    this.cliffs = [];
    for (const r of def.solids) {
      if (r[2] < 90) continue;
      const bottom = r[1] + r[3];
      if (bottom < this.groundTop - 8) continue;
      const h = def.height + 80 - bottom;
      if (h > 0) this.cliffs.push({ x: r[0], y: bottom, w: r[2], h, kind: 'cliff', climbTop: r[1] });
    }
    this.staticBlocks = this.solids.concat(this.cliffs);
    this.blocks = [];
    this.rebuildBlocks();
  }

  // 关闭状态的闸门算实心块；打开的闸门从碰撞里移除
  rebuildBlocks() {
    this.blocks = this.staticBlocks.slice();
    for (const g of this.gates) if (!g.open) this.blocks.push(g);
    for (const l of this.lifts) if (l.active) this.blocks.push(l);
  }

  // 同步机关：机关板被「未拿起的木箱」压住 → 对应闸门打开 / 触发平台浮现；
  // 闸门里还站着人、或人正踩在触发平台上时也保持开启，避免夹住或突然踩空。返回是否有状态变化。
  // 全部用标量 AABB 判定，不新建 trig / zone 临时对象（每帧多次调用，减少 GC）。
  syncGates(crates, players) {
    if (!this.gates.length && !this.lifts.length) return false;
    let changed = false;
    // 先算所有机关板的受压状态（闸门和触发平台共用）
    // trig = { x: p.x, y: p.y - 14, w: p.w, h: 16 } → 上边 p.y - 14，下边 p.y + 2
    for (let pi = 0; pi < this.plates.length; pi++) {
      const p = this.plates[pi];
      const tx = p.x, tw = p.x + p.w, tyTop = p.y - 14, tyBot = p.y + 2;
      let pressed = false;
      if (crates) {
        for (let ci = 0; ci < crates.length; ci++) {
          const cr = crates[ci];
          if (cr.heldBy) continue;
          if (cr.x < tw && cr.x + cr.w > tx && cr.y < tyBot && cr.y + cr.h > tyTop) { pressed = true; break; }
        }
      }
      p.pressed = pressed;
    }
    for (let i = 0; i < this.gates.length; i++) {
      const g = this.gates[i];
      let open = false;
      for (let pi = 0; pi < this.plates.length; pi++) {
        const p = this.plates[pi];
        if (p.gate !== i) continue;
        if (p.pressed) open = true;
      }
      if (!open && players && g.w > 8) {
        // 只有身体真正在门洞里才保持开启（贴边不算），避免站在门口就把闸门「顶开」
        // zone = { x: g.x + 2, y: g.y, w: g.w - 4, h: g.h }
        const zx = g.x + 2, zw = g.x + g.w - 2, zy = g.y, zb = g.y + g.h;
        for (let k = 0; k < players.length; k++) {
          const pl = players[k];
          if (pl && pl.x < zw && pl.x + pl.w > zx && pl.y < zb && pl.y + pl.h > zy) { open = true; break; }
        }
      }
      if (g.open !== open) { g.open = open; changed = true; }
    }
    for (let li = 0; li < this.lifts.length; li++) {
      const l = this.lifts[li];
      const pl = this.plates[l.plate];
      let active = !!(pl && pl.pressed);
      if (!active && players) {
        // 人还站在平台上（或贴着平台）时先不收，等离开后再收起
        // zone = { x: l.x + 1, y: l.y - 3, w: l.w - 2, h: l.h + 3 }
        const zx = l.x + 1, zw = l.x + l.w - 1, zy = l.y - 3, zb = l.y + l.h;
        for (let k = 0; k < players.length; k++) {
          const pu = players[k];
          if (pu && pu.x < zw && pu.x + pu.w > zx && pu.y < zb && pu.y + pu.h > zy) { active = true; break; }
        }
      }
      if (l.active !== active) { l.active = active; changed = true; }
    }
    if (changed) this.rebuildBlocks();
    return changed;
  }

  overlapRect(a, b) {
    return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
  }

  // 分轴移动，返回 { ground, hitWall }（复用同一个结果对象：调用方须在下次 moveBody 前读完字段）
  moveBody(b, dt) {
    const res = this._moveRes || (this._moveRes = { ground: false, hitWall: false });
    res.ground = false;
    res.hitWall = false;

    b.x += b.vx * dt;
    for (const s of this.blocks) {
      if (!this.overlapRect(b, s)) continue;
      if (b.vx > 0) b.x = s.x - b.w;
      else if (b.vx < 0) b.x = s.x + s.w;
      else {
        const left = b.x + b.w - s.x;
        const right = s.x + s.w - b.x;
        b.x += left < right ? -left : right;
      }
      b.vx = 0;
      res.hitWall = true;
    }

    b.y += b.vy * dt;
    for (const s of this.blocks) {
      if (!this.overlapRect(b, s)) continue;
      if (b.vy > 0) {
        b.y = s.y - b.h;
        b.vy = 0;
        res.ground = true;
      } else if (b.vy < 0) {
        b.y = s.y + s.h;
        b.vy = 0;
      }
    }

    // 兜底：若仍卡在方块里，沿最小重叠方向挤出
    for (const s of this.blocks) {
      if (!this.overlapRect(b, s)) continue;
      const overL = b.x + b.w - s.x;
      const overR = s.x + s.w - b.x;
      const overT = b.y + b.h - s.y;
      const overB = s.y + s.h - b.y;
      const m = Math.min(overL, overR, overT, overB);
      if (m === overL) b.x -= overL;
      else if (m === overR) b.x += overR;
      else if (m === overT) { b.y -= overT; b.vy = Math.min(0, b.vy); }
      else { b.y += overB; b.vy = Math.max(0, b.vy); }
    }
    return res;
  }

  // 贴墙检测：身体必须「真实」挨着竖直崖壁（左右 3px 内），且身体低于该块顶面
  // 返回 { faceX, dir, topY }：dir = -1 墙在左侧（往上爬后向左翻），+1 墙在右侧
  // 崖壁块沿用上方平台的顶面作为可翻上的高度，这样掉在崖壁中段也能一路爬回平台
  // 结果对象复用（调用方当帧读完字段即可）
  touchingWall(b) {
    for (const s of this.blocks) {
      if (s.kind === 'gate') continue;           // 闸门是铁栅栏，爬不上去
      const top = s.kind === 'cliff' ? (s.climbTop != null ? s.climbTop : s.y) : s.y;
      if (b.y + b.h <= top - 0.5) continue;     // 脚已经在该块顶面之上
      if (b.y >= s.y + s.h) continue;            // 在块下方（够不到这块的壁）
      const rightGap = s.x - (b.x + b.w);         // 身体在块左侧
      if (rightGap >= -0.6 && rightGap <= 3) {
        const o = this._wallRes || (this._wallRes = { faceX: 0, dir: 0, topY: 0 });
        o.faceX = s.x; o.dir = 1; o.topY = top;
        return o;
      }
      const leftGap = b.x - (s.x + s.w);          // 身体在块右侧
      if (leftGap >= -0.6 && leftGap <= 3) {
        const o = this._wallRes || (this._wallRes = { faceX: 0, dir: 0, topY: 0 });
        o.faceX = s.x + s.w; o.dir = -1; o.topY = top;
        return o;
      }
    }
    return null;
  }

  // 可爬的墙（按住爬行贴着墙就能往上爬）：
  //  · 任何「真实挡在身体侧面」的实心块 / 夯实崖壁都算：矮台阶、地面崖壁、浮空踏板侧面都能爬；
  //  · 脚底必须低于块顶（站在块顶面或同高平台边缘不算贴墙，不会误抓脚下的地面）；
  //  · 身体整个在块底下（块悬在头顶上方）时：净空 < 14 的矮缝贴地钻过去、不抓墙；
  //    块底离头顶超过 28 的太高够不着、也不抓；只有浮在头顶上方十几到三十几像素的踏板/浮台侧面才抓。
  // 返回 { faceX, dir, topY }：dir = -1 墙在左侧（往上爬后向左翻），+1 墙在右侧
  // 崖壁块沿用上方平台的顶面作为可翻上的高度，这样掉在崖壁中段也能一路爬回平台
  touchingClimbWall(b) {
    const feet = b.y + b.h;
    for (const s of this.blocks) {
      if (s.kind === 'gate') continue;           // 闸门是铁栅栏，爬不上去
      const top = s.kind === 'cliff' ? (s.climbTop != null ? s.climbTop : s.y) : s.y;
      if (feet <= top + 0.5) continue;           // 脚已经站到顶面（含平台边缘）之上
      if (b.y >= s.y + s.h) {                    // 整个身体都在块的下面
        const clearance = feet - (s.y + s.h);    // 脚底到块底的净空（块在头顶上方时为正）
        const gapAboveHead = b.y - (s.y + s.h);  // 头顶到块底的距离（块底比头顶高多少）
        if (clearance < 14 || gapAboveHead > 28) continue;
      }
      const rightGap = s.x - (b.x + b.w);         // 身体在块左侧
      if (rightGap >= -0.6 && rightGap <= 3) {
        const o = this._wallRes || (this._wallRes = { faceX: 0, dir: 0, topY: 0 });
        o.faceX = s.x; o.dir = 1; o.topY = top;
        return o;
      }
      const leftGap = b.x - (s.x + s.w);          // 身体在块右侧
      if (leftGap >= -0.6 && leftGap <= 3) {
        const o = this._wallRes || (this._wallRes = { faceX: 0, dir: 0, topY: 0 });
        o.faceX = s.x + s.w; o.dir = -1; o.topY = top;
        return o;
      }
    }
    return null;
  }

  // 该区域是否没有实心块（用于站起时检查头顶空间）
  rectFree(x, y, w, h) {
    const x2 = x + w, y2 = y + h;
    const blocks = this.blocks;
    for (let i = 0; i < blocks.length; i++) {
      const s = blocks[i];
      if (x < s.x + s.w && x2 > s.x && y < s.y + s.h && y2 > s.y) return false;
    }
    return true;
  }

  touchesSpike(b) {
    const x = b.x + 2, y = b.y + 3, x2 = x + b.w - 4, y2 = y + b.h - 4;
    const spikes = this.spikes;
    for (let i = 0; i < spikes.length; i++) {
      const s = spikes[i];
      if (x < s.x + s.w && x2 > s.x && y < s.y + s.h && y2 > s.y) return true;
    }
    return false;
  }

  inGoal(b) {
    const g = this.goal;
    return b.x + b.w > g.x && b.x < g.x + g.w && b.y + b.h > g.y && b.y < g.y + g.h;
  }

  inCake(b) {
    for (const c of this.cakes) {
      if (c.got) continue;
      if (b.x + b.w > c.x - 6 && b.x < c.x + 6 && b.y + b.h > c.y - 11 && b.y < c.y + 1) return c.i;
    }
    return -1;
  }

  atCheckpoint(b, cp) {
    if (!cp) return false;
    return b.x + b.w > cp.x - 6 && b.x < cp.x + 28 && b.y + b.h > cp.y - 6 && b.y < cp.y + 24;
  }

  // 某个点是否落在实心块里（pad 用于把绳子半径算进去）
  pointInSolid(x, y, pad = 0) {
    for (const s of this.blocks) {
      if (x >= s.x - pad && x <= s.x + s.w + pad && y >= s.y - pad && y <= s.y + s.h + pad) return true;
    }
    return false;
  }

  // 绳段是否被平台挡住（沿线段采样，含绳子半径）
  ropeHits(x1, y1, x2, y2, pad = 0) {
    const len = Math.hypot(x2 - x1, y2 - y1);
    const steps = Math.max(2, Math.ceil(len / 3));
    for (let i = 1; i < steps; i++) {
      const t = i / steps;
      if (this.pointInSolid(x1 + (x2 - x1) * t, y1 + (y2 - y1) * t, pad)) return true;
    }
    return false;
  }

  // 这条线段「真正穿过」了哪些方块（只认实际穿过的，避免绕到远处的方块上）
  ropeBlockers(x1, y1, x2, y2, pad = 0) {
    const len = Math.hypot(x2 - x1, y2 - y1);
    const steps = Math.max(2, Math.ceil(len / 3));
    const out = [];
    for (let i = 1; i < steps; i++) {
      const t = i / steps;
      const x = x1 + (x2 - x1) * t;
      const y = y1 + (y2 - y1) * t;
      for (const s of this.blocks) {
        if (out.indexOf(s) >= 0) continue;
        if (x >= s.x - pad && x <= s.x + s.w + pad && y >= s.y - pad && y <= s.y + s.h + pad) out.push(s);
      }
    }
    return out;
  }

  // 被这条线段穿过的方块的四个外角（绳子可以绕的拐点）
  ropeCorners(x1, y1, x2, y2, pad = 2.8) {
    const out = [];
    const list = this.ropeBlockers(x1, y1, x2, y2, 0);
    for (const s of list) {
      out.push({ x: s.x - pad, y: s.y - pad });
      out.push({ x: s.x + s.w + pad, y: s.y - pad });
      out.push({ x: s.x - pad, y: s.y + s.h + pad });
      out.push({ x: s.x + s.w + pad, y: s.y + s.h + pad });
    }
    return out;
  }

  segmentBlocked(x1, y1, x2, y2) {
    const len = Math.hypot(x2 - x1, y2 - y1);
    const steps = Math.max(2, Math.ceil(len / 5));
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const x = x1 + (x2 - x1) * t;
      const y = y1 + (y2 - y1) * t;
      for (const s of this.blocks) {
        if (x > s.x + 1 && x < s.x + s.w - 1 && y > s.y + 1 && y < s.y + s.h - 1) return true;
      }
    }
    return false;
  }

  probePoint(x, y, r) {
    for (const s of this.blocks) {
      if (x + r < s.x || x - r > s.x + s.w) continue;
      if (y + r < s.y || y - r > s.y + s.h) continue;
      const cx = Math.max(s.x, Math.min(x, s.x + s.w));
      const cy = Math.max(s.y, Math.min(y, s.y + s.h));
      let dx = x - cx;
      let dy = y - cy;
      const d = Math.hypot(dx, dy);
      if (d > r) continue;
      if (d < 0.0001) {
        const left = x - s.x;
        const right = s.x + s.w - x;
        const up = y - s.y;
        const down = s.y + s.h - y;
        const m = Math.min(left, right, up, down);
        if (m === up) return { x: 0, y: -(r + m) };
        if (m === down) return { x: 0, y: r + m };
        if (m === left) return { x: -(r + m), y: 0 };
        return { x: r + m, y: 0 };
      }
      const k = (r - d) / d;
      return { x: dx * k, y: dy * k };
    }
    return null;
  }

  pushNode(n, radius) {
    for (const s of this.blocks) {
      if (n.x + radius < s.x || n.x - radius > s.x + s.w) continue;
      if (n.y + radius < s.y || n.y - radius > s.y + s.h) continue;

      const cx = Math.max(s.x, Math.min(n.x, s.x + s.w));
      const cy = Math.max(s.y, Math.min(n.y, s.y + s.h));
      let dx = n.x - cx;
      let dy = n.y - cy;
      let d = Math.hypot(dx, dy);

      if (d > radius) continue;
      if (d < 0.0001) {
        const left = n.x - s.x;
        const right = s.x + s.w - n.x;
        const up = n.y - s.y;
        const down = s.y + s.h - n.y;
        const m = Math.min(left, right, up, down);
        if (m === up) { n.y = s.y - radius; n.py = n.y; }
        else if (m === down) { n.y = s.y + s.h + radius; n.py = n.y; }
        else if (m === left) { n.x = s.x - radius; n.px = n.x; }
        else { n.x = s.x + s.w + radius; n.px = n.x; }
        continue;
      }

      const nx = dx / d;
      const ny = dy / d;
      n.x = cx + nx * radius;
      n.y = cy + ny * radius;
      // 与地面摩擦：直接改写上一帧位置，抵消切向速度
      n.px = n.x - (n.x - n.px) * 0.55;
      n.py = n.y - (n.y - n.py) * 0.55;
    }
  }
}
