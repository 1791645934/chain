// 高清卡通渲染：全部用平滑矢量绘制（渐变、圆角、曲线），不再使用像素块

// —— 吃蛋糕小表情状态 ——
// main.js 在吃到蛋糕时把 p.eatT 设为约 1.35 秒并逐帧衰减；这里换算成渲染用的进度与包络：
// 返回 { u: 0~1 总进度, env: 0~1 平滑淡入淡出包络, el: 已过去秒数, dur: 总时长 }；没在吃时返回 null
function eatState(p) {
  if (!p || !(p.eatT > 0)) return null;
  const dur = p.eatDur || 1.35;
  const el = dur - p.eatT;
  const u = Math.max(0, Math.min(1, el / dur));
  const raw = Math.max(0, Math.min(1, Math.min(el / 0.09, p.eatT / 0.2)));
  return { u, env: raw * raw * (3 - 2 * raw), el, dur };
}

const Render = {
  skyCache: new WeakMap(),
  bgCache: new WeakMap(),        // 背景光晕 / 天体的径向渐变按主题缓存（translate 到天体位置复用）
  _shadeCache: new Map(),        // shade() 结果缓存：颜色字符串不再每帧重复拼接（避免 GC 抖动）

  shade(hex, k) {
    const key = hex + '|' + k;
    const hit = this._shadeCache.get(key);
    if (hit !== undefined) return hit;
    const n = parseInt(hex.slice(1), 16);
    let r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    if (k > 0) { r += (255 - r) * k; g += (255 - g) * k; b += (255 - b) * k; }
    else { r *= 1 + k; g *= 1 + k; b *= 1 + k; }
    const out = `rgb(${r | 0},${g | 0},${b | 0})`;
    if (this._shadeCache.size > 512) this._shadeCache.clear();
    this._shadeCache.set(key, out);
    return out;
  },

  roundRect(ctx, x, y, w, h, r) {
    const rr = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.arcTo(x + w, y, x + w, y + h, rr);
    ctx.arcTo(x + w, y + h, x, y + h, rr);
    ctx.arcTo(x, y + h, x, y, rr);
    ctx.arcTo(x, y, x + w, y, rr);
    ctx.closePath();
  },

  background(ctx, level, cam, time, W = 480, H = 270) {
    const th = level.theme;

    let g = this.skyCache.get(th);
    if (!g) {
      g = ctx.createLinearGradient(0, 0, 0, H);
      g.addColorStop(0, th.sky[0]);
      g.addColorStop(0.55, th.sky[1]);
      g.addColorStop(1, th.sky[2]);
      this.skyCache.set(th, g);
    }
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);

    const deco = th.deco || 'sun';

    // 光晕与天体（径向渐变按主题缓存一次，用 translate 移到天体位置：不再每帧新建 2 个渐变对象）
    const sunX = 358 - cam.x * 0.05;
    const sunY = 64 - cam.y * 0.06;
    let bgc = this.bgCache.get(th);
    if (!bgc) {
      const rg = ctx.createRadialGradient(0, 0, 2, 0, 0, 96);
      rg.addColorStop(0, th.glow);
      rg.addColorStop(1, 'rgba(255,255,255,0)');
      const disc = ctx.createRadialGradient(-4, -5, 1, 0, 0, 14);
      disc.addColorStop(0, deco === 'crystals' ? '#dff2ff' : '#fffdf2');
      disc.addColorStop(0.55, deco === 'crystals' ? '#a9d8ff' : '#ffe9ae');
      disc.addColorStop(1, deco === 'crystals' ? 'rgba(140,200,255,0)' : 'rgba(255,214,140,0)');
      bgc = { glow: rg, disc };
      this.bgCache.set(th, bgc);
    }
    ctx.save();
    ctx.translate(sunX, sunY);
    ctx.fillStyle = bgc.glow;
    ctx.fillRect(-96, -96, 192, 192);
    ctx.beginPath();
    ctx.arc(0, 0, deco === 'crystals' ? 9 : 13, 0, Math.PI * 2);
    ctx.fillStyle = bgc.disc;
    ctx.fill();
    ctx.restore();

    if (deco === 'stars') {
      for (let i = 0; i < 40; i++) {
        const x = ((i * 97) % W) - cam.x * 0.04;
        const y = ((i * 53) % 140) - cam.y * 0.07;
        const tw = 0.25 + 0.55 * Math.abs(Math.sin(time * 1.2 + i * 0.7));
        ctx.fillStyle = 'rgba(225,238,255,' + tw + ')';
        ctx.beginPath();
        ctx.arc(((x % W) + W) % W, y, i % 7 === 0 ? 1.3 : 0.8, 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (deco === 'embers') {
      for (let i = 0; i < 20; i++) {
        const x = ((i * 131) % 500) - cam.x * 0.06 - time * 4;
        const y = 210 - ((time * 14 + i * 37) % 200) - cam.y * 0.06;
        const a = 0.10 + 0.12 * ((i % 3) / 3);
        ctx.fillStyle = 'rgba(255,196,140,' + a + ')';
        ctx.beginPath();
        ctx.arc(((x % 500) + 500) % 500 - 10, y, 1.6, 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (deco === 'leaves') {
      for (let i = 0; i < 16; i++) {
        const x = (((i * 167) % 540) - cam.x * 0.1 - time * 9 % 540 + 540) % 540 - 30;
        const y = ((i * 61) % 150) + 20 + Math.sin(time * 1.1 + i) * 8 - cam.y * 0.08;
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(Math.sin(time * 1.6 + i * 0.8) * 0.9);
        ctx.fillStyle = 'rgba(190,236,158,' + (0.16 + (i % 3) * 0.07) + ')';
        ctx.beginPath();
        ctx.ellipse(0, 0, 3.2, 1.4, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    } else if (deco === 'snow') {
      for (let i = 0; i < 34; i++) {
        const x = (((i * 139) % 520) - cam.x * 0.07 - time * 6 % 520 + 520) % 520 - 20;
        const y = ((time * (10 + (i % 5) * 3) + i * 53) % 300) - cam.y * 0.06;
        ctx.fillStyle = 'rgba(255,255,255,' + (0.25 + (i % 4) * 0.1) + ')';
        ctx.beginPath();
        ctx.arc(x, y, i % 6 === 0 ? 1.6 : 0.9, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 云 / 雾带
    ctx.fillStyle = th.cloud;
    for (let i = 0; i < 7; i++) {
      const base = i * 220;
      const x = ((base - cam.x * 0.12 - time * 5) % 1100 + 1100) % 1100 - 120;
      const y = 30 + ((i * 37) % 70) - cam.y * 0.1;
      this.cloud(ctx, x, y, 18 + (i % 3) * 8);
    }

    // 偶尔掠过的小鸟群（每隔一阵才飞过一群，有进出场淡入淡出）
    this.flyers(ctx, cam, time, W, H, deco);

    // 远山两层视差（平滑贝塞尔）
    this.hills(ctx, cam, 0.16, 116, th.hills[0], 150, 1.0);
    this.hills(ctx, cam, 0.32, 84, th.hills[1], 178, 0.85);

    if (deco === 'crystals') this.crystals(ctx, cam, time);

    // 偶尔出现的小蝴蝶（在近景草坡上方飘舞，出现 / 消失带淡入淡出）
    this.butterflies(ctx, cam, time, W, H, deco);
  },

  // 天空里偶尔飞过的小鸟群：3 组不同周期 / 方向 / 高度的 V 字小队，飞完一段就留一段空档
  flyers(ctx, cam, time, W, H, deco) {
    const dark = deco === 'stars' || deco === 'crystals';
    const col = deco === 'embers' ? 'rgba(74,44,50,.6)' : (dark ? 'rgba(206,224,255,.5)' : 'rgba(58,84,112,.55)');
    const flock = (period, dur, t0, dir, baseY, n, scale) => {
      const u = ((time + t0) % period) / dur;     // 0~1 在飞，>1 在空档（天空没有这只鸟）
      if (u >= 1) return;
      const env = Math.max(0, Math.min(1, Math.min(u * 8, (1 - u) * 8)));   // 进场 / 退场淡入淡出
      const busy = Math.sin(time * 0.7 + t0) * 0.5 + 0.5;                  // 偶尔扇得急、偶尔悠哉
      const travel = W + 220;
      const head = dir > 0 ? -110 + u * travel : W + 110 - u * travel;
      const ws = 4.2 * scale;
      ctx.save();
      ctx.strokeStyle = col;
      ctx.lineCap = 'round';
      ctx.lineWidth = 1.35 * Math.max(0.8, scale);
      ctx.globalAlpha = env;
      for (let i = 0; i < n; i++) {
        const row = Math.ceil(i / 2), sgn = i % 2 ? 1 : -1;
        const back = row * 9 * scale + (i === 0 ? 0 : 3 * scale);
        const bx = head - dir * back - cam.x * 0.07;
        const by = baseY + sgn * row * 5.5 * scale + Math.sin(time * 1.4 + i * 1.3 + t0) * 2.2 - cam.y * 0.05;
        const wf = Math.sin(time * (9 + busy * 2) + i * 1.1) * 2.8 * scale;
        ctx.beginPath();
        ctx.moveTo(bx - ws, by - wf);
        ctx.quadraticCurveTo(bx - ws * 0.42, by - wf * 0.25 - 0.6, bx, by);
        ctx.quadraticCurveTo(bx + ws * 0.42, by - wf * 0.25 - 0.6, bx + ws, by - wf);
        ctx.stroke();
      }
      ctx.restore();
    };
    flock(14, 6.5, 2.2, 1, 46, 3, 1.0);     // 大一点的 3 只小队，左 → 右
    flock(21, 7.0, 9.5, -1, 72, 2, 0.82);   // 中等 2 只，右 → 左
    flock(31, 5.5, 17.0, 1, 58, 1, 0.7);    // 远处孤零零 1 只
  },

  // 近景小蝴蝶：每只按自己的周期出现 / 消失（sin 包络），在草坡上方绕 8 字慢慢飘
  butterflies(ctx, cam, time, W, H, deco) {
    const dark = deco === 'stars' || deco === 'crystals';
    const snow = deco === 'snow';
    const cols = dark
      ? [['rgba(190,230,255,.88)', 'rgba(150,190,255,.88)'], ['rgba(255,214,170,.88)', 'rgba(255,170,120,.88)'], ['rgba(214,196,255,.88)', 'rgba(170,150,255,.88)']]
      : snow
        ? [['rgba(255,255,255,.92)', 'rgba(205,230,255,.92)'], ['rgba(214,238,255,.92)', 'rgba(170,210,255,.92)'], ['rgba(255,240,246,.92)', 'rgba(255,206,226,.92)']]
        : [['rgba(255,170,210,.92)', 'rgba(255,214,140,.92)'], ['rgba(255,236,150,.92)', 'rgba(255,190,120,.92)'], ['rgba(170,214,255,.92)', 'rgba(190,170,255,.92)']];
    const specs = [
      { per: 13, dur: 9.5, ph: 1.0, xr: [0.10, 0.34], yr: [160, 184], sc: 1.0 },
      { per: 17, dur: 11.0, ph: 5.2, xr: [0.42, 0.70], yr: [146, 172], sc: 0.85 },
      { per: 23, dur: 12.0, ph: 12.0, xr: [0.70, 0.94], yr: [164, 188], sc: 0.92 }
    ];
    for (let k = 0; k < specs.length; k++) {
      const sp = specs[k];
      const u = ((time + sp.ph) % sp.per) / sp.dur;
      if (u >= 1) continue;
      const env = Math.sin(u * Math.PI);          // 0 → 1 → 0：淡入、飞一阵、淡出
      if (env < 0.03) continue;
      const ux = (sp.xr[0] + (sp.xr[1] - sp.xr[0]) * (0.5 + 0.5 * Math.sin(time * 0.55 + k * 2.1))) * W;
      const uy = (sp.yr[0] + sp.yr[1]) * 0.5 + Math.sin(time * 1.9 + k * 1.7) * (sp.yr[1] - sp.yr[0]) * 0.5 + Math.cos(time * 1.1 + k) * 4;
      const bx = ux - cam.x * 0.18;
      const by = uy - cam.y * 0.06;
      const flap = Math.abs(Math.sin(time * (11 + k * 1.5) + k));
      const tilt = Math.cos(time * 0.9 + k * 1.3) * 0.5;
      const sc = sp.sc * (0.6 + 0.4 * env);
      ctx.save();
      ctx.globalAlpha = Math.min(1, env * 1.6);
      ctx.translate(bx, by);
      ctx.rotate(tilt);
      ctx.scale(sc, sc);
      ctx.fillStyle = cols[k][0];
      ctx.beginPath();
      ctx.ellipse(-3.2 * flap - 0.6, -1.4, 3.4 * (0.45 + 0.55 * flap), 2.6, -0.5, 0, Math.PI * 2);
      ctx.ellipse(3.2 * flap + 0.6, -1.4, 3.4 * (0.45 + 0.55 * flap), 2.6, 0.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = cols[k][1];
      ctx.beginPath();
      ctx.ellipse(-2.6 * flap - 0.4, 1.6, 2.4 * (0.45 + 0.55 * flap), 1.9, -0.3, 0, Math.PI * 2);
      ctx.ellipse(2.6 * flap + 0.4, 1.6, 2.4 * (0.45 + 0.55 * flap), 1.9, 0.3, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = dark ? 'rgba(20,26,44,.85)' : 'rgba(70,50,60,.85)';
      ctx.beginPath();
      ctx.ellipse(0, 0, 0.9, 2.5, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  },

  cloud(ctx, x, y, r) {
    ctx.beginPath();
    ctx.ellipse(x, y, r, r * 0.62, 0, 0, Math.PI * 2);
    ctx.ellipse(x + r * 0.85, y - r * 0.22, r * 0.78, r * 0.58, 0, 0, Math.PI * 2);
    ctx.ellipse(x + r * 1.7, y + r * 0.05, r * 0.55, r * 0.42, 0, 0, Math.PI * 2);
    ctx.fill();
  },

  hills(ctx, cam, par, spacing, color, baseY, alpha) {
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.fillStyle = color;
    const offset = (cam.x * par) % spacing;
    const y = baseY - cam.y * par * 0.5;
    for (let i = -1; i < 8; i++) {
      const x = i * spacing - offset;
      ctx.beginPath();
      ctx.moveTo(x - spacing * 0.62, y + 140);
      ctx.bezierCurveTo(x - spacing * 0.3, y + 40, x - spacing * 0.2, y - 60, x, y - 72);
      ctx.bezierCurveTo(x + spacing * 0.2, y - 60, x + spacing * 0.3, y + 40, x + spacing * 0.62, y + 140);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  },

  crystals(ctx, cam, time) {
    const cache = this._crystalGrads || (this._crystalGrads = []);
    for (let i = 0; i < 7; i++) {
      const x = ((i * 173) % 620) - cam.x * 0.26 - 40;
      const h = 26 + (i * 13) % 36;
      const y = 214 - cam.y * 0.2;
      // 每根晶体的渐变形状固定（只随镜头平移）：按序缓存，translate 到位置复用
      let g = cache[i];
      if (!g) {
        g = ctx.createLinearGradient(0, -h, 0, 0);
        g.addColorStop(0, 'rgba(180,225,255,.28)');
        g.addColorStop(1, 'rgba(120,180,255,0)');
        cache[i] = g;
      }
      ctx.save();
      ctx.translate(x, y);
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.moveTo(-5, 0);
      ctx.quadraticCurveTo(0, -h * 0.5, 2, -h);
      ctx.quadraticCurveTo(7, -h * 0.4, 10, 0);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = 'rgba(200,235,255,' + (0.06 + 0.04 * Math.sin(time * 1.4 + i)) + ')';
      ctx.beginPath();
      ctx.arc(4, -h * 0.7, 2.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  },

  // 深渊暗场：在世界坐标里画，跟随镜头与视口大小，不会错位
  abyss(ctx, world, cam, view) {
    const top = world.dangerY;
    const bottom = cam.y + view.h + 6;
    if (top > bottom) return;
    const deep = Math.max(top + 300, bottom);
    const g = ctx.createLinearGradient(0, top, 0, deep);
    g.addColorStop(0, 'rgba(8,10,18,0)');
    g.addColorStop(0.32, 'rgba(8,10,18,.9)');
    g.addColorStop(1, '#05060b');
    ctx.fillStyle = g;
    ctx.fillRect(cam.x - 6, top, view.w + 12, bottom - top);
  },

  fallMarker(ctx, p, time) {
    const pulse = 0.5 + 0.5 * Math.sin(time * 5);
    const x = Math.round(p.x + p.w / 2);
    const y = Math.round(p.y - 13);
    ctx.fillStyle = 'rgba(255,206,140,' + (0.35 + pulse * 0.3) + ')';
    ctx.beginPath();
    ctx.moveTo(x - 3, y);
    ctx.lineTo(x + 3, y);
    ctx.lineTo(x, y + 4);
    ctx.closePath();
    ctx.fill();
  },

  blocks(ctx, world, cam, time) {
    const L = cam.x - 40, R = cam.x + 760, T = cam.y - 60, B = cam.y + 360;
    const th = world.def.theme.ground;

    for (const s of world.blocks) {
      if (s.kind !== 'cliff') continue;
      if (s.x > R || s.x + s.w < L || s.y > B || s.y + s.h < T) continue;
      this.cliff(ctx, s, th);
    }

    for (const s of world.blocks) {
      if (s.kind === 'cliff' || s.kind === 'gate' || s.kind === 'lift') continue;   // 闸门/触发平台单独画
      if (s.x > R || s.x + s.w < L || s.y > B || s.y + s.h < T) continue;
      this.platform(ctx, s, th, time);
    }

    // 机关闸门（铁栅栏；打开时收起）与机关板
    for (const g of (world.gates || [])) {
      if (g.x > R || g.x + g.w < L || g.y > B || g.y + g.h < T) continue;
      this.gate(ctx, g, time);
    }
    for (const p of (world.plates || [])) {
      if (p.x > R || p.x + p.w < L || p.y > B + 20 || p.y < T - 20) continue;
      this.plate(ctx, p, time);
    }
    // 触发平台（未激活画虚线轮廓，激活后是实体平台）
    for (const l of (world.lifts || [])) {
      if (l.x > R || l.x + l.w < L || l.y > B || l.y + l.h < T) continue;
      this.lift(ctx, l, th, time);
    }

    for (const sp of world.spikes) {
      if (sp.x > R || sp.x + sp.w < L) continue;
      this.spikes(ctx, sp);
    }
  },

  // 机关闸门：关闭 = 石框铁栅栏 + 红色锁灯；打开 = 只留顶部滑槽和绿色微光
  gate(ctx, g, time) {
    const x = g.x, y = g.y, w = g.w, h = g.h;
    ctx.save();
    if (g.open) {
      ctx.fillStyle = 'rgba(143,227,182,.14)';
      ctx.fillRect(x + 1, y, w - 2, h);
      ctx.fillStyle = '#5b4a3a';
      ctx.fillRect(x - 1, y - 2, w + 2, 4);
      ctx.fillStyle = 'rgba(143,227,182,.85)';
      ctx.fillRect(x + 3, y + 1.5, w - 6, 1.4);
      ctx.restore();
      return;
    }
    ctx.fillStyle = '#3d3550';
    ctx.fillRect(x - 1, y - 1, w + 2, 3);
    ctx.fillRect(x - 1, y + h - 3, w + 2, 3);
    const bars = Math.max(3, Math.round(w / 6));
    for (let i = 0; i < bars; i++) {
      const bx = x + 2 + (i * (w - 4)) / Math.max(1, bars - 1);
      ctx.fillStyle = '#8a93ad';
      ctx.fillRect(bx - 1.4, y + 1, 2.8, h - 2);
      ctx.fillStyle = 'rgba(255,255,255,.3)';
      ctx.fillRect(bx - 1.4, y + 1, 1, h - 2);
    }
    ctx.fillStyle = '#6b748f';
    ctx.fillRect(x + 1, y + h * 0.32, w - 2, 2.4);
    ctx.fillRect(x + 1, y + h * 0.68, w - 2, 2.4);
    const pulse = 0.5 + 0.5 * Math.sin(time * 5);
    ctx.fillStyle = 'rgba(255,110,110,' + (0.6 + pulse * 0.4) + ')';
    ctx.beginPath();
    ctx.arc(x + w / 2, y + 5, 2.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  },

  // 机关板：木箱压上去就亮绿，闸门随之升起
  plate(ctx, p, time) {
    const x = p.x, y = p.y, w = p.w;
    const pulse = 0.5 + 0.5 * Math.sin(time * 4);
    ctx.save();
    ctx.fillStyle = p.pressed ? '#3f8f6f' : '#4b4464';
    this.roundRect(ctx, x, y - 5, w, 6, 2);
    ctx.fill();
    ctx.fillStyle = p.pressed ? '#8fe3b6' : 'rgba(120,220,255,' + (0.55 + pulse * 0.35) + ')';
    this.roundRect(ctx, x + 3, y - 7 - (p.pressed ? 0 : 1.2), w - 6, 4, 1.6);
    ctx.fill();
    if (!p.pressed) {
      ctx.fillStyle = 'rgba(140,230,255,' + (0.4 + pulse * 0.35) + ')';
      ctx.beginPath();
      ctx.moveTo(x + w / 2 - 3.2, y - 15);
      ctx.lineTo(x + w / 2 + 3.2, y - 15);
      ctx.lineTo(x + w / 2, y - 10.5);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  },

  // 触发平台：待机时是一圈脉动的虚线轮廓；机关板被压住后浮现为实体平台并带青色亮边
  lift(ctx, l, th, time) {
    const x = l.x, y = l.y, w = l.w, h = l.h;
    const pulse = 0.5 + 0.5 * Math.sin(time * 4);
    ctx.save();
    if (!l.active) {
      ctx.fillStyle = 'rgba(120,220,255,' + (0.04 + pulse * 0.03) + ')';
      ctx.fillRect(x, y, w, h);
      ctx.strokeStyle = 'rgba(120,220,255,' + (0.22 + pulse * 0.2) + ')';
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
      ctx.restore();
      return;
    }
    this.platform(ctx, l, th, time);
    ctx.strokeStyle = 'rgba(140,230,255,' + (0.55 + pulse * 0.35) + ')';
    ctx.lineWidth = 1.2;
    ctx.strokeRect(x + 0.6, y + 0.6, w - 1.2, h - 1.2);
    ctx.restore();
  },

  // 高墙（tag='wall'）：比跳跃极限还高、只能贴墙按爬行爬上去的垂直墙，两侧有亮色落脚点
  wallBlock(ctx, s, th, time) {
    const x = s.x, y = s.y, w = s.w, h = s.h;
    // 静态高墙：渐变按方块缓存（坐标只与方块自身位置有关），不再每帧重建
    let g = s._wGrad;
    if (!g) {
      g = ctx.createLinearGradient(0, y, 0, y + h);
      g.addColorStop(0, this.shade(th.cliff || '#2a2438', 0.34));
      g.addColorStop(1, this.shade(th.cliff || '#2a2438', -0.1));
      s._wGrad = g;
    }
    ctx.save();
    this.roundRect(ctx, x, y, w, h, 3);
    ctx.fillStyle = g;
    ctx.fill();
    ctx.strokeStyle = 'rgba(0,0,0,.24)';
    ctx.lineWidth = 1;
    for (let by = y + 16; by < y + h - 4; by += 16) {
      ctx.beginPath();
      ctx.moveTo(x + 2, by);
      for (let bx = x + 2; bx < x + w - 2; bx += 14) {
        ctx.quadraticCurveTo(bx + 7, by + 3, Math.min(x + w - 2, bx + 14), by);
      }
      ctx.stroke();
    }
    ctx.fillStyle = th.top;
    this.roundRect(ctx, x, y, w, 5, 2.5);
    ctx.fill();
    ctx.fillStyle = th.edge;
    ctx.fillRect(x + 2, y + 1, w - 4, 1.2);
    for (let i = 0, cy = y + 15; cy < y + h - 8; cy += 14, i++) {
      const hx = x + (i % 2 ? w - 7 : 7);
      ctx.fillStyle = 'rgba(255,236,180,' + (0.5 + 0.25 * Math.sin(time * 3 + i)) + ')';
      ctx.beginPath();
      ctx.ellipse(hx, cy, 2.2, 1.5, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  },

  platform(ctx, s, th, time) {
    if (s.tag === 'wall') { this.wallBlock(ctx, s, th, time); return; }
    const x = s.x, y = s.y, w = s.w, h = s.h;
    // 静态平台：渐变按方块缓存，不再每帧重建
    let g = s._pGrad;
    if (!g) {
      g = ctx.createLinearGradient(0, y, 0, y + h);
      g.addColorStop(0, shadeMid(th.body));
      g.addColorStop(1, this.shade(th.body, -0.28));
      s._pGrad = g;
    }

    ctx.save();
    this.roundRect(ctx, x, y, w, h, Math.min(4, h / 2));
    ctx.fillStyle = g;
    ctx.fill();

    // 顶部土层：亮边 + 草皮
    ctx.beginPath();
    ctx.moveTo(x + 2, y + 1);
    ctx.lineTo(x + w - 2, y + 1);
    ctx.quadraticCurveTo(x + w - 1, y + 1, x + w - 1, y + 2.5);
    ctx.lineTo(x + w - 1, y + 4.5);
    ctx.lineTo(x + 1, y + 4.5);
    ctx.lineTo(x + 1, y + 2.5);
    ctx.quadraticCurveTo(x + 1, y + 1, x + 2, y + 1);
    ctx.closePath();
    ctx.fillStyle = th.top;
    ctx.fill();
    ctx.fillStyle = th.edge;
    ctx.fillRect(x + 2, y + 1, w - 4, 1);

    // 草叶
    ctx.fillStyle = th.edge;
    for (let gx = x + 6; gx < x + w - 5; gx += 15) {
      const sway = Math.sin(time * 1.6 + gx * 0.15) * 0.7;
      ctx.beginPath();
      ctx.moveTo(gx, y + 1);
      ctx.quadraticCurveTo(gx + 1 + sway, y - 3, gx + 2 + sway, y - 5);
      ctx.quadraticCurveTo(gx + 2.4, y - 2, gx + 3, y + 1);
      ctx.closePath();
      ctx.fill();
    }

    // 石纹
    ctx.fillStyle = 'rgba(255,255,255,.05)';
    for (let bx = x + 8; bx < x + w - 8; bx += 22) {
      ctx.beginPath();
      ctx.ellipse(bx, y + h * 0.55, 5, 2, 0.3, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  },

  cliff(ctx, s, th) {
    let g = s._cGrad;
    if (!g) {
      g = ctx.createLinearGradient(0, s.y, 0, s.y + s.h);
      g.addColorStop(0, th.cliff || '#20202e');
      g.addColorStop(1, this.shade(th.cliff || '#20202e', -0.35));
      s._cGrad = g;
    }
    ctx.fillStyle = g;
    ctx.fillRect(s.x, s.y, s.w, s.h);

    ctx.save();
    ctx.beginPath();
    ctx.rect(s.x, s.y, s.w, s.h);
    ctx.clip();
    ctx.strokeStyle = 'rgba(0,0,0,.16)';
    ctx.lineWidth = 1;
    for (let by = s.y + 18; by < s.y + s.h; by += 30) {
      ctx.beginPath();
      ctx.moveTo(s.x, by);
      for (let bx = s.x; bx < s.x + s.w; bx += 34) {
        ctx.quadraticCurveTo(bx + 17, by + 5, bx + 34, by);
      }
      ctx.stroke();
    }
    ctx.fillStyle = 'rgba(255,255,255,.045)';
    for (let bx = s.x + 5; bx < s.x + s.w - 4; bx += 26) {
      ctx.fillRect(bx, s.y + 8, 2, s.h - 16);
    }
    ctx.restore();
  },

  spikes(ctx, sp) {
    const step = 9;
    let g = sp._sGrad;
    if (!g) {
      g = ctx.createLinearGradient(0, sp.y - 2, 0, sp.y + sp.h);
      g.addColorStop(0, '#eef4ff');
      g.addColorStop(0.5, '#b7c5dd');
      g.addColorStop(1, '#7d8aa8');
      sp._sGrad = g;
    }
    ctx.fillStyle = g;
    for (let x = sp.x; x < sp.x + sp.w - 1; x += step) {
      ctx.beginPath();
      ctx.moveTo(x, sp.y + sp.h);
      ctx.lineTo(x + step / 2, sp.y - 2);
      ctx.lineTo(x + step, sp.y + sp.h);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = 'rgba(30,36,56,.35)';
      ctx.lineWidth = 0.6;
      ctx.stroke();
    }
    ctx.fillStyle = '#2a2038';
    this.roundRect(ctx, sp.x, sp.y + sp.h - 2.5, sp.w, 2.5, 1.2);
    ctx.fill();
  },

  goal(ctx, world, time, arrived) {
    const g = world.goal;
    const x = g.x, y = g.y, w = g.w, h = g.h;
    const pulse = 0.5 + 0.5 * Math.sin(time * 3);

    // 门口柔光：径向渐变按关卡缓存（呼吸脉冲改用 globalAlpha 相乘），不再每帧新建
    let glow = world._goalGlow;
    if (!glow) {
      glow = ctx.createRadialGradient(x + w / 2, y + h * 0.55, 4, x + w / 2, y + h * 0.55, w * 0.95);
      glow.addColorStop(0, 'rgba(255,226,150,1)');
      glow.addColorStop(1, 'rgba(255,226,150,0)');
      world._goalGlow = glow;
    }
    ctx.save();
    ctx.globalAlpha = 0.28 + pulse * 0.16;
    ctx.fillStyle = glow;
    ctx.fillRect(x - w, y - 26, w * 3, h + 52);
    ctx.restore();

    // 门框（圆拱）
    ctx.save();
    this.roundRect(ctx, x, y + 4, w, h - 4, 8);
    ctx.fillStyle = 'rgba(255,232,170,' + (0.18 + pulse * 0.14) + ')';
    ctx.fill();
    this.roundRect(ctx, x, y + 4, w, h - 4, 8);
    ctx.strokeStyle = '#2b2338';
    ctx.lineWidth = 4;
    ctx.stroke();

    ctx.strokeStyle = 'rgba(255,212,121,' + (0.5 + pulse * 0.3) + ')';
    ctx.lineWidth = 1.4;
    this.roundRect(ctx, x + 4, y + 8, w - 8, h - 8, 6);
    ctx.stroke();
    ctx.restore();

    // 指示灯
    for (let i = 0; i < 2; i++) {
      const on = arrived[i];
      const cx = x + 12 + i * 15;
      if (on) {
        let lamps = world._goalLamps || (world._goalLamps = [null, null]);
        let rg = lamps[i];
        if (!rg) {
          rg = ctx.createRadialGradient(cx, y - 2, 0, cx, y - 2, 8);
          rg.addColorStop(0, 'rgba(143,227,182,.55)');
          rg.addColorStop(1, 'rgba(143,227,182,0)');
          lamps[i] = rg;
        }
        ctx.fillStyle = rg;
        ctx.beginPath();
        ctx.arc(cx, y - 2, 8, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = on ? '#8fe3b6' : '#4a4258';
      ctx.beginPath();
      ctx.arc(cx, y - 2, 3, 0, Math.PI * 2);
      ctx.fill();
    }
  },

  checkpoint(ctx, cp, on, time) {
    if (!cp) return;
    const x = cp.x, y = cp.y;
    ctx.save();
    ctx.strokeStyle = '#6a5f86';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x, y - 26);
    ctx.stroke();
    const fl = Math.sin(time * 4) * 1.5;
    ctx.beginPath();
    ctx.moveTo(x + 1, y - 26);
    ctx.quadraticCurveTo(x + 8, y - 25 + fl, x + 13, y - 22 + fl);
    ctx.quadraticCurveTo(x + 8, y - 19 + fl, x + 1, y - 18);
    ctx.closePath();
    ctx.fillStyle = on ? '#ffd479' : '#5a5f7a';
    ctx.fill();
    if (on) {
      let rg = cp._glow;
      if (!rg) {
        rg = ctx.createRadialGradient(x + 6, y - 22, 0, x + 6, y - 22, 12);
        rg.addColorStop(0, 'rgba(255,212,121,.35)');
        rg.addColorStop(1, 'rgba(255,212,121,0)');
        cp._glow = rg;
      }
      ctx.fillStyle = rg;
      ctx.beginPath();
      ctx.arc(x + 6, y - 22, 12, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  },

  cake(ctx, c, time) {
    const bob = Math.sin(time * 3 + c.i * 1.7) * 1.4;
    const x = c.x, y = c.y + bob;
    if (c.got) {
      ctx.fillStyle = 'rgba(255,226,140,.5)';
      for (let i = 0; i < 3; i++) {
        const a = time * 2 + i * 2.1;
        ctx.beginPath();
        ctx.arc(x + Math.cos(a) * 3.5, y - 8 + Math.sin(a) * 2, 0.9, 0, Math.PI * 2);
        ctx.fill();
      }
      return;
    }
    ctx.save();
    // 柔光渐变按蛋糕缓存（相对坐标 + translate 到蛋糕位置），不再每帧新建
    let glow = c._glow;
    if (!glow) {
      glow = ctx.createRadialGradient(0, -6, 1, 0, -6, 11);
      glow.addColorStop(0, 'rgba(255,226,150,.35)');
      glow.addColorStop(1, 'rgba(255,226,150,0)');
      c._glow = glow;
    }
    ctx.translate(x, y);
    ctx.fillStyle = glow;
    ctx.fillRect(-12, -18, 24, 24);
    ctx.translate(-x, -y);

    // 盘子
    ctx.fillStyle = 'rgba(0,0,0,.18)';
    ctx.beginPath();
    ctx.ellipse(x, y - 0.5, 6.4, 1.6, 0, 0, Math.PI * 2);
    ctx.fill();

    // 蛋糕体
    this.roundRect(ctx, x - 5, y - 7, 10, 7, 2);
    ctx.fillStyle = '#f8dfb2';
    ctx.fill();
    ctx.fillStyle = '#ffd9e2';
    ctx.beginPath();
    ctx.ellipse(x, y - 7, 5, 1.8, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#e0688a';
    ctx.fillRect(x - 5, y - 5.6, 10, 1.6);
    ctx.fillStyle = '#fff6e8';
    ctx.beginPath();
    ctx.ellipse(x, y - 9.2, 4.6, 1.8, 0, 0, Math.PI * 2);
    ctx.fill();

    // 樱桃
    ctx.fillStyle = '#ff5b6e';
    ctx.beginPath();
    ctx.arc(x, y - 11.6, 1.9, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,.7)';
    ctx.beginPath();
    ctx.arc(x - 0.6, y - 12.2, 0.6, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  },

  // 木箱：木纹 + 铁角，可以当垫脚平台
  crate(ctx, cr, time) {
    const x = cr.x, y = cr.y, w = cr.w, h = cr.h;
    ctx.save();
    ctx.fillStyle = 'rgba(0,0,0,.2)';
    ctx.beginPath();
    ctx.ellipse(x + w / 2, y + h + 0.5, w * 0.52, 1.8, 0, 0, Math.PI * 2);
    ctx.fill();

    // 竖直渐变只随 y 变化：木箱静止时直接复用缓存（被拿起 / 投掷移动时才按新 y 重建）
    let g = cr._g;
    if (!g || cr._gy !== y) {
      g = ctx.createLinearGradient(0, y, 0, y + h);
      g.addColorStop(0, '#c68a4c');
      g.addColorStop(0.55, '#a86f38');
      g.addColorStop(1, '#84521f');
      cr._g = g;
      cr._gy = y;
    }
    this.roundRect(ctx, x, y, w, h, 2.6);
    ctx.fillStyle = g;
    ctx.fill();
    ctx.strokeStyle = 'rgba(74,42,14,.9)';
    ctx.lineWidth = 1.1;
    ctx.stroke();

    ctx.strokeStyle = 'rgba(88,50,16,.75)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x + 1.6, y + h * 0.5);
    ctx.lineTo(x + w - 1.6, y + h * 0.5);
    ctx.moveTo(x + w * 0.5, y + 1.6);
    ctx.lineTo(x + w * 0.5, y + h - 1.6);
    ctx.stroke();

    ctx.fillStyle = 'rgba(255,232,190,.4)';
    this.roundRect(ctx, x + 2.2, y + 2, w - 4.4, 1.8, 1);
    ctx.fill();

    // 铁角
    ctx.fillStyle = 'rgba(70,56,44,.75)';
    for (const [cx2, cy2] of [[x + 2, y + 2], [x + w - 2, y + 2], [x + 2, y + h - 2], [x + w - 2, y + h - 2]]) {
      ctx.beginPath();
      ctx.arc(cx2, cy2, 1.1, 0, Math.PI * 2);
      ctx.fill();
    }

    // 拿在手上时一圈微光，提示它正被角色举着
    if (cr.heldBy) {
      const rg = ctx.createRadialGradient(x + w / 2, y + h / 2, 2, x + w / 2, y + h / 2, 16);
      rg.addColorStop(0, 'rgba(255,224,160,.2)');
      rg.addColorStop(1, 'rgba(255,224,160,0)');
      ctx.fillStyle = rg;
      ctx.fillRect(x - 14, y - 14, w + 28, h + 28);
    }
    ctx.restore();
  },

  // 怪兽：紫色小怪，被木箱砸中会白闪 + 转星星
  monster(ctx, m, time) {
    const stun = m.stunT > 0;
    const blink = stun && Math.floor(m.stunT * 14) % 2 === 0;
    const bob = stun ? 0 : Math.abs(Math.sin(m.step)) * 1.5;
    const cx = m.x + m.w / 2;
    const by = m.y + m.h;
    const face = m.dir >= 0 ? 1 : -1;

    ctx.save();
    ctx.fillStyle = 'rgba(0,0,0,.22)';
    ctx.beginPath();
    ctx.ellipse(cx, by, m.w * 0.48, 1.9, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.translate(cx, by - bob);

    // 背刺
    ctx.fillStyle = blink ? '#f2eeff' : '#3f2b7a';
    for (let i = -1; i <= 1; i++) {
      const px = i * 5.4;
      ctx.beginPath();
      ctx.moveTo(px - 2.6, -m.h * 0.88);
      ctx.lineTo(px, -m.h - 3.6);
      ctx.lineTo(px + 2.6, -m.h * 0.88);
      ctx.closePath();
      ctx.fill();
    }

    // 脚
    ctx.fillStyle = '#33204f';
    const sw = Math.sin(m.step) * 1.7;
    ctx.beginPath();
    ctx.ellipse(-4 + sw, -1.4, 2.7, 1.9, 0, 0, Math.PI * 2);
    ctx.ellipse(4 - sw, -1.4, 2.7, 1.9, 0, 0, Math.PI * 2);
    ctx.fill();

    // 身体（局部坐标渐变，按体型/配色缓存：ctx 已平移到怪物位置，可跨帧复用）
    const mgs = this._monGrads || (this._monGrads = {});
    const mgk = m.h + (blink ? 'b' : 'n');
    let g = mgs[mgk];
    if (!g) {
      g = ctx.createLinearGradient(0, -m.h, 0, 0);
      if (blink) {
        g.addColorStop(0, '#ffffff');
        g.addColorStop(1, '#ded8ff');
      } else {
        g.addColorStop(0, '#9a7bf0');
        g.addColorStop(1, '#57399f');
      }
      mgs[mgk] = g;
    }
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.ellipse(0, -m.h * 0.52, m.w * 0.5, m.h * 0.52, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(38,24,66,.5)';
    ctx.lineWidth = 0.9;
    ctx.stroke();

    // 眼睛
    const ex = face * 2.2;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.ellipse(ex - 2.7, -m.h * 0.62, 2.4, 2.7, 0, 0, Math.PI * 2);
    ctx.ellipse(ex + 2.9, -m.h * 0.62, 2.4, 2.7, 0, 0, Math.PI * 2);
    ctx.fill();
    if (stun) {
      ctx.strokeStyle = '#3a2b56';
      ctx.lineWidth = 0.9;
      for (const bx of [ex - 2.7, ex + 2.9]) {
        ctx.beginPath();
        ctx.moveTo(bx - 1.3, -m.h * 0.62 - 1.3);
        ctx.lineTo(bx + 1.3, -m.h * 0.62 + 1.3);
        ctx.moveTo(bx + 1.3, -m.h * 0.62 - 1.3);
        ctx.lineTo(bx - 1.3, -m.h * 0.62 + 1.3);
        ctx.stroke();
      }
    } else {
      ctx.fillStyle = '#241a3a';
      ctx.beginPath();
      ctx.ellipse(ex - 2.7 + face * 0.7, -m.h * 0.62, 1.05, 1.45, 0, 0, Math.PI * 2);
      ctx.ellipse(ex + 2.9 + face * 0.7, -m.h * 0.62, 1.05, 1.45, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    // 嘴 + 小牙
    ctx.strokeStyle = '#2a1d44';
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    ctx.arc(face * 1.2, -m.h * 0.34, 2.1, 0.15 * Math.PI, 0.85 * Math.PI);
    ctx.stroke();
    ctx.fillStyle = '#fffaf0';
    ctx.beginPath();
    ctx.moveTo(face * 1.2 - 1.6, -m.h * 0.3);
    ctx.lineTo(face * 1.2 - 0.8, -m.h * 0.18);
    ctx.lineTo(face * 1.2, -m.h * 0.3);
    ctx.closePath();
    ctx.fill();

    ctx.restore();

    if (stun) {
      for (let i = 0; i < 3; i++) {
        const a = time * 5 + i * 2.1;
        const sx = cx + Math.cos(a) * 9;
        const sy = by - m.h - 6 + Math.sin(a) * 2.4;
        ctx.fillStyle = 'rgba(255,236,150,.92)';
        this.star(ctx, sx, sy, 2);
      }
      // 眩晕倒计时条：走完就会恢复巡逻
      const bw = m.w * 0.92;
      const frac = Math.max(0, Math.min(1, m.stunT / (m.stunMax || 3)));
      ctx.fillStyle = 'rgba(10,12,22,.55)';
      ctx.fillRect(cx - bw / 2, m.y - 15.5, bw, 2.6);
      ctx.fillStyle = '#ffe28c';
      ctx.fillRect(cx - bw / 2, m.y - 15.5, bw * frac, 2.6);
    }
  },

  star(ctx, x, y, r) {
    ctx.beginPath();
    for (let i = 0; i < 10; i++) {
      const a = -Math.PI / 2 + i * Math.PI / 5;
      const rr = i % 2 ? r * 0.44 : r;
      const px = x + Math.cos(a) * rr;
      const py = y + Math.sin(a) * rr;
      if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();
  },

  // 轻量动作特效：起跳/落地的小尘土（parts）+ 小冲击环（rings），数据由 main.js 维护
  fx(ctx, parts, rings) {
    if (rings && rings.length) {
      ctx.save();
      for (const r of rings) {
        const k = Math.max(0, Math.min(1, r.life / r.max));
        const ease = 1 - (1 - k) * (1 - k);
        const rx = r.r0 + (r.r1 - r.r0) * ease;
        ctx.globalAlpha = (1 - k) * 0.46;
        ctx.strokeStyle = r.col || '#ffffff';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.ellipse(r.x, r.y, rx, rx * 0.34, 0, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    }
    if (parts && parts.length) {
      ctx.save();
      for (const d of parts) {
        const k = Math.max(0, Math.min(1, d.life / d.max));
        ctx.globalAlpha = (1 - k) * (1 - k) * 0.42;
        ctx.fillStyle = d.col || '#ffffff';
        ctx.beginPath();
        ctx.arc(d.x, d.y, d.r0 + (d.r1 - d.r0) * k, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
  },

  // 残影：空中高速（起跳/踩怪弹跳/快速下落）时在身后拖 1~2 层很淡的同姿势重影
  ghosts(ctx, p, time) {
    const tr = p._trail;
    if (!tr || tr.length < 2) return;
    if (p.onGround || p.falling) return;
    let spd = Math.max(Math.abs(p.vy || 0) / 520, Math.abs(p.vx || 0) / 230);
    if ((p.bounceT || 0) > 0) spd = Math.max(spd, 0.95);
    const k = Math.max(0, Math.min(1, spd));
    if (k < 0.3) return;
    const pick = (target) => {
      let best = null;
      let bd = 1e9;
      for (let i = 0; i < tr.length; i++) {
        const d = Math.abs(tr[i].age - target);
        if (d < bd) { bd = d; best = tr[i]; }
      }
      return best;
    };
    const g2 = pick(0.068);
    const g1 = pick(0.034);
    if (g2 && g2.age > 0.045) this.player(ctx, p, time, { x: g2.x, y: g2.y, alpha: 0.16 * k });
    if (g1 && g1.age > 0.018) this.player(ctx, p, time, { x: g1.x, y: g1.y, alpha: 0.30 * k });
  },

  // 角色：以脚底为锚点放大绘制，平滑卡通造型
  // ghost 传入 { x, y, alpha } 时画的是残影：同一姿势、半透明，不画影子/尘土/无敌闪烁
  player(ctx, p, time, ghost) {
    const cv = Math.max(p.crawlVis || 0, p.climbVis || 0);  // 贴墙攀爬也归入爬行姿态（平滑过渡）
    const sq = p.squashVis || 0;       // 被踩扁的程度：纵向压到 ~0.6、横向略变宽
    const S = 1.62;
    // 轻微压缩回弹：起跳瞬间纵向拉一点，落地瞬间压一下再弹回；空中按速度轻微拉伸
    const tk = Math.max(0, Math.min(1, (p.takeoffT || 0) / 0.14));
    const lk = Math.max(0, Math.min(1, (p.landT || 0) / 0.14));
    const airK = (!p.onGround && !p.falling) ? Math.min(1, Math.abs(p.vy || 0) / 520) : 0;
    const landSq = lk * lk * 0.12;                                        // 落地压扁量
    const landUp = lk > 0 ? Math.sin((1 - lk) * Math.PI) * 0.04 : 0;      // 回弹时的轻微过冲
    const animY = 1 + tk * 0.085 + airK * 0.045 + landUp - landSq;
    const animX = 1 - tk * 0.055 - airK * 0.028 + landSq * 0.72 - landUp * 0.5;
    // 爬行姿态本身已经趴低，纵向只轻收一点；站立/跳跃保持原比例
    const sy = (1 - 0.06 * cv) * (1 - 0.42 * sq) * animY;
    const sx = S * (1 + 0.24 * sq) * animX;

    ctx.save();
    if (ghost) {
      ctx.globalAlpha = ghost.alpha;
      ctx.translate(ghost.x + p.w / 2, ghost.y + p.h);
      ctx.scale(sx, S * sy);
      this.body(ctx, p, time, cv, true);
      ctx.restore();
      return;
    }
    // 复活无敌：半透明闪烁（0.35~0.8，约每 0.1 秒切换）
    if (p.invuln > 0) {
      ctx.globalAlpha = 0.35 + 0.45 * (0.5 + 0.5 * Math.sin(time * Math.PI * 10));
    }

    if (p.onGround) {
      ctx.fillStyle = 'rgba(0,0,0,.16)';
      ctx.beginPath();
      // 爬行时贴地更长，影子跟着拉宽一点
      ctx.ellipse(p.x + p.w / 2, p.y + p.h, (p.w / 2) * S * (0.95 + 0.2 * sq + 0.34 * cv), 1.6 + 0.5 * sq, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    // 小兔吃到蛋糕：开心得原地连蹦三下（只抬起身体，影子留在地面）
    let eatHop = 0;
    if (!ghost && p.pal && p.pal.type === 'bunny' && p.onGround && !p.falling && cv < 0.45) {
      const es = eatState(p);
      if (es && es.env > 0) eatHop = Math.abs(Math.sin(es.u * Math.PI * 3)) * 3.4 * es.env;
    }

    ctx.translate(p.x + p.w / 2, p.y + p.h);
    if (eatHop) ctx.translate(0, -eatHop * S);
    ctx.scale(sx, S * sy);
    this.body(ctx, p, time, cv);
    ctx.restore();
  },

  // 局部坐标：脚底 (0,0)。站立/跳跃：头顶约 -18，宽 ±5；
  // 爬行：身体伏低、拉长前伸，头朝 facing 方向，四肢交替匍匐（所有角色通用，兔子长耳会伏倒）。
  // 贴墙攀爬（climbVis）：身体转向墙壁并前倾，手脚交替往上够。
  body(ctx, p, time, cv, noDust) {
    const pal = p.pal;
    const inner = pal.inner || pal.light || '#ffffff';
    const cl = Math.max(0, Math.min(1, p.climbVis || 0));
    // 贴墙攀爬时身体朝向墙壁（wallDir），其余时候朝 facing
    const face = (cl > 0.35 && p.wallDir) ? p.wallDir : (p.facing >= 0 ? 1 : -1);
    const walk = Math.sin(p.walkPhase * 2.4);
    const air = !p.onGround && !p.falling;
    const speed = Math.min(1, Math.abs(p.vx) / 130);
    const landK = Math.max(0, Math.min(1, (p.landT || 0) / 0.14));
    const squash = 1 - 0.05 * landK * landK;      // 落地瞬间身体再轻轻压一下，平滑回弹
    const line = 'rgba(28,24,40,.26)';
    const mix = (a, b, k) => a + (b - a) * k;
    // 匍匐节奏：走路时跟步伐加快，按住爬行不动时也会慢慢蠕动，不会僵成一张图
    const crawlSin = Math.sin(p.walkPhase * 2.4 + time * 3.4);
    // 攀爬节奏：手脚交替往上够（更快、幅度更明显）
    const climbSin = Math.sin(time * 9.5 + p.x * 0.05);
    const limbS = mix(crawlSin, climbSin, cl);
    const crawlBob = crawlSin * 0.28 * cv * (1 - cl);
    const crawlStretch = 0.28 * Math.abs(crawlSin) * cv * (1 - cl);

    // —— 吃蛋糕小表情：小鸡先快速低头啄两下，熊猫满足地慢慢晃脑瓜，小狗馋得直点头 ——
    const es = eatState(p);
    const eatOn = !!es && !p.falling && cv < 0.45 && es.env > 0.01;
    let headEatX = 0, headEatY = 0, headTilt = 0;
    if (eatOn) {
      if (pal.type === 'chick') {
        // 前 0.62 秒连啄两下（每下 0.31 秒），之后抬头露出惊喜大眼
        const peek = es.el < 0.62 ? Math.max(0, Math.sin(((es.el % 0.31) / 0.31) * Math.PI)) : 0;
        headEatY = peek * 1.8 * es.env;
        headEatX = peek * 1.1 * es.env;
      } else if (pal.type === 'panda') {
        headTilt = Math.sin(es.el * 3.2) * 0.085 * es.env;
      } else if (pal.type === 'dog') {
        // 小狗：馋得小脑袋一点一点、左右晃着舔嘴
        headTilt = Math.sin(es.el * 8.2) * 0.12 * es.env;
        headEatY = Math.abs(Math.sin(es.el * 8.2)) * 0.8 * es.env;
        headEatX = 0.35 * es.env;
      }
    }

    ctx.save();
    ctx.scale(face, 1);
    // 贴墙：整个人向墙面倾斜（+x 就是面朝方向），头朝上、脚蹬墙
    if (cl > 0.01) ctx.rotate(0.30 * cl * cv);

    // —— 尾巴（狐狸）：站立时上卷；爬行时拖在身后随节奏轻摆 ——
    if (pal.type === 'fox') {
      const tw = Math.sin(time * 2.6 + p.x * 0.02) * (0.9 + 0.5 * cv);
      ctx.fillStyle = this.shade(pal.body, 0.04);
      ctx.beginPath();
      ctx.moveTo(mix(-4.2, -4.8, cv), mix(-8.8, -5.4, cv));
      ctx.bezierCurveTo(
        mix(-9.4, -10.4, cv), mix(-11.8, -7.6, cv) + tw,
        mix(-11.4, -12.6, cv), mix(-6.4, -3.4, cv) + tw,
        mix(-8.2, -9.6, cv), mix(-3.4, -1.7, cv) + tw * 0.4);
      ctx.bezierCurveTo(
        mix(-7.0, -7.8, cv), mix(-2.0, -1.3, cv),
        mix(-5.6, -6.2, cv), mix(-3.6, -2.9, cv),
        mix(-5.5, -5.2, cv), mix(-5.4, -4.3, cv));
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = pal.light;
      ctx.beginPath();
      ctx.ellipse(mix(-8.9, -10.9, cv), mix(-4.6, -2.5, cv) + tw * 0.5, 1.75, 1.55, -0.55, 0, Math.PI * 2);
      ctx.fill();
    }

    // —— 尾巴（小狗）：圆滚滚的短尾翘在身后，走路/吃蛋糕时摇得欢，害怕时垂下去夹紧 ——
    if (pal.type === 'dog') {
      const fearK = Math.max(0, Math.min(1, p.exprFear || 0));
      const happyWag = (es && es.env > 0.01 && !p.falling) ? es.env : 0;
      const pace = Math.min(1, Math.abs(p.vx || 0) / 110);
      const wagRate = 5.0 + 5.5 * happyWag + 2.6 * pace;
      const wagAmp = (0.75 + 0.85 * pace + 1.15 * happyWag) * (1 - 0.8 * fearK);
      const wag = Math.sin(time * wagRate + p.x * 0.02) * wagAmp;
      ctx.save();
      ctx.translate(mix(-4.1, -5.0, cv), mix(-6.9, -4.0, cv) + crawlBob);
      ctx.rotate(mix(0.05, -0.35, cv) + wag * 0.34 - fearK * 1.0 - (air ? 0.35 : 0));
      // 尾巴主体（上翘的短圆尾）+ 奶油色尾尖
      ctx.fillStyle = this.shade(pal.body, 0.02);
      ctx.beginPath();
      ctx.ellipse(-2.4, -2.1, 1.75, 3.65, -0.62, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = pal.light;
      ctx.beginPath();
      ctx.ellipse(-3.9, -4.25, 1.2, 1.32, -0.62, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // —— 爬行时的远侧后腿 / 远侧前爪（画在身体后面，颜色深一点，和近侧四肢反相摆动） ——
    if (cv > 0.02) {
      ctx.save();
      ctx.globalAlpha *= cv;
      ctx.fillStyle = this.shade(pal.dark, -0.12);
      const fLegX = mix(-2.6 + crawlSin * 1.4, -2.9 - 0.5 * limbS, cl);
      const fLegY = mix(-1.25, -1.7 + 0.6 * limbS, cl);
      ctx.beginPath();
      ctx.ellipse(fLegX, fLegY, 1.55, 1.55, mix(0.25, -0.2, cl), 0, Math.PI * 2);
      ctx.fill();
      const fArmX = mix(2.3 - limbS * 1.7, 2.9 - 0.45 * limbS, cl);
      const fArmY = mix(-1.2 - Math.max(0, -limbS) * 0.35, -2.3 + 0.9 * limbS, cl);
      ctx.beginPath();
      ctx.ellipse(fArmX, fArmY, 1.25, 1.6, mix(0.5, 0.15, cl), 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // —— 两条短腿：站立走路交替摆、跳跃收腿；爬行时淡出缩小（换成上面的匍匐四肢） ——
    const swing = walk * (0.6 + speed * 1.5) * (1 - cv);
    if (cv < 0.98) {
      const legK = 1 - cv;
      const tuck = air ? 1 : 0;
      ctx.save();
      ctx.globalAlpha *= Math.min(1, legK * 1.8);
      ctx.fillStyle = this.shade(pal.dark, -0.04);
      ctx.beginPath();
      ctx.ellipse(-2.5 - swing * 0.3, -1.5 - tuck * 0.55 + Math.max(0, swing) * 0.4,
        1.55 * (0.65 + 0.35 * legK), (1.85 - tuck * 0.35) * (0.65 + 0.35 * legK), 0, 0, Math.PI * 2);
      ctx.ellipse(2.5 + swing * 0.3, -1.5 - tuck * 0.55 + Math.max(0, -swing) * 0.4,
        1.55 * (0.65 + 0.35 * legK), (1.85 - tuck * 0.35) * (0.65 + 0.35 * legK), 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // —— 身体：站立是竖椭圆；爬行时拉长压扁、贴近地面，还带一点一伸一缩的匍匐感 ——
    const bx = 0.6 * cv;
    const by = -6.8 + 3.3 * cv + crawlBob;
    const brx = 4.75 + 1.6 * cv + crawlStretch;
    const bry = 4.9 - 1.8 * cv;
    // 身体（局部坐标渐变）：按体型/配色缓存，正常站立爬行时几乎零新建
    const gKey = pal.body + '|' + Math.round((by - bry) * 4) + '|' + Math.round((by + bry) * 4);
    let bodyGrad = this._bodyGrads ? this._bodyGrads.get(gKey) : null;
    if (!bodyGrad) {
      if (!this._bodyGrads) this._bodyGrads = new Map();
      if (this._bodyGrads.size > 160) this._bodyGrads.clear();
      bodyGrad = ctx.createLinearGradient(0, by - bry, 0, by + bry);
      bodyGrad.addColorStop(0, this.shade(pal.body, 0.26));
      bodyGrad.addColorStop(1, this.shade(pal.body, -0.16));
      this._bodyGrads.set(gKey, bodyGrad);
    }
    ctx.fillStyle = bodyGrad;
    ctx.strokeStyle = line;
    ctx.lineWidth = 0.42;
    ctx.beginPath();
    ctx.ellipse(bx, by, brx, bry * squash, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // 肚皮：爬行时压到身体下缘
    ctx.fillStyle = pal.light;
    ctx.beginPath();
    ctx.ellipse(mix(0.2, 1.0, cv), mix(-5.6, -2.6, cv) + crawlBob, mix(2.85, 3.6, cv), mix(2.95, 1.9, cv), 0, 0, Math.PI * 2);
    ctx.fill();

    // —— 两只小手臂：站立走路反向摆；跳跃时向上张开，和站立、爬行一眼区分 ——
    if (cv < 0.98) {
      const armK = Math.max(0, Math.min(1, (1 - cv) * 1.8));
      const armSwing = air ? 0 : walk * speed * 1.5;
      ctx.save();
      ctx.globalAlpha *= armK;
      ctx.fillStyle = this.shade(pal.body, -0.12);
      ctx.beginPath();
      if (air) {
        ctx.ellipse(-4.6, -9.3, 1.15, 2.15, -0.75, 0, Math.PI * 2);
        ctx.ellipse(4.6, -9.3, 1.15, 2.15, 0.75, 0, Math.PI * 2);
      } else {
        ctx.ellipse(-4.4, -6.6 + armSwing * 0.34, 1.25, 2.0, -0.3, 0, Math.PI * 2);
        ctx.ellipse(4.4, -6.6 - armSwing * 0.34, 1.25, 2.0, 0.3, 0, Math.PI * 2);
      }
      ctx.fill();
      ctx.restore();
    }

    // —— 爬行 / 攀爬的近侧后腿与前爪：交替往前探、往后蹬 ——
    if (cv > 0.02) {
      ctx.save();
      ctx.globalAlpha *= cv;
      ctx.fillStyle = this.shade(pal.dark, -0.04);
      const nLegX = mix(-4.3 - crawlSin * 1.6, -4.2 + 0.5 * limbS, cl);
      const nLegY = mix(-1.35 + Math.max(0, crawlSin) * 0.2, -1.55 - 0.55 * limbS, cl);
      ctx.beginPath();
      ctx.ellipse(nLegX, nLegY, 1.5, 1.6, mix(-0.15, 0.25, cl), 0, Math.PI * 2);
      ctx.fill();
      const nArmX = mix(4.2 + crawlSin * 1.9, 4.2 + 0.55 * limbS, cl);
      const nArmY = mix(-1.25 - Math.max(0, crawlSin) * 0.5, -2.7 - 0.95 * limbS, cl);
      ctx.fillStyle = this.shade(pal.body, -0.18);
      ctx.beginPath();
      ctx.ellipse(nArmX, nArmY, 1.3, 1.65, mix(0.55, 0.15, cl), 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // —— 头：站立在上方；爬行时向前探出并压低，头朝前上方看路 ——
    const headX = 4.35 * cv + headEatX;
    const headLift = (air && p.vy < -80 ? 0.4 : 0) * (1 - cv);
    const headBob = Math.sin(crawlSin) * 0.3 * cv * (1 - cl) - climbSin * 0.25 * cl;
    const headY = mix(-13.4 - headLift, -6.35, cv) + headBob + 0.55 * landK * landK + headEatY;
    ctx.save();
    // 绕脑袋中心旋转（熊猫吃蛋糕时满足地晃脑瓜）
    ctx.translate(headX, headY);
    if (headTilt) ctx.rotate(headTilt);
    ctx.translate(0, -headY);
    const headRx = 5.5 - 0.45 * cv;
    const headRy = 5.2 - 0.5 * cv;
    ctx.fillStyle = bodyGrad;
    ctx.strokeStyle = line;
    ctx.lineWidth = 0.42;
    ctx.beginPath();
    ctx.ellipse(0, headY, headRx, headRy, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    // 头顶高光，让卡通头更立体（淡一点，别糊成一块灰）
    ctx.fillStyle = 'rgba(255,255,255,.12)';
    ctx.beginPath();
    ctx.ellipse(-1.9, headY - 2.7, 2.1, 1.15, -0.5, 0, Math.PI * 2);
    ctx.fill();
    if (cv > 0.3) {
      // 趴着头伸向前方时，前额再加一点高光
      ctx.fillStyle = 'rgba(255,255,255,.1)';
      ctx.beginPath();
      ctx.ellipse(headRx * 0.5, headY - headRy * 0.62, 1.8, 0.9, -0.45, 0, Math.PI * 2);
      ctx.fill();
    }

    this.ears(ctx, pal, headY, inner, cv, cl, crawlSin, climbSin, p, air);
    this.face(ctx, p, time, headY, inner);
    ctx.restore();

    // —— 爬行 / 攀爬时的小尘土 ——
    if (!noDust && cv > 0.6) {
      ctx.save();
      const base = ctx.globalAlpha;
      ctx.fillStyle = 'rgba(230,230,245,.32)';
      if (Math.abs(p.vx) > 20) {
        for (let k = 0; k < 2; k++) {
          const ph = (time * 2.6 + k * 0.5 + p.x * 0.03) % 1;
          ctx.globalAlpha = base * (1 - ph) * 0.85;
          ctx.beginPath();
          ctx.arc(-6.2 - ph * 3.2, -1.0 - ph * 1.2, 1.1 - ph * 0.4, 0, Math.PI * 2);
          ctx.fill();
        }
      } else if (cl > 0.5) {
        // 贴墙往上爬：脚下偶尔掉点小尘
        const ph = (time * 3.1 + p.x * 0.05) % 1;
        ctx.globalAlpha = base * (1 - ph) * 0.6;
        ctx.beginPath();
        ctx.arc(-1.5 + cl * 0.5, -0.6 - ph * 2.2, 0.9 - ph * 0.3, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
    ctx.restore();
  },

  // 五官：两只眼睛（左一只右一只）、腮红、嘴/喙，按角色类型给不同小细节
  // exprFear / exprStrain（0~1，由 main.js 按处境平滑驱动）驱动表情：
  //  · 惊恐/慌张：瞪大眼、瞳孔缩成小点乱颤、眉毛高挑、张嘴 O 型惊呼、太阳穴挂汗
  //  · 用力/咬牙：眼睛紧闭成 > <、眉毛向中间压、咬紧一排白牙、两侧甩出小汗珠
  face(ctx, p, time, headY, inner) {
    const pal = p.pal;
    const frog = pal.type === 'frog';
    const eyeX = frog ? 2.15 : 2.05;
    const eyeY = frog ? headY - 2.5 : headY - 0.5;
    const baseW = frog ? 1.62 : 1.5;
    const baseH = frog ? 1.85 : 1.72;

    // 表情强度与主导情绪
    const fear = Math.max(0, Math.min(1, p.exprFear || 0));
    const strain = Math.max(0, Math.min(1, p.exprStrain || 0));
    const sqz = Math.max(0, Math.min(1, p.squashVis || 0));
    const dogSquash = pal.type === 'dog' && sqz > 0.35;     // 小狗被踩扁：吐舌头搞笑表情
    const domStrain = strain > fear + 0.04;                 // 用力为主
    const wide = domStrain ? fear * 0.35 : fear;             // 瞪大眼程度
    const shut = domStrain && strain > 0.52;                 // 用力闭眼 > <
    const fearMouth = fear > 0.3 && (fear + 0.12 >= strain); // 张嘴惊呼
    const gritMouth = strain > 0.38 && !fearMouth;           // 咬牙
    const browF = domStrain ? Math.max(0, fear - strain) : fear;    // 惊恐挑眉
    const browS = domStrain ? strain : Math.max(0, strain - fear);  // 用力压眉
    const eyeW = baseW * (1 + 0.24 * wide) * (1 - 0.16 * (domStrain ? strain : 0));
    const eyeH = baseH * (1 + 0.32 * wide) * (1 - 0.36 * (domStrain ? strain : 0));

    // 偶尔眨一下眼（眨眼时画两条小弧线，仍然是两只眼睛）；惊恐/紧张时不眨
    const bt = (time + Math.abs(p.x) * 0.01) % 4.4;
    const blink = bt > 4.24 && fear < 0.25 && strain < 0.25 && !shut;

    // 吃蛋糕小表情：短暂（约 1.35 秒）覆盖普通表情；坠落 / 害怕 / 用力 / 被踩扁时不抢戏
    const es = eatState(p);
    const eat = es
      ? es.env * (p.falling ? 0 : 1) * Math.max(0, 1 - Math.max(fear, strain) * 2.4) * (1 - Math.min(1, p.squashVis || 0))
      : 0;
    const happy = eat > 0.05;
    const eEl = es ? es.el : 0;

    // 熊猫黑眼圈（先画在眼睛下面）
    if (pal.type === 'panda') {
      ctx.fillStyle = pal.dark;
      ctx.beginPath();
      ctx.ellipse(-eyeX, eyeY + 0.1, 2.0 + 0.3 * wide, 2.1 + 0.36 * wide, 0.22, 0, Math.PI * 2);
      ctx.ellipse(eyeX, eyeY + 0.1, 2.0 + 0.3 * wide, 2.1 + 0.36 * wide, -0.22, 0, Math.PI * 2);
      ctx.fill();
    }
    // 小狗的深色眼圈（单侧一块，先画在眼睛下面，眼白再叠上去保证两只眼睛都清楚）
    if (pal.type === 'dog') {
      const pk = 1 + 0.06 * wide;
      ctx.fillStyle = this.shade(pal.body, -0.24);
      ctx.beginPath();
      ctx.ellipse(-eyeX, eyeY + 0.15, 2.3 * pk, 2.4 * pk, 0.2, 0, Math.PI * 2);
      ctx.fill();
    }

    // 小蛙吃蛋糕：两团圆鼓鼓的腮帮子一鼓一鼓（像在嚼蛋糕），先画在脸的最下面
    if (happy && frog) {
      const puff = 0.5 + 0.5 * Math.sin(eEl * 11);
      const pr = (1.35 + 0.55 * puff) * (0.55 + 0.45 * eat);
      for (const s of [-1, 1]) {
        ctx.fillStyle = this.shade(pal.body, 0.14);
        ctx.strokeStyle = 'rgba(24,60,44,.28)';
        ctx.lineWidth = 0.36;
        ctx.beginPath();
        ctx.ellipse(s * 4.5, eyeY + 1.55, pr, pr * 0.94, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = 'rgba(255,255,255,.4)';
        ctx.beginPath();
        ctx.arc(s * 4.9, eyeY + 1.1, pr * 0.24, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 腮红（用力/紧张时更红一点；吃蛋糕开心时红扑扑、更大一团）
    const blushK = (pal.type === 'bunny' || pal.type === 'panda' || pal.type === 'dog') ? 0.55 : 0.4;
    ctx.fillStyle = 'rgba(255,140,164,' + Math.min(1, 0.4 + 0.22 * strain + blushK * eat).toFixed(2) + ')';
    const blushR = 1.15 + 0.32 * eat;
    ctx.beginPath();
    ctx.ellipse(-3.95, eyeY + 2.0, blushR, 0.72 + 0.2 * eat, 0, 0, Math.PI * 2);
    ctx.ellipse(3.95, eyeY + 2.0, blushR, 0.72 + 0.2 * eat, 0, 0, Math.PI * 2);
    ctx.fill();

    if (happy && pal.type === 'chick') {
      // 小鸡：啄到美食的惊喜 —— 瞪圆的大眼睛 + 闪闪星光高光
      const pop = 1 + 0.15 * eat;
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.ellipse(-eyeX, eyeY - 0.1, eyeW * pop, eyeH * pop, 0, 0, Math.PI * 2);
      ctx.ellipse(eyeX, eyeY - 0.1, eyeW * pop, eyeH * pop, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#2f2418';
      ctx.beginPath();
      ctx.arc(-eyeX + 0.12, eyeY, 1.02 * pop, 0, Math.PI * 2);
      ctx.arc(eyeX + 0.12, eyeY, 1.02 * pop, 0, Math.PI * 2);
      ctx.fill();
      // 闪烁的十字星光
      const tw = 0.6 + 0.2 * Math.sin(eEl * 17);
      ctx.fillStyle = '#ffffff';
      for (const s of [-1, 1]) {
        const hx = s * eyeX - 0.2, hy = eyeY - 0.3;
        ctx.beginPath();
        ctx.moveTo(hx, hy - tw);
        ctx.quadraticCurveTo(hx + tw * 0.2, hy - tw * 0.2, hx + tw, hy);
        ctx.quadraticCurveTo(hx + tw * 0.2, hy + tw * 0.2, hx, hy + tw);
        ctx.quadraticCurveTo(hx - tw * 0.2, hy + tw * 0.2, hx - tw, hy);
        ctx.quadraticCurveTo(hx - tw * 0.2, hy - tw * 0.2, hx, hy - tw);
        ctx.fill();
      }
      ctx.fillStyle = 'rgba(255,255,255,.9)';
      ctx.beginPath();
      ctx.arc(-eyeX + 0.5, eyeY + 0.5, 0.24, 0, Math.PI * 2);
      ctx.arc(eyeX + 0.5, eyeY + 0.5, 0.24, 0, Math.PI * 2);
      ctx.fill();
    } else if (happy) {
      // 眯眼笑：小狐／小兔 ∩ 形月牙眼；小蛙 ‿ 形满足眼；熊猫在深色眼圈里画浅色月牙
      const pandaEye = pal.type === 'panda';
      ctx.strokeStyle = pandaEye ? 'rgba(255,250,255,.95)' : 'rgba(38,32,48,.92)';
      ctx.lineWidth = 0.86;
      ctx.lineCap = 'round';
      ctx.beginPath();
      if (frog) {
        const ey = eyeY - 0.25;
        ctx.moveTo(-eyeX - 1.15, ey);
        ctx.quadraticCurveTo(-eyeX, ey + 1.15, -eyeX + 1.15, ey);
        ctx.moveTo(eyeX - 1.15, ey);
        ctx.quadraticCurveTo(eyeX, ey + 1.15, eyeX + 1.15, ey);
      } else {
        const k = pandaEye ? 0.92 : 1;
        const ey = eyeY + (pandaEye ? 0.45 : 0.4);
        const lift = 1.55 * k * eat + 0.15;
        ctx.moveTo(-eyeX - 1.15 * k, ey);
        ctx.quadraticCurveTo(-eyeX, ey - lift, -eyeX + 1.15 * k, ey);
        ctx.moveTo(eyeX - 1.15 * k, ey);
        ctx.quadraticCurveTo(eyeX, ey - lift, eyeX + 1.15 * k, ey);
      }
      ctx.stroke();
      ctx.lineCap = 'butt';
    } else if (blink) {
      ctx.strokeStyle = 'rgba(38,32,48,.85)';
      ctx.lineWidth = 0.62;
      ctx.beginPath();
      ctx.moveTo(-eyeX - 1.05, eyeY + 0.1);
      ctx.quadraticCurveTo(-eyeX, eyeY + 0.85, -eyeX + 1.05, eyeY + 0.1);
      ctx.moveTo(eyeX - 1.05, eyeY + 0.1);
      ctx.quadraticCurveTo(eyeX, eyeY + 0.85, eyeX + 1.05, eyeY + 0.1);
      ctx.stroke();
    } else if (shut) {
      // 用力 / 紧张：眼睛紧闭成「> <」
      const s = 1 + 0.16 * strain;
      ctx.strokeStyle = 'rgba(38,32,48,.92)';
      ctx.lineWidth = 0.8;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(-eyeX - 1.1 * s, eyeY - 0.85 * s);
      ctx.lineTo(-eyeX + 0.78 * s, eyeY);
      ctx.lineTo(-eyeX - 1.1 * s, eyeY + 0.85 * s);
      ctx.moveTo(eyeX + 1.1 * s, eyeY - 0.85 * s);
      ctx.lineTo(eyeX - 0.78 * s, eyeY);
      ctx.lineTo(eyeX + 1.1 * s, eyeY + 0.85 * s);
      ctx.stroke();
      ctx.lineCap = 'butt';
    } else {
      // 眼白（两只）
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.ellipse(-eyeX, eyeY, eyeW, eyeH, 0, 0, Math.PI * 2);
      ctx.ellipse(eyeX, eyeY, eyeW, eyeH, 0, 0, Math.PI * 2);
      ctx.fill();
      // 瞳孔：平时随移动方向轻微偏移；惊恐时缩成小点并害怕地乱颤
      const look = Math.max(-0.4, Math.min(0.4, (p.vx || 0) / 500));
      const jx = fear > 0.15 ? Math.sin(time * 37 + p.x * 0.9) * 0.34 * fear : 0;
      const jy = fear > 0.15 ? Math.cos(time * 31 + p.x * 0.7) * 0.24 * fear : 0;
      const prx = 0.8 - 0.3 * fear;
      const pry = 1.0 - 0.38 * fear;
      ctx.fillStyle = '#282235';
      ctx.beginPath();
      ctx.ellipse(-eyeX + look + jx, eyeY + 0.12 + jy, prx, pry, 0, 0, Math.PI * 2);
      ctx.ellipse(eyeX + look + jx, eyeY + 0.12 + jy, prx, pry, 0, 0, Math.PI * 2);
      ctx.fill();
      // 高光
      ctx.fillStyle = 'rgba(255,255,255,.95)';
      ctx.beginPath();
      ctx.arc(-eyeX + look + jx - 0.16, eyeY - 0.42 + jy, 0.36 - 0.12 * fear, 0, Math.PI * 2);
      ctx.arc(eyeX + look + jx - 0.16, eyeY - 0.42 + jy, 0.36 - 0.12 * fear, 0, Math.PI * 2);
      ctx.fill();
    }

    // 眉毛：惊恐高高挑起（内高外低），用力向中间压下去（内低外高）；吃蛋糕开心时不画
    if (!happy && (browF > 0.18 || browS > 0.18)) {
      const browY = eyeY - eyeH - 0.55;
      const outerX = eyeX + 1.35;
      const innerX = eyeX - 0.95;
      const innerUp = 1.45 * browF - 1.15 * browS;
      const outerUp = 0.18 * browF - 0.55 * browS;
      ctx.strokeStyle = 'rgba(38,32,48,.88)';
      ctx.lineWidth = 0.74;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(-outerX, browY - outerUp);
      ctx.quadraticCurveTo(-eyeX, browY - (innerUp + outerUp) * 0.5 - 0.3, -innerX, browY - innerUp);
      ctx.moveTo(outerX, browY - outerUp);
      ctx.quadraticCurveTo(eyeX, browY - (innerUp + outerUp) * 0.5 - 0.3, innerX, browY - innerUp);
      ctx.stroke();
      ctx.lineCap = 'butt';
    }

    const mouthY = eyeY + 2.5;
    // 狐狸的白口鼻 + 黑鼻头 / 熊猫的小鼻头常驻（表情嘴替换下面的嘴型）
    if (pal.type === 'fox') {
      ctx.fillStyle = pal.light;
      ctx.beginPath();
      ctx.ellipse(0.3, mouthY - 0.1, 2.5, 1.7, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = this.shade(pal.dark, -0.15);
      ctx.beginPath();
      ctx.ellipse(0.5, mouthY - 0.7, 0.72, 0.52, 0, 0, Math.PI * 2);
      ctx.fill();
    } else if (pal.type === 'panda') {
      ctx.fillStyle = '#2b2e3a';
      ctx.beginPath();
      ctx.ellipse(0.4, mouthY - 0.6, 0.8, 0.58, 0, 0, Math.PI * 2);
      ctx.fill();
    } else if (pal.type === 'dog') {
      // 小狗的奶油色口鼻 + 大黑鼻头（带一点高光，比狐狸的更圆更大）
      ctx.fillStyle = pal.light;
      ctx.beginPath();
      ctx.ellipse(0.4, mouthY + 0.3, 2.8, 1.95, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = this.shade(pal.dark, -0.22);
      ctx.beginPath();
      ctx.ellipse(0.55, mouthY - 0.82, 0.95, 0.68, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,.5)';
      ctx.beginPath();
      ctx.ellipse(0.28, mouthY - 1.02, 0.3, 0.18, -0.3, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.strokeStyle = 'rgba(40,34,52,.6)';
    ctx.lineWidth = 0.55;

    if (happy && pal.type === 'fox') {
      // 小狐：馋嘴开心 —— 弯弯的笑口 + 忍不住舔嘴角的小舌头
      const lick = Math.sin(eEl * 14);
      const my = mouthY + 0.15;
      ctx.fillStyle = 'rgba(70,34,34,.92)';
      ctx.beginPath();
      ctx.ellipse(0.5, my, 1.3, 1.02, 0, 0, Math.PI);
      ctx.fill();
      ctx.fillStyle = '#ff8fa6';
      ctx.beginPath();
      ctx.ellipse(0.5 + 0.62 * lick, my + 0.52, 0.66, 0.44, 0.15 * lick, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(255,190,205,.8)';
      ctx.beginPath();
      ctx.ellipse(0.5 + 0.62 * lick - 0.2, my + 0.4, 0.18, 0.12, 0, 0, Math.PI * 2);
      ctx.fill();
    } else if (happy && pal.type === 'frog') {
      // 小蛙：鼓着腮帮子满足地嚼嚼（小 ω 嘴）
      ctx.strokeStyle = 'rgba(40,34,52,.72)';
      ctx.lineWidth = 0.64;
      ctx.lineCap = 'round';
      const my = mouthY - 0.55;
      ctx.beginPath();
      ctx.arc(-0.5, my, 0.9, 0.05 * Math.PI, 0.95 * Math.PI);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0.95, my, 0.9, 0.05 * Math.PI, 0.95 * Math.PI);
      ctx.stroke();
      ctx.lineCap = 'butt';
    } else if (happy && pal.type === 'bunny') {
      // 小兔：害羞又开心 —— 笑开的小嘴 + 小门牙 + 粉舌头
      const my = mouthY - 0.1;
      ctx.fillStyle = 'rgba(98,48,66,.9)';
      ctx.beginPath();
      ctx.ellipse(0.8, my, 1.0, 0.95, 0, 0, Math.PI);
      ctx.fill();
      ctx.fillStyle = '#ff9db6';
      ctx.beginPath();
      ctx.ellipse(0.8, my + 0.62, 0.5, 0.3, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.rect(0.26, my - 0.12, 0.5, 0.6);
      ctx.rect(0.84, my - 0.12, 0.5, 0.6);
      ctx.fill();
      ctx.strokeStyle = 'rgba(120,80,100,.4)';
      ctx.lineWidth = 0.3;
      ctx.beginPath();
      ctx.moveTo(0.76, my - 0.1);
      ctx.lineTo(0.76, my + 0.46);
      ctx.stroke();
    } else if (happy && pal.type === 'panda') {
      // 熊猫：呆萌满足 —— 慢半拍地咧开小嘴
      const my = mouthY + 0.02;
      ctx.fillStyle = 'rgba(52,36,46,.9)';
      ctx.beginPath();
      ctx.ellipse(0.4, my, 0.84, 0.7, 0, 0, Math.PI);
      ctx.fill();
      ctx.fillStyle = '#ff96ad';
      ctx.beginPath();
      ctx.ellipse(0.4, my + 0.5, 0.46, 0.28, 0, 0, Math.PI * 2);
      ctx.fill();
    } else if (happy && pal.type === 'chick') {
      // 小鸡：啄到美食的惊喜 —— 上下喙张得大大的
      const open = 0.55 + 0.45 * eat + 0.08 * Math.sin(eEl * 16);
      const my = mouthY + 0.05;
      ctx.fillStyle = '#a8413c';
      ctx.beginPath();
      ctx.ellipse(2.7, my - 0.15, 0.92, 0.62 * open, 0.06, 0, Math.PI * 2);
      ctx.fill();
      // 下喙
      ctx.fillStyle = this.shade(inner, -0.1);
      ctx.beginPath();
      ctx.moveTo(1.95, my + 0.08);
      ctx.lineTo(4.3, my + 0.2 + 0.42 * open);
      ctx.lineTo(1.95, my + 0.78);
      ctx.closePath();
      ctx.fill();
      // 上喙
      ctx.fillStyle = inner;
      ctx.beginPath();
      ctx.moveTo(1.95, my - 0.78);
      ctx.lineTo(4.55, my - 0.12 - 0.34 * open);
      ctx.lineTo(1.95, my - 0.02);
      ctx.closePath();
      ctx.fill();
    } else if (happy && pal.type === 'dog') {
      // 小狗：馋嘴大开心 —— 张嘴哈气笑，粉舌头伸出来左右舔，越吃越起劲
      const my = mouthY + 0.2;
      const pant = 0.5 + 0.5 * Math.sin(eEl * 15);
      const lick = Math.sin(eEl * 9);
      ctx.fillStyle = 'rgba(78,38,30,.92)';
      ctx.beginPath();
      ctx.ellipse(0.55, my, 1.35, 0.8 + 0.3 * pant, 0, 0, Math.PI);
      ctx.fill();
      ctx.fillStyle = '#ff8f9e';
      ctx.beginPath();
      ctx.ellipse(0.55 + 0.5 * lick, my + 0.6 + 0.25 * pant, 0.72, 0.62, 0.22 * lick, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(255,205,214,.85)';
      ctx.beginPath();
      ctx.ellipse(0.55 + 0.5 * lick - 0.22, my + 0.4 + 0.25 * pant, 0.2, 0.14, 0, 0, Math.PI * 2);
      ctx.fill();
    } else if (dogSquash) {
      // 小狗被踩扁：挤成小波浪嘴 + 舌头被压得吐出来（越扁吐得越长），配 > < 眼很搞笑
      const k = Math.min(1, (sqz - 0.35) / 0.5);
      const jit = Math.sin(time * 21 + p.x * 0.6) * 0.12;
      ctx.strokeStyle = 'rgba(70,40,26,.9)';
      ctx.lineWidth = 0.68;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(-0.95, mouthY + 0.35);
      ctx.quadraticCurveTo(-0.03, mouthY + 0.8, 0.9, mouthY + 0.35);
      ctx.stroke();
      ctx.lineCap = 'butt';
      ctx.fillStyle = '#ff8f9e';
      ctx.beginPath();
      ctx.ellipse(0.35 + jit, mouthY + 0.85 + 0.5 * k, 0.76, 0.6 + 0.42 * k, 0.18, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(255,205,214,.85)';
      ctx.beginPath();
      ctx.ellipse(0.12 + jit, mouthY + 0.7 + 0.38 * k, 0.2, 0.19, 0, 0, Math.PI * 2);
      ctx.fill();
    } else if (gritMouth) {
      // 咬牙：咬紧的一排小白牙（深色描边 + 两道牙缝）
      const cx = 0.35, cy = mouthY + 0.25;
      const mw = 1.05 + 0.25 * strain;
      const mh = 0.42 + 0.12 * strain;
      ctx.fillStyle = '#ffffff';
      ctx.strokeStyle = 'rgba(38,32,48,.9)';
      ctx.lineWidth = 0.52;
      ctx.beginPath();
      ctx.rect(cx - mw, cy - mh, mw * 2, mh * 2);
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(cx - mw * 0.34, cy - mh);
      ctx.lineTo(cx - mw * 0.34, cy + mh);
      ctx.moveTo(cx + mw * 0.34, cy - mh);
      ctx.lineTo(cx + mw * 0.34, cy + mh);
      ctx.stroke();
    } else if (fearMouth) {
      // 惊恐张嘴：O 型小嘴（越怕张得越大，紧张地轻颤），大张嘴时露出小舌头
      const wob = 1 + 0.1 * Math.sin(time * 27 + p.x * 0.8) * Math.min(1, fear);
      const rx = (0.58 + 0.36 * fear) * wob;
      const ry = (0.72 + 0.68 * fear) * wob;
      const my = mouthY + 0.15;
      ctx.fillStyle = 'rgba(42,28,46,.92)';
      ctx.beginPath();
      ctx.ellipse(0.35, my, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill();
      if (fear > 0.5) {
        ctx.fillStyle = 'rgba(255,128,140,.82)';
        ctx.beginPath();
        ctx.ellipse(0.35, my + ry * 0.45, rx * 0.6, ry * 0.34, 0, 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (pal.type === 'fox') {
      ctx.beginPath();
      ctx.arc(0.5, mouthY - 0.1, 0.82, 0.18 * Math.PI, 0.82 * Math.PI);
      ctx.stroke();
    } else if (pal.type === 'frog') {
      ctx.beginPath();
      ctx.arc(0.2, mouthY - 0.7, 2.5, 0.18 * Math.PI, 0.82 * Math.PI);
      ctx.stroke();
    } else if (pal.type === 'bunny') {
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.rect(-0.05, mouthY - 0.4, 0.8, 1.25);
      ctx.rect(0.85, mouthY - 0.4, 0.8, 1.25);
      ctx.fill();
      ctx.fillStyle = '#e79ab2';
      ctx.beginPath();
      ctx.ellipse(0.8, mouthY - 0.9, 0.5, 0.36, 0, 0, Math.PI * 2);
      ctx.fill();
    } else if (pal.type === 'chick') {
      ctx.fillStyle = inner;
      ctx.beginPath();
      ctx.moveTo(2.0, mouthY - 0.75);
      ctx.lineTo(4.4, mouthY - 0.1);
      ctx.lineTo(2.0, mouthY + 0.6);
      ctx.closePath();
      ctx.fill();
    } else if (pal.type === 'dog') {
      // 小狗常驻「ω」嘴 + 一点点吐出来的粉舌头
      const my = mouthY + 0.25;
      ctx.strokeStyle = 'rgba(70,40,26,.85)';
      ctx.lineWidth = 0.62;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(-0.55, my - 0.2, 0.78, 0.12 * Math.PI, 0.88 * Math.PI);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(1.05, my - 0.2, 0.78, 0.12 * Math.PI, 0.88 * Math.PI);
      ctx.stroke();
      ctx.lineCap = 'butt';
      ctx.fillStyle = '#ff8f9e';
      ctx.beginPath();
      ctx.ellipse(0.55, my + 0.55, 0.55, 0.42, 0, 0, Math.PI * 2);
      ctx.fill();
    } else {
      // 熊猫：微笑（鼻头已画）
      ctx.beginPath();
      ctx.arc(0.4, mouthY - 0.1, 0.88, 0.18 * Math.PI, 0.82 * Math.PI);
      ctx.stroke();
    }

    // 汗滴：惊恐时太阳穴挂一颗大汗珠往下滑；用力时左右甩出小汗珠
    if (fear > 0.28 && !domStrain) {
      const ph = (time * 2.2 + Math.abs(p.x) * 0.02) % 1;
      const dx = 4.75;
      const dy = headY - 3.9 + ph * 2.8;
      ctx.save();
      ctx.globalAlpha *= Math.min(1, 0.92 * (1 - ph * 0.3));
      ctx.fillStyle = 'rgba(150,212,255,.95)';
      ctx.beginPath();
      ctx.moveTo(dx, dy - 1.45);
      ctx.quadraticCurveTo(dx + 1.05, dy + 0.18, dx, dy + 0.95);
      ctx.quadraticCurveTo(dx - 1.05, dy + 0.18, dx, dy - 1.45);
      ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,.85)';
      ctx.beginPath();
      ctx.arc(dx - 0.3, dy + 0.22, 0.24, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    if (domStrain && strain > 0.35) {
      ctx.fillStyle = 'rgba(150,212,255,.9)';
      for (let k = 0; k < 2; k++) {
        const ph = (time * 3.4 + k * 0.5 + Math.abs(p.x) * 0.04) % 1;
        const side = k === 0 ? -1 : 1;
        const fx2 = side * (5.2 + ph * 2.8);
        const fy2 = headY - 4.4 - Math.sin(ph * Math.PI) * 2.0 + ph * 1.4;
        ctx.save();
        ctx.globalAlpha *= (1 - ph) * 0.9;
        ctx.beginPath();
        ctx.arc(fx2, fy2, 0.62, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }
  },

  // 耳朵：站立时竖起；爬行时整体后伏，并随匍匐节奏轻轻摆动（cv = 爬行量，cl = 贴墙攀爬量）
  // p / air 仅给小狗垂耳用：害怕时夹成「飞机耳」、腾空时向外飘
  ears(ctx, pal, headY, inner, cv, cl, crawlSin, climbSin, p, air) {
    const c = cv || 0;
    const w = cl || 0;
    const cs = crawlSin || 0;
    const ws = climbSin || 0;
    if (pal.type === 'fox') {
      // 尖耳：外橙内浅；爬行时向脑后伏倒
      const lay = 2.5 * c * (1 - 0.3 * w);
      const wig = cs * 0.3 * c * (1 - w) + ws * 0.22 * w;
      const drop = 0.7 * c;
      ctx.fillStyle = this.shade(pal.body, 0.04);
      ctx.beginPath();
      ctx.moveTo(-4.3, headY - 2.6);
      ctx.lineTo(-3.0 - lay - wig, headY - 8.6 + drop);
      ctx.lineTo(-0.7, headY - 3.6);
      ctx.closePath();
      ctx.moveTo(4.3, headY - 2.6);
      ctx.lineTo(3.0 - lay * 0.8 - wig, headY - 8.6 + drop * 1.3);
      ctx.lineTo(0.7, headY - 3.6);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = inner;
      ctx.beginPath();
      ctx.moveTo(-3.45, headY - 3.7);
      ctx.lineTo(-2.95 - lay * 0.9 - wig, headY - 7.1 + drop);
      ctx.lineTo(-1.5, headY - 4.1);
      ctx.closePath();
      ctx.moveTo(3.45, headY - 3.7);
      ctx.lineTo(2.95 - lay * 0.72 - wig, headY - 7.1 + drop * 1.3);
      ctx.lineTo(1.5, headY - 4.1);
      ctx.closePath();
      ctx.fill();
    } else if (pal.type === 'frog') {
      // 头顶两颗眼包：眼睛正好画在眼包上
      ctx.fillStyle = this.shade(pal.body, 0.08);
      ctx.beginPath();
      ctx.arc(-2.15, headY - 2.2, 2.5, 0, Math.PI * 2);
      ctx.arc(2.15, headY - 2.2, 2.5, 0, Math.PI * 2);
      ctx.fill();
    } else if (pal.type === 'bunny') {
      // 长耳朵：站立时竖起（外浅内粉）；爬行 / 攀爬时整只向后伏倒，随动作轻摆
      const wig = cs * 0.12 * c * (1 - w) + ws * 0.1 * w;
      const lay = 0.95 * c;
      const drawEar = (side, rot) => {
        ctx.save();
        ctx.translate(side * 2.3, headY - 1.6);
        ctx.rotate(rot);
        ctx.fillStyle = this.shade(pal.body, 0.06);
        ctx.beginPath();
        ctx.ellipse(0, -4.6, 1.5, 4.3, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = inner;
        ctx.beginPath();
        ctx.ellipse(0, -4.5, 0.68, 2.8, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      };
      drawEar(-1, -0.14 - lay - wig);
      drawEar(1, 0.14 - lay + wig);
    } else if (pal.type === 'panda') {
      // 黑耳朵：趴下时稍微向后贴
      const wig = cs * 0.18 * c * (1 - w);
      ctx.fillStyle = pal.dark;
      ctx.beginPath();
      ctx.arc(-3.7 - 0.5 * c, headY - 3.4 + 0.35 * c + wig, 2.05, 0, Math.PI * 2);
      ctx.arc(3.7 - 0.5 * c, headY - 3.4 + 0.35 * c - wig, 2.05, 0, Math.PI * 2);
      ctx.fill();
    } else if (pal.type === 'dog') {
      // 小狗垂耳：站立时贴着头两侧往下耷拉；爬行/攀爬时向后甩并随节奏摆动，
      // 跳跃腾空时向外飘；害怕时（exprFear）往后夹成飞机耳
      const fear = Math.max(0, Math.min(1, (p && p.exprFear) || 0));
      const fl = air ? 0.78 : 0;
      const back = c * 1.05 + fear * 0.9;
      const wig = cs * 0.24 * c * (1 - w) + ws * 0.22 * w;
      const drawEar = (side) => {
        ctx.save();
        ctx.translate(side * 4.3, headY - 2.6);
        ctx.rotate(-side * 0.26 + back + wig - side * fl);
        ctx.fillStyle = this.shade(pal.dark, 0.1);
        ctx.beginPath();
        ctx.ellipse(0, 2.9, 1.78, 3.55, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = 'rgba(255,255,255,.12)';
        ctx.beginPath();
        ctx.ellipse(0, 2.3, 0.62, 1.85, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      };
      drawEar(-1);
      drawEar(1);
    } else {
      // 小鸡：三根呆毛，爬行时往后倒
      const b = -1.6 * c;
      const wig = cs * 0.4 * c * (1 - w) + ws * 0.3 * w;
      ctx.strokeStyle = this.shade(pal.dark, 0.05);
      ctx.lineWidth = 0.95;
      ctx.beginPath();
      ctx.moveTo(0.2, headY - 4.8);
      ctx.quadraticCurveTo(0.6 + b * 0.4, headY - 7.4 + 0.5 * c, 2.0 + b + wig, headY - 7.6 + 0.9 * c);
      ctx.moveTo(-0.6, headY - 4.9);
      ctx.quadraticCurveTo(-1.6 + b * 0.4, headY - 7.0 + 0.4 * c, -2.6 + b + wig, headY - 6.6 + 0.7 * c);
      ctx.stroke();
    }
  },

  // ================= 启动页背景（全屏卡通插画；270 高度坐标系，W 随屏幕比例变化） =================
  // 只画布景：天空、太阳、彩虹、云、小鸟、远山、灌木、草坡、花、草叶、光点、蝴蝶。
  // 小动物 / 绳子 / 传送门由 main.js 的互动沙盒（splashRender）实时绘制并参与物理。
  splash(ctx, time, W = 480, H = 270) {
    const t = time;
    const GH = 236;                                    // 草地站立线（与 main.js 的 SPL_FLOOR 对应）

    // ----- 天空 -----
    let g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, '#59c2ef');
    g.addColorStop(0.5, '#a9e6f4');
    g.addColorStop(0.84, '#ffedc8');
    g.addColorStop(1, '#ffe3b4');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);

    // 太阳（光晕 + 慢慢转的柔光）
    const sunX = W * 0.82, sunY = 46;
    const halo = ctx.createRadialGradient(sunX, sunY, 4, sunX, sunY, 88);
    halo.addColorStop(0, 'rgba(255,246,200,.9)');
    halo.addColorStop(0.4, 'rgba(255,232,160,.36)');
    halo.addColorStop(1, 'rgba(255,232,160,0)');
    ctx.fillStyle = halo;
    ctx.fillRect(sunX - 88, sunY - 88, 176, 176);
    ctx.save();
    ctx.translate(sunX, sunY);
    ctx.rotate(t * 0.09);
    ctx.strokeStyle = 'rgba(255,247,210,.42)';
    ctx.lineCap = 'round';
    for (let i = 0; i < 12; i++) {
      ctx.rotate(Math.PI / 6);
      ctx.lineWidth = i % 2 ? 1.5 : 2.3;
      ctx.beginPath();
      ctx.moveTo(21, 0);
      ctx.lineTo(28 + (i % 2) * 3.5, 0);
      ctx.stroke();
    }
    ctx.restore();
    ctx.fillStyle = '#fff6cf';
    ctx.beginPath();
    ctx.arc(sunX, sunY, 15.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,.6)';
    ctx.beginPath();
    ctx.arc(sunX - 4.5, sunY - 5, 5.5, 0, Math.PI * 2);
    ctx.fill();

    // 淡淡的彩虹（左侧远空）
    const rbX = W * 0.2, rbY = 176;
    const rbCols = ['#ff9aa2', '#ffd48a', '#fff3a6', '#a9e7b3', '#9fd4ff', '#c9b6ff'];
    ctx.save();
    ctx.globalAlpha = 0.3;
    ctx.lineWidth = 5;
    for (let i = 0; i < rbCols.length; i++) {
      ctx.strokeStyle = rbCols[i];
      ctx.beginPath();
      ctx.arc(rbX, rbY, 96 - i * 5.1, Math.PI, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();

    // 飘动的云
    for (let i = 0; i < 5; i++) {
      const r = 14 + (i % 3) * 5;
      const span = W + 220;
      const x = ((i * 157 + 30 + t * (3.5 + (i % 3) * 1.8)) % span) - 110;
      const y = 34 + (i * 31) % 46;
      ctx.globalAlpha = 0.5 + (i % 2) * 0.24;
      ctx.fillStyle = '#ffffff';
      this.cloud(ctx, x, y, r);
    }
    ctx.globalAlpha = 1;

    // 远处两只小鸟（慢慢扇翅膀）
    ctx.strokeStyle = 'rgba(60,90,120,.45)';
    ctx.lineWidth = 1.4;
    ctx.lineCap = 'round';
    for (let i = 0; i < 2; i++) {
      const bx = ((t * (9 + i * 4) + i * 160 + 60) % (W + 80)) - 40;
      const by = 66 + i * 18 + Math.sin(t * 1.3 + i * 2) * 4;
      const wf = Math.sin(t * 9 + i * 1.7) * 2.6;
      ctx.beginPath();
      ctx.moveTo(bx - 4, by - wf);
      ctx.quadraticCurveTo(bx - 1.5, by - 0.5, bx, by);
      ctx.quadraticCurveTo(bx + 1.5, by - 0.5, bx + 4, by - wf);
      ctx.stroke();
    }

    // ----- 远山 -----
    const hill = (baseY, amp, phase, col, freq) => {
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.moveTo(-10, H);
      ctx.lineTo(-10, baseY);
      for (let x = -10; x <= W + 10; x += 8) {
        const u = x / W;
        const y = baseY - Math.sin(u * Math.PI * 2 * freq + phase) * amp - Math.sin(u * Math.PI * 4 * freq + phase * 2.3) * amp * 0.3;
        ctx.lineTo(x, y);
      }
      ctx.lineTo(W + 10, H);
      ctx.closePath();
      ctx.fill();
    };
    hill(186, 11, 0.5, '#a5e0ad', 1.3);
    hill(199, 10, 2.2, '#7bcd95', 1.7);

    // 山脊上的圆灌木（后排，稍淡）
    const bush = (x, y, r, col) => {
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(x - r * 0.72, y, r * 0.66, 0, Math.PI * 2);
      ctx.arc(x, y - r * 0.34, r * 0.86, 0, Math.PI * 2);
      ctx.arc(x + r * 0.74, y, r * 0.6, 0, Math.PI * 2);
      ctx.fill();
    };
    for (let i = 0; i < 7; i++) {
      const bx = ((i * 83 + 26) / 540) * W;
      bush(bx + Math.sin(t * 0.8 + i) * 0.6, 197 + (i % 2) * 4, 8 + (i % 3) * 2.5, i % 2 ? 'rgba(78,164,120,.85)' : 'rgba(96,182,128,.85)');
    }

    // ----- 草地（前景大草坡） -----
    g = ctx.createLinearGradient(0, 206, 0, H);
    g.addColorStop(0, '#93e08e');
    g.addColorStop(0.45, '#66c475');
    g.addColorStop(1, '#3f9a60');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(-10, H);
    ctx.lineTo(-10, 223);
    ctx.bezierCurveTo(W * 0.25, 205, W * 0.75, 205, W + 10, 223);
    ctx.lineTo(W + 10, H);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = 'rgba(228,255,208,.55)';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(-10, 223);
    ctx.bezierCurveTo(W * 0.25, 205, W * 0.75, 205, W + 10, 223);
    ctx.stroke();

    // 中间的浅色小空地（拔河 / 跳绳的小舞台）
    ctx.fillStyle = 'rgba(255,240,176,.28)';
    ctx.beginPath();
    ctx.ellipse(W * 0.5, GH + 8, W * 0.34, 20, 0, 0, Math.PI * 2);
    ctx.fill();

    // 花朵（会轻轻摇；都在边角 / 底部，不挡主角）
    const flower = (fx, fy, col, n) => {
      const sway = Math.sin(t * 1.6 + fx * 0.05) * 3.4;
      ctx.strokeStyle = '#3c8a55';
      ctx.lineWidth = 1.5;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(fx, fy);
      ctx.quadraticCurveTo(fx + sway * 0.4, fy - 5, fx + sway, fy - 9);
      ctx.stroke();
      const hx = fx + sway, hy = fy - 9;
      for (let i = 0; i < 5; i++) {
        const a = (i / 5) * Math.PI * 2 + n;
        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.arc(hx + Math.cos(a) * 2.5, hy + Math.sin(a) * 2.5, 1.9, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = '#ffe07a';
      ctx.beginPath();
      ctx.arc(hx, hy, 1.7, 0, Math.PI * 2);
      ctx.fill();
    };
    const FCOL = ['#ffb3d1', '#fff1f6', '#ffd98a'];
    const fxList = [[0.05, 254], [0.125, 262], [0.905, 258], [0.965, 250], [0.33, 265], [0.67, 263]];
    for (let i = 0; i < fxList.length; i++) flower(fxList[i][0] * W, fxList[i][1], FCOL[i % 3], i * 1.3);

    // 草叶
    ctx.strokeStyle = 'rgba(52,134,80,.6)';
    ctx.lineWidth = 1.5;
    ctx.lineCap = 'round';
    for (let i = 0; i < 26; i++) {
      const gx = ((i * 71 + 17) % (W + 20)) - 10;
      const gy = 226 + ((i * 37) % 36) + Math.sin((gx / W) * Math.PI) * -8;
      const sw = Math.sin(t * 1.9 + i * 0.8) * 1.6;
      ctx.beginPath();
      ctx.moveTo(gx, gy);
      ctx.quadraticCurveTo(gx + sw * 0.5, gy - 3.4, gx + sw + (i % 2 ? 1.8 : -1.8), gy - 6.4);
      ctx.stroke();
    }

    // 漂浮的小光点
    for (let i = 0; i < 10; i++) {
      const px = ((i * 97 + 40) % W) + Math.sin(t * 0.7 + i * 1.9) * 10;
      const py = 150 + ((i * 53) % 76) + Math.cos(t * 0.9 + i) * 6;
      const a = 0.18 + 0.22 * (0.5 + 0.5 * Math.sin(t * 2.1 + i * 1.4));
      ctx.fillStyle = 'rgba(255,252,220,' + a.toFixed(3) + ')';
      ctx.beginPath();
      ctx.arc(px, py, 1.4 + (i % 3) * 0.5, 0, Math.PI * 2);
      ctx.fill();
    }

    // ----- 两只小蝴蝶（在草坡上方绕着飞，循环微动，让画面有生气） -----
    const bfs = [
      { cx: W * 0.62, cy: 172, ax: W * 0.075, ay: 11, sp: 0.62, fl: 11, cols: ['rgba(255,170,210,.92)', 'rgba(255,214,140,.92)'] },
      { cx: W * 0.30, cy: 184, ax: W * 0.055, ay: 8, sp: -0.48, fl: 12.5, cols: ['rgba(170,214,255,.92)', 'rgba(206,190,255,.92)'] }
    ];
    for (let k = 0; k < bfs.length; k++) {
      const bf = bfs[k];
      const bx = bf.cx + Math.sin(t * bf.sp + k * 2.2) * bf.ax;
      const by = bf.cy + Math.sin(t * 1.7 + k * 1.4) * bf.ay + Math.cos(t * 0.9 + k) * 4;
      const flap = Math.abs(Math.sin(t * bf.fl + k * 3));
      const tilt = Math.cos(t * bf.sp + k * 2.2) * 0.5;
      ctx.save();
      ctx.translate(bx, by);
      ctx.rotate(tilt);
      ctx.fillStyle = bf.cols[0];
      ctx.beginPath();
      ctx.ellipse(-3.2 * flap - 0.6, -1.4, 3.4 * (0.45 + 0.55 * flap), 2.6, -0.5, 0, Math.PI * 2);
      ctx.ellipse(3.2 * flap + 0.6, -1.4, 3.4 * (0.45 + 0.55 * flap), 2.6, 0.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = bf.cols[1];
      ctx.beginPath();
      ctx.ellipse(-2.6 * flap - 0.4, 1.6, 2.4 * (0.45 + 0.55 * flap), 1.9, -0.3, 0, Math.PI * 2);
      ctx.ellipse(2.6 * flap + 0.4, 1.6, 2.4 * (0.45 + 0.55 * flap), 1.9, 0.3, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(70,50,60,.85)';
      ctx.beginPath();
      ctx.ellipse(0, 0, 0.9, 2.5, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // 四周淡淡压暗，把视线聚到中间小舞台
    const vg = ctx.createRadialGradient(W * 0.5, H * 0.5, H * 0.42, W * 0.5, H * 0.5, W * 0.72);
    vg.addColorStop(0, 'rgba(0,0,0,0)');
    vg.addColorStop(1, 'rgba(20,40,70,.22)');
    ctx.fillStyle = vg;
    ctx.fillRect(0, 0, W, H);
  },

  // ================= 启动页传送门（启动页沙盒的唯一入口，造型与游戏内通关传送门一致） =================
  // 同一个圆拱门框（深色描边 + 暖金内描边）、门楣两颗指示灯、暖黄光晕；门内加旋转漩涡 + 上升星点，
  // 上方挂一块轻浮的「进入」小牌子。hover = 指针悬停高亮 0~1。
  splashPortal(ctx, x, y, w, h, time, hover) {
    const t = time, hv = Math.max(0, Math.min(1, hover || 0));
    const pulse = 0.5 + 0.5 * Math.sin(t * 3);
    const cx = x + w / 2, cy = y + h * 0.58;

    // 暖黄光晕（和通关传送门同一套颜色；悬停时更亮更大）
    const glow = ctx.createRadialGradient(cx, cy, 4, cx, cy, w * (1.02 + hv * 0.2));
    glow.addColorStop(0, 'rgba(255,226,150,' + (0.30 + pulse * 0.16 + hv * 0.18).toFixed(3) + ')');
    glow.addColorStop(1, 'rgba(255,226,150,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(x - w * 1.3, y - 36, w * 3.6, h + 72);

    // 门内漩涡（裁剪到圆拱内部）
    ctx.save();
    this.roundRect(ctx, x + 3, y + 7, w - 6, h - 9, 7);
    ctx.clip();
    const inner = ctx.createLinearGradient(0, y + 4, 0, y + h);
    inner.addColorStop(0, 'rgba(74,52,104,.88)');
    inner.addColorStop(0.55, 'rgba(42,32,78,.92)');
    inner.addColorStop(1, 'rgba(24,22,52,.95)');
    ctx.fillStyle = inner;
    ctx.fillRect(x, y, w, h);
    ctx.save();
    ctx.translate(cx, cy);
    ctx.lineCap = 'round';
    for (let i = 0; i < 4; i++) {
      const a0 = t * (0.9 + i * 0.22) * (i % 2 ? -1 : 1) + i * 1.9;
      const rad = 4 + i * 4.2 + Math.sin(t * 2 + i) * 0.8;
      ctx.strokeStyle = 'rgba(255,' + (214 - i * 14) + ',' + (130 + i * 22) + ',' + (0.55 - i * 0.09).toFixed(2) + ')';
      ctx.lineWidth = 2.1 - i * 0.3;
      ctx.beginPath();
      ctx.arc(0, 0, rad, a0, a0 + 1.5 + i * 0.35);
      ctx.stroke();
    }
    const cg = ctx.createRadialGradient(0, 0, 0, 0, 0, 9);
    cg.addColorStop(0, 'rgba(255,246,214,' + (0.55 + pulse * 0.3).toFixed(3) + ')');
    cg.addColorStop(1, 'rgba(255,226,150,0)');
    ctx.fillStyle = cg;
    ctx.beginPath();
    ctx.arc(0, 0, 9, 0, Math.PI * 2);
    ctx.fill();
    // 往上升的小星点
    for (let i = 0; i < 5; i++) {
      const u = (t * 0.45 + i * 0.2) % 1;
      const px = -9 + ((i * 53) % 19) + Math.sin(t * 3 + i) * 1.6;
      const py = h * 0.2 - h * 0.42 * u;
      ctx.fillStyle = 'rgba(255,240,190,' + (0.7 * (1 - u)).toFixed(3) + ')';
      ctx.beginPath();
      ctx.arc(px, py, 1.1, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
    ctx.restore();

    // 门框：与游戏内 Render.goal 同款圆拱（深色粗描边 + 内侧暖金细描边 + 半透明暖黄底）
    ctx.save();
    this.roundRect(ctx, x, y + 4, w, h - 4, 8);
    ctx.fillStyle = 'rgba(255,232,170,' + (0.14 + pulse * 0.1 + hv * 0.1).toFixed(3) + ')';
    ctx.fill();
    this.roundRect(ctx, x, y + 4, w, h - 4, 8);
    ctx.strokeStyle = '#2b2338';
    ctx.lineWidth = 4 + hv * 0.8;
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255,212,121,' + (0.5 + pulse * 0.3 + hv * 0.2).toFixed(3) + ')';
    ctx.lineWidth = 1.4;
    this.roundRect(ctx, x + 4, y + 8, w - 8, h - 8, 6);
    ctx.stroke();
    ctx.restore();

    // 指示灯：两颗常亮的绿灯（呼吸闪烁），位置与通关传送门一致
    for (let i = 0; i < 2; i++) {
      const lc = x + 12 + i * 15;
      const on = 0.75 + 0.25 * Math.sin(t * 4 + i * 1.4);
      const rg = ctx.createRadialGradient(lc, y - 2, 0, lc, y - 2, 8);
      rg.addColorStop(0, 'rgba(143,227,182,' + (0.45 * on + hv * 0.2).toFixed(3) + ')');
      rg.addColorStop(1, 'rgba(143,227,182,0)');
      ctx.fillStyle = rg;
      ctx.beginPath();
      ctx.arc(lc, y - 2, 8, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#8fe3b6';
      ctx.beginPath();
      ctx.arc(lc, y - 2, 3, 0, Math.PI * 2);
      ctx.fill();
    }

    // 门楣「进入」提示牌（轻轻上下浮动，悬停时微微上抬）
    const bob = Math.sin(t * 2.4) * 1.4 - hv * 1.2;
    const tw = 30, th = 11.5;
    const tx = cx - tw / 2, ty = y - 21 + bob;
    ctx.save();
    ctx.font = '800 8px "PingFang SC","Microsoft YaHei","Noto Sans SC",system-ui,sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    this.roundRect(ctx, tx, ty, tw, th, 5.5);
    ctx.fillStyle = 'rgba(43,35,56,' + (0.84 + hv * 0.12).toFixed(3) + ')';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,212,121,' + (0.65 + pulse * 0.25 + hv * 0.1).toFixed(3) + ')';
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx - 3, ty + th - 0.4);
    ctx.lineTo(cx + 3, ty + th - 0.4);
    ctx.lineTo(cx, ty + th + 3.4);
    ctx.closePath();
    ctx.fillStyle = 'rgba(43,35,56,.88)';
    ctx.fill();
    ctx.fillStyle = '#ffe2a0';
    ctx.fillText('进入', cx, ty + th / 2 + 0.4);
    ctx.restore();
  },

  // ================= 选关页背景：夜色小舞台 =================
  // 独立的夜景插画：星空 + 月亮 + 远山，底部一条“缩小的插画带”（小柱子 + 五只小角色在蹦跶），
  // 画完整体压暗，只当背景陪衬；关卡格子是 DOM 层，永远盖在它上面。
  selectBackdrop(ctx, time, W = 480, H = 270, elastic = false) {
    const t = time;

    // 夜空（普通绳：靛蓝暖金夜色；弹性绳：青蓝弹簧主题夜空，一眼就能区分两种模式）
    let g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, elastic ? '#0b2b42' : '#131a3c');
    g.addColorStop(0.5, elastic ? '#081c36' : '#0e1430');
    g.addColorStop(1, elastic ? '#05111f' : '#090c1a');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);

    // 顶部柔光
    const rg = ctx.createRadialGradient(W * 0.5, -10, 10, W * 0.5, -10, W * 0.62);
    rg.addColorStop(0, elastic ? 'rgba(80,220,255,.28)' : 'rgba(120,150,255,.24)');
    rg.addColorStop(0.55, elastic ? 'rgba(60,185,230,.10)' : 'rgba(100,125,235,.08)');
    rg.addColorStop(1, elastic ? 'rgba(60,185,230,0)' : 'rgba(100,125,235,0)');
    ctx.fillStyle = rg;
    ctx.fillRect(0, 0, W, 190);

    // 星星（位置固定不闪跳，只做明暗呼吸）
    for (let i = 0; i < 38; i++) {
      const hx = Math.abs(Math.sin(i * 12.9898 + 0.7) * 43758.5453) % 1;
      const hy = Math.abs(Math.sin(i * 78.233 + 1.7) * 12345.678) % 1;
      const x = hx * W;
      const y = 6 + hy * 178;
      const tw = 0.22 + 0.55 * (0.5 + 0.5 * Math.sin(t * (1.1 + (i % 3) * 0.5) + i * 1.7));
      ctx.fillStyle = (elastic ? 'rgba(208,247,255,' : 'rgba(225,238,255,') + tw.toFixed(3) + ')';
      ctx.beginPath();
      ctx.arc(x, y, i % 7 === 0 ? 1.35 : 0.85, 0, Math.PI * 2);
      ctx.fill();
    }

    // 弹性绳主题：夜空里飘着一根发光的弹簧线（柔和、不抢戏）
    if (elastic) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.lineCap = 'round';
      for (let pass = 0; pass < 2; pass++) {
        ctx.beginPath();
        for (let x = -10; x <= W + 10; x += 4) {
          const u = x / W;
          const y = 128 + Math.sin(x * 0.15 + t * 1.3) * 9 + Math.sin(u * Math.PI * 2 * 1.4 - t * 0.5) * 11;
          if (x === -10) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = 'rgba(120,225,255,' + (pass === 0 ? '.08' : '.16') + ')';
        ctx.lineWidth = pass === 0 ? 6 : 2.2;
        ctx.stroke();
      }
      ctx.restore();
    }

    // 月亮（带柔光，淡淡的）
    const mx = W * 0.88, my = 34;
    const mg = ctx.createRadialGradient(mx, my, 2, mx, my, 44);
    mg.addColorStop(0, elastic ? 'rgba(205,246,255,.36)' : 'rgba(255,240,200,.34)');
    mg.addColorStop(1, elastic ? 'rgba(205,246,255,0)' : 'rgba(255,240,200,0)');
    ctx.fillStyle = mg;
    ctx.fillRect(mx - 44, my - 44, 88, 88);
    ctx.fillStyle = elastic ? 'rgba(216,248,255,.62)' : 'rgba(255,240,200,.6)';
    ctx.beginPath();
    ctx.arc(mx, my, 11.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = elastic ? 'rgba(150,205,226,.38)' : 'rgba(210,190,150,.35)';
    ctx.beginPath();
    ctx.arc(mx - 3.5, my - 2.5, 2.3, 0, Math.PI * 2);
    ctx.arc(mx + 4, my + 3.4, 1.7, 0, Math.PI * 2);
    ctx.arc(mx + 2.5, my - 4.6, 1.2, 0, Math.PI * 2);
    ctx.fill();

    // 远山剪影（深色，压在中景）
    const sil = (baseY, amp, phase, col, freq) => {
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.moveTo(-10, H);
      ctx.lineTo(-10, baseY);
      for (let x = -10; x <= W + 10; x += 10) {
        const u = x / W;
        const y = baseY - Math.sin(u * Math.PI * 2 * freq + phase) * amp - Math.sin(u * Math.PI * 4 * freq + phase * 2.1) * amp * 0.3;
        ctx.lineTo(x, y);
      }
      ctx.lineTo(W + 10, H);
      ctx.closePath();
      ctx.fill();
    };
    sil(208, 13, 0.8, elastic ? '#0c2c40' : '#121b3d', 1.2);
    sil(220, 10, 2.6, elastic ? '#0a2236' : '#0f1630', 1.6);

    // ----- 底部“缩小的插画带” -----
    // 小山坡草地
    const meadow = ctx.createLinearGradient(0, 238, 0, H);
    meadow.addColorStop(0, elastic ? '#1f6c6e' : '#2c5860');
    meadow.addColorStop(0.5, elastic ? '#154b58' : '#1f414f');
    meadow.addColorStop(1, elastic ? '#0c2b3b' : '#12283a');
    ctx.fillStyle = meadow;
    ctx.beginPath();
    ctx.moveTo(-10, H);
    ctx.lineTo(-10, 262);
    ctx.bezierCurveTo(W * 0.25, 246, W * 0.75, 246, W + 10, 262);
    ctx.lineTo(W + 10, H);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = elastic ? 'rgba(150,235,248,.28)' : 'rgba(150,230,210,.22)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(-10, 262);
    ctx.bezierCurveTo(W * 0.25, 246, W * 0.75, 246, W + 10, 262);
    ctx.stroke();

    // 两根卡通小石柱（贴在左右两角，矮矮的，被丢在背景里）
    const pillar = (px, py, s, tilt) => {
      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(tilt);
      ctx.scale(s, s);
      // 柱身
      const pg = ctx.createLinearGradient(-7, 0, 7, 0);
      pg.addColorStop(0, '#465888');
      pg.addColorStop(0.55, '#374873');
      pg.addColorStop(1, '#283457');
      ctx.fillStyle = pg;
      this.roundRect(ctx, -6.4, -38, 12.8, 42, 3.2);
      ctx.fill();
      // 柱身刻线
      ctx.strokeStyle = 'rgba(18,24,48,.4)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(-4.2, -28);
      ctx.lineTo(4.2, -28);
      ctx.moveTo(-4.2, -17);
      ctx.lineTo(4.2, -17);
      ctx.stroke();
      // 柱头（两层小帽）
      ctx.fillStyle = '#54689e';
      this.roundRect(ctx, -8.6, -44, 17.2, 6.4, 3.2);
      ctx.fill();
      ctx.fillStyle = '#667cb4';
      this.roundRect(ctx, -6.8, -48.2, 13.6, 5, 2.5);
      ctx.fill();
      // 柱顶青苔 + 小嫩芽
      ctx.fillStyle = 'rgba(92,190,140,.75)';
      ctx.beginPath();
      ctx.ellipse(-2.4, -48, 3.6, 1.5, -0.15, 0, Math.PI * 2);
      ctx.fill();
      const sw = Math.sin(t * 1.7 + px) * 0.12;
      ctx.strokeStyle = '#5cc98f';
      ctx.lineWidth = 1.2;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(1.6, -48.2);
      ctx.quadraticCurveTo(2.2 + sw * 2, -52, 3.4 + sw * 4, -53.6);
      ctx.stroke();
      ctx.fillStyle = '#7ee0a8';
      ctx.beginPath();
      ctx.ellipse(4.4 + sw * 4, -54.2, 2.1, 1.2, -0.5, 0, Math.PI * 2);
      ctx.fill();
      // 柱身小星刻印
      ctx.fillStyle = 'rgba(255,214,130,.38)';
      ctx.beginPath();
      ctx.arc(0, -22.5, 1.7, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    };
    pillar(W * 0.024, 269, 0.84, -0.05);
    pillar(W * 0.974, 269, 0.8, 0.06);

    // 五只迷你小角色在底部蹦跶（小、暗、不抢戏）
    const PAL = {
      fox: { type: 'fox', body: '#f0894b', dark: '#b9542b', light: '#ffe3c2' },
      frog: { type: 'frog', body: '#63c98f', dark: '#357f57', light: '#d8ffe9' },
      bunny: { type: 'bunny', body: '#e9e4f4', dark: '#b3aec6', light: '#ffffff', inner: '#ffb0c8' },
      panda: { type: 'panda', body: '#f4f6fa', dark: '#2b2e3a', light: '#ffffff', inner: '#2b2e3a' },
      chick: { type: 'chick', body: '#ffd75e', dark: '#d99a22', light: '#fff3bd', inner: '#ff9f4a' }
    };
    const mini = (k, x, facing, bob, sway, ph) => {
      const a = {
        pal: PAL[k], w: 10, h: 14, x: -5, y: -14,
        facing, walkPhase: t * 2.2 + ph, onGround: true, vy: 0, vx: facing * 18,
        crawling: false, crawlVis: 0, climbVis: 0, squashVis: 0,
        takeoffT: 0, landT: 0, exprFear: 0.08, exprStrain: 0, invuln: 0,
        falling: false, wallDir: 1
      };
      const hop = Math.abs(Math.sin(t * bob + ph)) * sway;
      ctx.save();
      ctx.translate(x, 267 - hop);
      ctx.rotate(Math.sin(t * bob + ph) * 0.05 * (sway > 3 ? 1 : 0.4));
      ctx.scale(0.84, 0.84);
      this.player(ctx, a, t);
      ctx.restore();
    };
    mini('bunny', W * 0.068, 1, 2.0, 4.5, 0.3);
    mini('fox', W * 0.168, 1, 2.4, 3.2, 1.8);
    mini('frog', W * 0.785, -1, 2.6, 5.5, 0.9);
    mini('panda', W * 0.868, -1, 2.1, 4.2, 2.6);
    mini('chick', W * 0.938, -1, 2.8, 3.8, 1.2);

    // 整体压暗（越靠下越暗一点；插画只是陪衬，绝不和关卡格子抢视线）
    const dim = ctx.createLinearGradient(0, 196, 0, H);
    dim.addColorStop(0, 'rgba(7,9,20,0)');
    dim.addColorStop(0.42, 'rgba(7,9,20,.34)');
    dim.addColorStop(1, 'rgba(7,9,20,.52)');
    ctx.fillStyle = dim;
    ctx.fillRect(0, 196, W, H - 196);

    // 四周轻微暗角
    const vg = ctx.createRadialGradient(W * 0.5, H * 0.44, H * 0.36, W * 0.5, H * 0.44, W * 0.72);
    vg.addColorStop(0, 'rgba(0,0,0,0)');
    vg.addColorStop(1, 'rgba(4,6,14,.4)');
    ctx.fillStyle = vg;
    ctx.fillRect(0, 0, W, H);
  },

  // ===== 吃蛋糕头顶小图标（世界坐标，飘起淡出；每只动物的图标和颜色都不同） =====
  // 小狐：粉红爱心；小蛙：音符；小兔：爱心 + 小星星；熊猫：金色星光；小鸡：感叹号 + 星光
  eatFx(ctx, p, time) {
    const es = eatState(p);
    if (!es || es.env <= 0.01) return;
    if (p.falling || Math.min(1, p.squashVis || 0) > 0.6) return;
    const type = (p.pal && p.pal.type) || 'fox';
    const table = {
      fox: [{ k: 'heart', c: '#ff8fb0' }, { k: 'heart', c: '#ffb066' }, { k: 'heart', c: '#ff9fc0' }],
      frog: [{ k: 'note', c: '#8fe3b6' }, { k: 'note', c: '#7fd8ff' }, { k: 'note', c: '#c4f4d2' }],
      bunny: [{ k: 'heart', c: '#ff9ec4' }, { k: 'spark', c: '#fff1b8' }, { k: 'heart', c: '#ffc2d8' }],
      panda: [{ k: 'spark', c: '#fff3c0' }, { k: 'spark', c: '#bfe6ff' }, { k: 'heart', c: '#ffc2d8' }],
      chick: [{ k: 'bang', c: '#ffd75e' }, { k: 'spark', c: '#fff3a0' }, { k: 'spark', c: '#ffb066' }],
      dog: [{ k: 'bone', c: '#ffe9c9' }, { k: 'heart', c: '#ff9e88' }, { k: 'bone', c: '#ffd2a6' }]
    };
    const spec = table[type] || table.fox;
    const cv = Math.max(p.crawlVis || 0, p.climbVis || 0);
    const headTop = p.y + p.h - (30.1 - 11.8 * cv);
    const life = 0.72;
    ctx.save();
    for (let i = 0; i < spec.length; i++) {
      const t0 = 0.05 + i * 0.19;
      const age = es.el - t0;
      if (age < 0 || age > life) continue;
      const k = age / life;
      const a = Math.min(1, k / 0.14) * Math.min(1, (1 - k) / 0.34) * es.env;
      if (a <= 0.01) continue;
      const side = i === 0 ? 0 : (i === 1 ? -1 : 1);
      const x = p.cx + side * (5.2 + k * 5.2) + Math.sin(age * 5 + i * 2.1) * 1.3;
      const y = headTop - 3.6 - k * 11.5 + Math.sin(k * Math.PI) * 1.1 + (i === 0 ? -2.2 : 0);
      const sc = (i === 0 ? 3.3 : 2.5) * (0.55 + 0.45 * Math.min(1, k / 0.16));
      ctx.save();
      ctx.globalAlpha = a * 0.96;
      ctx.shadowColor = 'rgba(14,18,34,.4)';
      ctx.shadowBlur = 2;
      ctx.shadowOffsetY = 0.7;
      const kind = spec[i].k;
      if (kind === 'heart') this.heartShape(ctx, x, y, sc, spec[i].c);
      else if (kind === 'note') this.noteShape(ctx, x, y, sc, spec[i].c);
      else if (kind === 'spark') this.sparkShape(ctx, x, y, sc, spec[i].c);
      else if (kind === 'bone') this.boneShape(ctx, x, y, sc, spec[i].c);
      else this.bangShape(ctx, x, y, sc, spec[i].c);
      ctx.restore();
    }
    ctx.restore();
  },

  heartShape(ctx, x, y, s, col) {
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.moveTo(x, y + s * 0.95);
    ctx.bezierCurveTo(x - s * 1.55, y - s * 0.15, x - s * 0.95, y - s * 1.2, x, y - s * 0.42);
    ctx.bezierCurveTo(x + s * 0.95, y - s * 1.2, x + s * 1.55, y - s * 0.15, x, y + s * 0.95);
    ctx.closePath();
    ctx.fill();
  },

  sparkShape(ctx, x, y, s, col) {
    ctx.fillStyle = col;
    const k = 0.22;
    ctx.beginPath();
    ctx.moveTo(x, y - s * 1.12);
    ctx.quadraticCurveTo(x + s * k, y - s * k, x + s * 1.12, y);
    ctx.quadraticCurveTo(x + s * k, y + s * k, x, y + s * 1.12);
    ctx.quadraticCurveTo(x - s * k, y + s * k, x - s * 1.12, y);
    ctx.quadraticCurveTo(x - s * k, y - s * k, x, y - s * 1.12);
    ctx.closePath();
    ctx.fill();
  },

  noteShape(ctx, x, y, s, col) {
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.ellipse(x - s * 0.28, y + s * 0.52, s * 0.58, s * 0.44, -0.4, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = col;
    ctx.lineWidth = s * 0.32;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x + s * 0.22, y + s * 0.42);
    ctx.lineTo(x + s * 0.22, y - s * 0.85);
    ctx.quadraticCurveTo(x + s * 0.95, y - s * 0.72, x + s * 0.78, y - s * 0.08);
    ctx.stroke();
    ctx.lineCap = 'butt';
  },

  bangShape(ctx, x, y, s, col) {
    ctx.strokeStyle = col;
    ctx.fillStyle = col;
    ctx.lineCap = 'round';
    ctx.lineWidth = s * 0.62;
    ctx.beginPath();
    ctx.moveTo(x, y - s * 0.95);
    ctx.lineTo(x, y + s * 0.02);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(x, y + s * 0.78, s * 0.34, 0, Math.PI * 2);
    ctx.fill();
    ctx.lineCap = 'butt';
  },

  boneShape(ctx, x, y, s, col) {
    // 小狗专属：一根斜着飘的小骨头
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(0.62);
    ctx.fillStyle = col;
    const w = s * 0.5, h = s * 0.19, r = s * 0.27;
    ctx.fillRect(-w, -h, w * 2, h * 2);
    ctx.beginPath();
    ctx.arc(-w, -h - r * 0.4, r, 0, Math.PI * 2);
    ctx.arc(-w, h + r * 0.4, r, 0, Math.PI * 2);
    ctx.arc(w, -h - r * 0.4, r, 0, Math.PI * 2);
    ctx.arc(w, h + r * 0.4, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  },

  // ================= 主菜单背景：会动的夜空小舞台 =================
  // 深靛夜空 + 缓慢流动的极光飘带 + 闪烁星空 + 定时流星 + 打盹的月亮 +
  // 层叠远山薄雾 + 草坡野花 + 萤火虫 + 角落里摇尾巴的小狐和蹦蹦跳跳的小兔
  menuBackdrop(ctx, time, W = 480, H = 270) {
    const t = time;

    // 夜空渐变
    let g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, '#101c44');
    g.addColorStop(0.45, '#192a5c');
    g.addColorStop(0.75, '#2b336e');
    g.addColorStop(1, '#3b3574');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);

    // 地平线暖光
    const warm = ctx.createRadialGradient(W * 0.5, H * 1.02, 10, W * 0.5, H * 1.02, W * 0.62);
    warm.addColorStop(0, 'rgba(255,170,150,.26)');
    warm.addColorStop(0.55, 'rgba(190,130,255,.10)');
    warm.addColorStop(1, 'rgba(120,110,255,0)');
    ctx.fillStyle = warm;
    ctx.fillRect(0, 90, W, H - 90);

    // 极光飘带：三条缓慢流动的柔光带（加色混合，多层叠加模拟柔边）
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';
    const ribbon = (baseY, amp, freq, speed, phase, col, width, alpha) => {
      for (let pass = 0; pass < 2; pass++) {
        ctx.beginPath();
        for (let x = -20; x <= W + 20; x += 14) {
          const u = x / W;
          const y = baseY
            + Math.sin(u * Math.PI * 2 * freq + t * speed + phase) * amp
            + Math.sin(u * Math.PI * 2 * freq * 2.3 - t * speed * 0.6 + phase * 1.7) * amp * 0.42;
          if (x === -20) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = col;
        ctx.globalAlpha = pass === 0 ? alpha * 0.55 : alpha;
        ctx.lineWidth = pass === 0 ? width * 1.9 : width;
        ctx.stroke();
      }
    };
    ribbon(72, 13, 0.9, 0.34, 0.4, '#54e0c0', 13, 0.10);
    ribbon(92, 17, 0.7, -0.28, 2.1, '#7d8cff', 15, 0.10);
    ribbon(56, 10, 1.2, 0.22, 4.0, '#d18cff', 10, 0.075);
    ctx.restore();

    // 星星：位置固定，只做明暗呼吸；每隔几颗带十字星芒
    for (let i = 0; i < 54; i++) {
      const hx = Math.abs(Math.sin(i * 12.9898 + 0.7) * 43758.5453) % 1;
      const hy = Math.abs(Math.sin(i * 78.233 + 1.7) * 12345.678) % 1;
      const x = hx * W;
      const y = 4 + hy * 150;
      const tw = 0.5 + 0.5 * Math.sin(t * (0.9 + (i % 4) * 0.35) + i * 1.7);
      const a = 0.2 + 0.62 * tw;
      const r = i % 9 === 0 ? 1.3 : (i % 3 === 0 ? 1.0 : 0.75);
      ctx.fillStyle = 'rgba(228,240,255,' + a.toFixed(3) + ')';
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
      if (i % 9 === 0) {
        const s = 2.2 + 2.0 * tw;
        ctx.strokeStyle = 'rgba(210,232,255,' + (a * 0.55).toFixed(3) + ')';
        ctx.lineWidth = 0.7;
        ctx.beginPath();
        ctx.moveTo(x - s, y); ctx.lineTo(x + s, y);
        ctx.moveTo(x, y - s); ctx.lineTo(x, y + s);
        ctx.stroke();
      }
    }

    // 流星：每个周期前 0.8 秒划过一颗
    const shoot = (phase, x0, y0, dx, dy, span) => {
      const cyc = ((t + phase) % span + span) % span;
      if (cyc > 0.8) return;
      const k = cyc / 0.8;
      const x = x0 + dx * k;
      const y = y0 + dy * k;
      const lg = ctx.createLinearGradient(x, y, x - dx * 0.17, y - dy * 0.17);
      lg.addColorStop(0, 'rgba(255,250,220,.95)');
      lg.addColorStop(0.3, 'rgba(190,230,255,.55)');
      lg.addColorStop(1, 'rgba(160,210,255,0)');
      ctx.strokeStyle = lg;
      ctx.lineWidth = 1.7;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x - dx * 0.17, y - dy * 0.17);
      ctx.stroke();
      ctx.fillStyle = 'rgba(255,252,235,' + (0.45 + 0.55 * Math.sin(k * Math.PI)).toFixed(3) + ')';
      ctx.beginPath();
      ctx.arc(x, y, 1.7, 0, Math.PI * 2);
      ctx.fill();
    };
    shoot(1.4, W * 0.68, 10, 120, 60, 6.4);
    shoot(4.1, W * 0.22, 8, 96, 44, 9.0);

    // 月亮：圆滚滚、眯眼打盹，慢慢左右轻晃，飘出小呼噜「z」
    {
      const mx = W * 0.875, my = 36;
      const glow = ctx.createRadialGradient(mx, my, 3, mx, my, 56);
      glow.addColorStop(0, 'rgba(255,240,190,.42)');
      glow.addColorStop(0.5, 'rgba(255,232,170,.14)');
      glow.addColorStop(1, 'rgba(255,232,170,0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(mx, my, 56, 0, Math.PI * 2);
      ctx.fill();
      ctx.save();
      ctx.translate(mx, my);
      ctx.rotate(Math.sin(t * 0.5) * 0.06 - 0.08);
      const mg = ctx.createRadialGradient(-4, -5, 2, 0, 0, 15);
      mg.addColorStop(0, '#fff9dd');
      mg.addColorStop(1, '#ffe6a4');
      ctx.fillStyle = mg;
      ctx.beginPath();
      ctx.arc(0, 0, 13.2, 0, Math.PI * 2);
      ctx.fill();
      // 陨石坑
      ctx.fillStyle = 'rgba(226,190,120,.4)';
      ctx.beginPath();
      ctx.arc(-4.6, -3.4, 2.3, 0, Math.PI * 2);
      ctx.arc(5.0, 4.6, 1.7, 0, Math.PI * 2);
      ctx.arc(4.4, -5.4, 1.1, 0, Math.PI * 2);
      ctx.fill();
      // 打盹的眯眼 + 微笑 + 腮红
      const doze = 0.5 + 0.5 * Math.sin(t * 0.9);
      ctx.strokeStyle = 'rgba(146,100,58,.85)';
      ctx.lineWidth = 1.1;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(-5.6, -0.3 + doze * 0.2);
      ctx.quadraticCurveTo(-4.1, 1.0, -2.6, -0.3 + doze * 0.2);
      ctx.moveTo(2.6, -0.3 + doze * 0.2);
      ctx.quadraticCurveTo(4.1, 1.0, 5.6, -0.3 + doze * 0.2);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, 2.3, 2.0, 0.15 * Math.PI, 0.85 * Math.PI);
      ctx.stroke();
      ctx.fillStyle = 'rgba(255,150,150,.42)';
      ctx.beginPath();
      ctx.ellipse(-7.4, 2.2, 1.8, 1.1, 0, 0, Math.PI * 2);
      ctx.ellipse(7.4, 2.2, 1.8, 1.1, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      // 小呼噜「z」往上飘
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (let i = 0; i < 2; i++) {
        const ph = ((t * 0.22 + i * 0.5) % 1 + 1) % 1;
        const a = Math.sin(ph * Math.PI) * 0.55;
        if (a <= 0.02) continue;
        const zx = mx - 19 - ph * 12 - i * 5;
        const zy = my - 11 - ph * 14 - i * 2;
        const zs = 2.2 + ph * 1.6;
        ctx.strokeStyle = 'rgba(255,244,205,' + a.toFixed(3) + ')';
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.moveTo(zx - zs, zy - zs); ctx.lineTo(zx + zs, zy - zs);
        ctx.lineTo(zx - zs, zy + zs); ctx.lineTo(zx + zs, zy + zs);
        ctx.stroke();
      }
    }

    // 远山剪影（两层）
    const hill = (baseY, amp, phase, freq, col) => {
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.moveTo(-10, H);
      ctx.lineTo(-10, baseY);
      for (let x = -10; x <= W + 10; x += 10) {
        const u = x / W;
        const y = baseY
          - Math.sin(u * Math.PI * 2 * freq + phase) * amp
          - Math.sin(u * Math.PI * 4 * freq + phase * 2.3) * amp * 0.32;
        ctx.lineTo(x, y);
      }
      ctx.lineTo(W + 10, H);
      ctx.closePath();
      ctx.fill();
    };
    hill(214, 15, 0.6, 1.1, '#1b2652');
    hill(228, 11, 2.4, 1.5, '#182148');

    // 山间薄雾
    const mist = ctx.createLinearGradient(0, 198, 0, 244);
    mist.addColorStop(0, 'rgba(150,170,255,0)');
    mist.addColorStop(0.5, 'rgba(150,170,255,.09)');
    mist.addColorStop(1, 'rgba(150,170,255,0)');
    ctx.fillStyle = mist;
    ctx.fillRect(0, 198, W, 46);

    // 前景草坡
    const grass = ctx.createLinearGradient(0, 236, 0, H);
    grass.addColorStop(0, '#2f6f6b');
    grass.addColorStop(0.5, '#245258');
    grass.addColorStop(1, '#163544');
    ctx.fillStyle = grass;
    ctx.beginPath();
    ctx.moveTo(-10, H);
    ctx.lineTo(-10, 254);
    ctx.bezierCurveTo(W * 0.25, 238, W * 0.75, 238, W + 10, 254);
    ctx.lineTo(W + 10, H);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = 'rgba(150,236,208,.28)';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.moveTo(-10, 254);
    ctx.bezierCurveTo(W * 0.25, 238, W * 0.75, 238, W + 10, 254);
    ctx.stroke();

    // 草叶（随风摇）
    ctx.strokeStyle = 'rgba(110,206,164,.5)';
    ctx.lineWidth = 1.4;
    ctx.lineCap = 'round';
    for (let i = 0; i < 34; i++) {
      const gx = ((i * 71 + 17) % (W + 20)) - 10;
      const u = gx / W;
      const gy = 249 + (1 - Math.sin(u * Math.PI)) * 3.2 + ((i * 37) % 14);
      const sw = Math.sin(t * 1.9 + i * 0.8) * 2.0;
      ctx.beginPath();
      ctx.moveTo(gx, gy);
      ctx.quadraticCurveTo(gx + sw * 0.5, gy - 4.2, gx + sw + (i % 2 ? 2.0 : -2.0), gy - 7.4);
      ctx.stroke();
    }
    // 草坡上的小野花（两点发光的花瓣）
    for (let i = 0; i < 7; i++) {
      const fx = ((i * 97 + 40) % (W + 30)) - 15;
      const u = fx / W;
      const fy = 252 + (1 - Math.sin(u * Math.PI)) * 3.0 + ((i * 23) % 9);
      const glowA = 0.55 + 0.35 * Math.sin(t * 1.6 + i * 1.9);
      ctx.fillStyle = i % 2 ? 'rgba(255,196,222,' + glowA.toFixed(2) + ')' : 'rgba(255,236,160,' + glowA.toFixed(2) + ')';
      ctx.beginPath();
      ctx.arc(fx - 1.2, fy, 1.15, 0, Math.PI * 2);
      ctx.arc(fx + 1.2, fy, 1.15, 0, Math.PI * 2);
      ctx.arc(fx, fy - 1.2, 1.15, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(255,250,220,.85)';
      ctx.beginPath();
      ctx.arc(fx, fy, 0.8, 0, Math.PI * 2);
      ctx.fill();
    }

    // 萤火虫：在草坡上方慢慢飘，一明一暗
    for (let i = 0; i < 14; i++) {
      const bx = ((i * 83 + 34) / 520) * W;
      const fx = bx + Math.sin(t * (0.5 + (i % 3) * 0.16) + i * 1.9) * 24;
      const fy = 214 + ((i * 29) % 34) + Math.cos(t * (0.7 + (i % 2) * 0.2) + i * 1.3) * 8;
      const pulse = Math.max(0, Math.sin(t * (1.7 + (i % 4) * 0.3) + i * 2.2));
      const a = 0.18 + 0.82 * pulse * pulse;
      if (a <= 0.03) continue;
      const fr = 8 + (i % 3) * 3;
      const fg = ctx.createRadialGradient(fx, fy, 0, fx, fy, fr);
      fg.addColorStop(0, 'rgba(255,238,150,' + (0.46 * a).toFixed(3) + ')');
      fg.addColorStop(1, 'rgba(255,238,150,0)');
      ctx.fillStyle = fg;
      ctx.beginPath();
      ctx.arc(fx, fy, fr, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(255,248,196,' + (0.9 * a).toFixed(3) + ')';
      ctx.beginPath();
      ctx.arc(fx, fy, 1.4, 0, Math.PI * 2);
      ctx.fill();
    }

    // 四周轻微暗角
    const vg = ctx.createRadialGradient(W * 0.5, H * 0.46, H * 0.38, W * 0.5, H * 0.46, W * 0.72);
    vg.addColorStop(0, 'rgba(0,0,0,0)');
    vg.addColorStop(1, 'rgba(4,6,16,.4)');
    ctx.fillStyle = vg;
    ctx.fillRect(0, 0, W, H);

    // 角落里的小演员：左边小狐摇着尾巴张望，右边小兔一蹦一蹦
    const PAL = {
      fox: { type: 'fox', body: '#f0894b', dark: '#b9542b', light: '#ffe3c2' },
      bunny: { type: 'bunny', body: '#e9e4f4', dark: '#b3aec6', light: '#ffffff', inner: '#ffb0c8' }
    };
    const actor = (k, o) => Object.assign({
      pal: PAL[k], w: 10, h: 14, x: -5, y: -14,
      facing: 1, walkPhase: 0, onGround: true, vy: 0, vx: 0,
      crawling: false, crawlVis: 0, climbVis: 0, squashVis: 0,
      takeoffT: 0, landT: 0, exprFear: 0, exprStrain: 0, invuln: 0,
      falling: false, wallDir: 1, eatT: 0, eatDur: 0
    }, o || {});
    const drawActor = (a, x, feetY, k) => {
      ctx.save();
      ctx.translate(x, feetY);
      ctx.scale(k, k);
      this.player(ctx, a, t);
      ctx.restore();
    };

    // 小狐：站在左边草坡上，尾巴慢慢摇，偶尔左右张望
    const foxX = Math.max(34, W * 0.085);
    const foxA = actor('fox', {
      facing: 1, walkPhase: t * 1.1, vx: 10,
      exprFear: 0
    });
    drawActor(foxA, foxX, 261 + Math.sin(t * 2.0) * 0.8, 1.22);

    // 小兔：在右边草坡上一蹦一蹦
    const bunX = W - Math.max(34, W * 0.085);
    const hopT = 0.95;
    const hc = ((t % hopT) + hopT) % hopT / hopT;
    const ah = 9 * Math.max(0, Math.sin(hc * Math.PI));
    const inAir = ah > 0.5;
    const bunA = actor('bunny', {
      facing: -1,
      onGround: !inAir,
      vx: inAir ? -16 : 0,
      vy: inAir ? -Math.cos(hc * Math.PI) * 300 : 0,
      walkPhase: inAir ? t * 2.0 : 0,
      takeoffT: hc < 0.1 ? (0.1 - hc) * hopT : 0,
      landT: hc > 0.9 ? (hc - 0.9) * hopT : 0
    });
    if (inAir) {
      // 腾空时自己画影子，落地时由 player() 画
      ctx.fillStyle = 'rgba(0,0,0,.16)';
      ctx.beginPath();
      ctx.ellipse(bunX, 263, 8.4 * (1 - ah / 26), 1.9, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    drawActor(bunA, bunX, 263 - ah, 1.22);
  }
};

// 主题里的 body 是十六进制，转成稍亮的中色用于渐变第一层
function shadeMid(hex) {
  const n = parseInt(hex.slice(1), 16);
  const r = Math.min(255, ((n >> 16) & 255) * 1.12 + 8) | 0;
  const g = Math.min(255, ((n >> 8) & 255) * 1.12 + 8) | 0;
  const b = Math.min(255, (n & 255) * 1.12 + 8) | 0;
  return `rgb(${r},${g},${b})`;
}
