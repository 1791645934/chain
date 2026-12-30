// 像素小人：移动 / 跳跃 / 爬行（可贴地钻低缝、贴墙爬上踏板和台阶）/ 坠落贴墙爬行自救
// 按键列表检测：显式循环，不新建闭包/临时数组（readInput 每帧每个子步都会调用）
function _anyDown(list) {
  if (!list) return false;
  for (let i = 0; i < list.length; i++) if (Input.down(list[i])) return true;
  return false;
}
function _anyPressed(list) {
  if (!list) return false;
  for (let i = 0; i < list.length; i++) if (Input.pressed(list[i])) return true;
  return false;
}
class Player {
  constructor(opts) {
    this.name = opts.name;
    this.slot = opts.slot || 0;
    this.pal = opts.pal;
    this.keys = opts.keys || { left: [], right: [], jump: [], crawl: [] };
    this.remote = false;          // true = 输入来自 Net（未来联机的另一端）

    this.w = 10;
    this.standH = 14;
    this.crawlH = 8;
    this.h = this.standH;

    this.x = 0; this.y = 0;
    this.vx = 0; this.vy = 0;
    this.onGround = false;
    this.facing = 1;
    this.t = 0;
    this.walkPhase = 0;
    this.coyote = 0;
    this.buffer = 0;
    this.landT = 0;
    this.takeoffT = 0;       // 起跳拉伸剩余时间（视觉回弹，由 main 衰减）
    this.jumpPhase = 0;
    // 表情强度（0~1，由 main.js 按处境平滑驱动）：exprFear 惊恐/慌张，exprStrain 用力/咬牙
    this.exprFear = 0;
    this.exprStrain = 0;
    // 吃到蛋糕的开心表情剩余时间（秒，由 main.js 触发并衰减；>0 时渲染专属吃蛋糕表情）
    this.eatT = 0;
    this.eatDur = 0;
    this._trail = [];        // 空中残影采样（main.js 维护）
    this.justLanded = false;
    this.impact = 0;

    // 被踩扁的视觉量（0 = 原形，1 = 压扁到底），由 main 每帧平滑驱动
    this.squashVis = 0;
    this.squashOnT = 0;      // 连续被踩的时长：只有踩稳了才算一次踩踏（联机防抖）
    this.squashHold = 0;     // 视觉迟滞：短暂丢失判定也先保持压扁
    // 贴墙攀爬：按住爬行、紧贴墙或踏板侧面时，顺着墙往上爬（矮墙、崖壁、浮空踏板都能爬）
    this.climbingWall = false;
    // 借力弹跳（踩怪兽头）剩余保护时间：上升阶段不被「松开跳跃键截断」削弱
    this.bounceT = 0;
    // 联机时是否正站在队友头顶（由 main.js 的 standOnRemote 维护，用来只播一次落地音）
    this.onRemoteHead = false;
    // 复活无敌剩余秒数：> 0 时免疫尖刺/陷阱/怪兽与死亡判定，只做半透明闪烁
    this.invuln = 0;

    // 爬行：按住就缩身，没有冷却；crawlVis 只用于视觉平滑，避免站立/爬行切换时抽搐
    this.crawling = false;
    this.crawlVis = 0;       // 0 = 站立, 1 = 完全爬行（平滑过渡）
    this.climbVis = 0;       // 0 = 地面匍匐, 1 = 贴墙攀爬（平滑过渡，渲染用来切换攀爬姿态）
    this.groundY = 0;        // 最近一次站在地面时的脚底，用于镜头稳定

    // 坠落状态
    this.falling = false;
    this.fallT = 0;
    this.cling = false;      // 正贴着崖壁往上爬
    this.climbT = 0;
    this.clingGrace = 0;     // 贴墙宽限期：越过崖顶的瞬间仍保持吸附，避免「爬一下掉一下」
    this.mantled = false;    // 刚刚翻上平台
    this.rescued = false;
    this.wallX = 0;
    this.wallTop = 0;
    this.wallDir = 1;

    // 关卡状态：arrived 必须随 reset 清掉，否则换关会被判成立刻通关
    this.arrived = false;
    this.holdCrate = null;   // 手上拿着的木箱
    this.crawlLock = false;  // 拿箱子时不允许爬行（按钮已切成「拿取/投掷」）

    // 被绳子拖拽
    this.dragged = false;
    this.dragX = 0;
    this.dragY = 0;
    this.dragForce = 700;

    this.jumped = false;
    this.ctrl = { left: false, right: false, jumpHeld: false, jumpPressed: false, crawlHeld: false, crawlPressed: false };
    this._in = { left: false, right: false, jumpHeld: false, jumpPressed: false, crawlHeld: false, crawlPressed: false };
  }

  reset(x, y) {
    this.x = x; this.y = y;
    this.vx = 0; this.vy = 0;
    this.h = this.standH;
    this.onGround = false;
    this.coyote = 0;
    this.buffer = 0;
    this.landT = 0;
    this.takeoffT = 0;
    this.exprFear = 0;
    this.exprStrain = 0;
    this.eatT = 0;
    this.eatDur = 0;
    this._trail = [];
    this.crawling = false;
    this.crawlVis = 0;
    this.climbVis = 0;
    this.groundY = y + this.standH;
    this.squashVis = 0;
    this.squashOnT = 0;
    this.squashHold = 0;
    this.invuln = 0;
    this.climbingWall = false;
    this.bounceT = 0;
    this.onRemoteHead = false;
    this.falling = false;
    this.fallT = 0;
    this.cling = false;
    this.climbT = 0;
    this.clingGrace = 0;
    this.mantled = false;
    this.rescued = false;
    // 拖拽残留（拖拽方向/力度/蓄力）与动画相位一并清零：复活/复位后不带上一次的外力
    this.dragged = false;
    this.dragX = 0;
    this.dragY = 0;
    this.dragForce = 700;
    this._ropePrev = null;
    this._ropeFramePrev = null;      // 联机整帧硬上限扫掠起点（main 每帧物理前写入）
    this.wallX = 0;
    this.wallTop = 0;
    this.wallDir = 1;
    this.jumpPhase = 0;
    this.walkPhase = 0;
    this.t = 0;
    this.jumped = false;
    this.justLanded = false;
    this.impact = 0;
    this.arrived = false;
    this.holdCrate = null;
    this.crawlLock = false;
    const c0 = this.ctrl;
    c0.left = c0.right = c0.jumpHeld = c0.jumpPressed = c0.crawlHeld = c0.crawlPressed = false;
  }

  readInput() {
    if (this.remote) return Net.getRemoteInput(this.slot);   // Net 内部复用对象，不新建
    const k = this.keys;
    const c = this._in;
    c.left = _anyDown(k.left);
    c.right = _anyDown(k.right);
    c.jumpHeld = _anyDown(k.jump);
    c.jumpPressed = _anyPressed(k.jump);
    c.crawlHeld = _anyDown(k.crawl);
    c.crawlPressed = _anyPressed(k.crawl);
    return c;
  }

  update(dt, world) {
    this.t += dt;
    this.landT = Math.max(0, this.landT - dt);
    this.jumped = false;
    this.mantled = false;
    this.justLanded = false;   // 本帧刚落地的标记（音效用）
    this.impact = 0;           // 落地冲击强度 0~1

    const c = this.readInput();
    this.ctrl = c;

    if (this.falling) {
      this.updateFalling(dt, world, c);
      return;
    }

    if (this.crawlLock) this.crawling = false;

    const dir = (c.right ? 1 : 0) - (c.left ? 1 : 0);
    if (dir !== 0) this.facing = dir;

    // —— 爬行：按住就把高度 14 -> 8，可钻低矮缝隙；没有冷却 ——
    const wantCrawl = c.crawlHeld && !this.crawlLock;
    let targetH = this.standH;
    if (this.onGround && wantCrawl) targetH = this.crawlH;

    if (targetH > this.h) {
      const need = targetH - this.h;
      if (world.rectFree(this.x, this.y - need, this.w, targetH)) {
        this.y -= need;
        this.h = targetH;
      }
    } else if (targetH < this.h) {
      this.y += this.h - targetH;
      this.h = targetH;
    }
    this.crawling = this.h < this.standH - 0.1;

    // 视觉高度平滑：脚底锚点不动，只把身体缩放插值，避免上下抽搐
    const visTarget = this.crawling ? 1 : 0;
    this.crawlVis += (visTarget - this.crawlVis) * Math.min(1, 16 * dt);

    // —— 贴墙攀爬：按住爬行、紧贴任意挡在身前的墙/踏板侧面时，顺着墙往上爬 ——
    // 浮空踏板、矮台阶、崖壁都算；贴地钻矮缝时身体低于踏板底面，不会误触发爬墙。
    // 脚底已经站到墙顶（rise ≤ 0.5）不算贴墙，避免站在平台边缘时误抓自己的地面。
    let wall = null;
    if (!this.falling && wantCrawl && !this.crawlLock) {
      const w = world.touchingClimbWall(this);
      if (w) {
        // rise = 脚底到墙顶的高度差；允许略微超过墙顶（-10）继续吸附，
        // 这样到顶那一帧就能触发「翻上去」，不会在顶端一上一下地抖动
        const rise = (this.y + this.h) - w.topY;
        if (rise > -10 && rise < 150) wall = w;
      } else if (this.climbingWall) {
        // 顶端宽限：脚快越过墙顶的最后一两帧检测不到墙，沿用上次墙面，保证能翻上去
        const rise = (this.y + this.h) - this.wallTop;
        if (rise > -4 && rise <= 3) wall = { faceX: this.wallX, dir: this.wallDir, topY: this.wallTop };
      }
    }
    this.climbingWall = !!wall;
    if (wall) {
      this.wallX = wall.faceX;
      this.wallTop = wall.topY;
      this.wallDir = wall.dir;
    }
    // 贴墙攀爬的视觉进度；碰到墙就把身体转向墙壁（联机快照里的 facing 也会带上这个朝向）
    this.climbVis += ((this.climbingWall ? 1 : 0) - this.climbVis) * Math.min(1, 14 * dt);
    if (wall) this.facing = wall.dir;

    const crawling = this.crawling;
    if (dir !== 0) {
      const away = this.dragged && dir * this.dragX < -0.1;
      const acc = (crawling ? 900 : (this.onGround ? 1550 : 1050)) * (away ? 0.55 : 1);
      const max = away ? 8 : (this.dragged ? 150 : (crawling ? 62 : (this.onGround ? 142 : 154)));
      this.vx += dir * acc * dt;
      if (Math.abs(this.vx) > max) this.vx = Math.sign(this.vx) * max;
    } else {
      const fr = (this.dragged ? 260 : (this.onGround ? 1900 : 210)) * dt;
      this.vx = Math.abs(this.vx) <= fr ? 0 : this.vx - Math.sign(this.vx) * fr;
    }

    // 绳子拖拽：不接管输入，只叠加越来越强的拉力
    if (this.dragged) {
      const f = this.dragForce;
      this.vx += this.dragX * f * dt;
      if (this.vx * this.dragX > 150) this.vx = this.dragX * 150;
      this.vy += this.dragY * f * 0.42 * dt;
    }
    this.dragged = false;

    // 跳跃缓冲 + 土狼时间
    if (c.jumpPressed) this.buffer = 0.11;
    else this.buffer = Math.max(0, this.buffer - dt);
    this.coyote = this.onGround ? 0.09 : Math.max(0, this.coyote - dt);

    if (this.buffer > 0 && this.coyote > 0) {
      let ok = true;
      if (this.h < this.standH) {
        const need = this.standH - this.h;
        if (world.rectFree(this.x, this.y - need, this.w, this.standH)) {
          this.y -= need;
          this.h = this.standH;
          this.crawling = false;
        } else ok = false;
      }
      if (ok) {
        // 抱箱时起跳变矮（木箱是工具也是负担）：约 43px；空手正常约 64px
        this.vy = this.holdCrate ? Player.CARRY_JUMP_V : Player.JUMP_V;
        this.buffer = 0;
        this.coyote = 0;
        this.onGround = false;
        this.jumpPhase = 1;
        this.takeoffT = 0.14;    // 起跳瞬间纵向轻微拉伸
        this.jumped = true;
      } else {
        this.buffer = 0;
      }
    }
    if (this.bounceT > 0) this.bounceT = Math.max(0, this.bounceT - dt);
    if (!c.jumpHeld && this.vy < -150 && !(this.bounceT > 0)) this.vy *= 0.55;

    this.vy += 1350 * dt;
    if (this.vy > 560) this.vy = 560;
    if (this.climbingWall) {
      // 匀速往上爬：不加速度、不横向漂移，避免贴墙时来回抖
      this.vy = -118;
      this.vx = 0;
      // 贴墙对齐：墙在左侧 (dir<0, wallX=墙的右面) → 身体左缘贴 wallX；
      // 墙在右侧 (dir>0, wallX=墙的左面) → 身体右缘贴 wallX（浮空踏板从底下一路爬上去也不会钻到板底下）
      const tx = this.wallDir < 0 ? this.wallX : this.wallX - this.w;
      this.x += (tx - this.x) * Math.min(1, 30 * dt);
      this.crawling = true;
      this.crawlVis += (1 - this.crawlVis) * Math.min(1, 18 * dt);
    }

    const wasAir = !this.onGround;
    const vyHit = this.vy;
    const res = world.moveBody(this, dt);

    // 爬到顶：翻上平台站好（脚一过平台顶面就翻，绝不会卡在半空抽搐）
    if (this.climbingWall && this.y + this.h <= this.wallTop + 2) {
      const nx = this.wallDir < 0 ? this.wallX - this.w - 2 : this.wallX + 2;
      const ny = this.wallTop - this.standH;
      if (world.rectFree(nx, ny, this.w, this.standH)) {
        this.x = nx;
        this.y = ny;
        this.h = this.standH;
        this.crawling = false;
        this.climbingWall = false;
        this.climbVis = 0;
        this.onGround = true;
        this.vy = 0;
        this.vx = this.wallDir * 30;
        this.groundY = this.y + this.h;
        this.mantled = true;
        this.justLanded = true;
        this.landT = 0.14;
        this.impact = 0.32;
        this.climbT = 0;
        return;
      }
      this.vy = 0;
      this.y = this.wallTop - this.h;
    }

    if (res.ground && wasAir) {
      this.landT = 0.14;
      this.justLanded = true;
      this.impact = Math.max(0, Math.min(1, vyHit / 620));
    }
    this.onGround = res.ground;
    if (this.onGround) {
      this.jumpPhase = 0;
      this.groundY = this.y + this.h;   // 镜头用「站立高度」而不是跳跃中的高度
    }

    if (this.x < 0) { this.x = 0; this.vx = Math.max(0, this.vx); }
    if (this.x > world.width - this.w) { this.x = world.width - this.w; this.vx = Math.min(0, this.vx); }

    if (this.onGround && Math.abs(this.vx) > 12) this.walkPhase += dt * (4 + Math.abs(this.vx) * 0.045);
    else this.walkPhase *= 0.9;
  }

  // —— 坠落：只有真实碰到崖壁、且离平台顶不远，才能爬回去（没有冷却） ——
  updateFalling(dt, world, c) {
    this.fallT += dt;
    this.clingGrace = Math.max(0, this.clingGrace - dt);
    this.vx *= Math.max(0, 1 - 1.0 * dt);
    this.vy += 1350 * dt;
    if (this.vy > 210) this.vy = 210;

    // 掉落中仍能小幅调整水平方向（抓住绳子甩动的惯性去够墙）
    if (c.left) this.vx -= 320 * dt;
    if (c.right) this.vx += 320 * dt;
    if (this.vx > 120) this.vx = 120;
    if (this.vx < -120) this.vx = -120;

    const wall = world.touchingWall(this);
    const want = c.crawlHeld && this.fallT < 8;
    let stick = false;

    if (want) {
      if (wall) {
        const below = (this.y + this.h) - wall.topY;
        // 够得着才爬：离崖顶 64px 以内；脚下略微越过崖顶也仍然吸附（最后一小段）
        if (below > -6 && below <= 64) {
          stick = true;
          this.wallX = wall.faceX;
          this.wallTop = wall.topY;
          this.wallDir = wall.dir;
        }
      } else if (this.cling && this.clingGrace > 0) {
        // 宽限期：越过崖顶那一两帧检测不到墙，仍沿用上次墙面，避免来回抖
        stick = true;
      }
    }

    this.cling = stick;
    // 贴崖自救也按爬行 / 攀爬姿态显示（身体朝墙、手脚交替往上够），联机时对方同样能看到
    this.crawling = stick;
    this.crawlVis += ((stick ? 1 : 0) - this.crawlVis) * Math.min(1, 16 * dt);
    this.climbVis += ((stick ? 1 : 0) - this.climbVis) * Math.min(1, 14 * dt);
    if (stick) {
      this.clingGrace = 0.16;
      this.climbT += dt;
      this.vy = -100;
      this.vx = 0;
      this.facing = this.wallDir;
      // 吸附到墙面：直接对齐到墙的外侧（dir<0 墙在左 → 身体左缘贴 wallX；dir>0 墙在右 → 身体右缘贴 wallX）
      const tx = this.wallDir < 0 ? this.wallX : this.wallX - this.w;
      this.x += (tx - this.x) * Math.min(1, 26 * dt);
    }

    const vyHit = this.vy;
    const res = world.moveBody(this, dt);

    // 翻上平台：脚已经高过崖顶（climbT 记录这次贴墙攀爬，脱离贴墙判定也能翻）
    if (this.climbT > 0 && this.y + this.h <= this.wallTop + 2 &&
        Math.abs((this.x + this.w / 2) - this.wallX) < 16) {
      const nx = this.wallDir < 0 ? this.wallX - this.w - 2 : this.wallX + 2;
      const ny = this.wallTop - this.h;
      if (world.rectFree(nx, ny, this.w, this.h)) {
        this.x = nx;
        this.y = ny;
        this.falling = false;
        this.cling = false;
        this.fallT = 0;
        this.climbT = 0;
        this.clingGrace = 0;
        this.onGround = true;
        this.vy = 0;
        this.vx = this.wallDir * 34;
        this.landT = 0.14;
        this.mantled = true;
        this.rescued = true;
        this.crawling = false;
        this.climbVis = 0;
        this.groundY = this.y + this.h;
        this.justLanded = true;
        this.impact = 0.35;
        return;
      }
      this.vy = 0;
    }

    if (res.ground) {
      this.falling = false;
      this.cling = false;
      this.fallT = 0;
      this.climbT = 0;
      this.clingGrace = 0;
      this.rescued = true;
      this.crawling = false;
      this.climbVis = 0;
      this.landT = 0.14;
      this.groundY = this.y + this.h;
      this.justLanded = true;
      this.impact = Math.max(0, Math.min(1, vyHit / 620));
    }
    this.onGround = res.ground;
    this.jumpPhase = 0;
    this.walkPhase = 0;
    if (this.x < 0) { this.x = 0; this.vx = Math.max(0, this.vx); }
    if (this.x > world.width - this.w) { this.x = world.width - this.w; this.vx = Math.min(0, this.vx); }
  }

  get cx() { return this.x + this.w / 2; }
  get cy() { return this.y + this.h / 2; }
}
// 起跳速度：空手 -420（满跳升约 64px）；抱着木箱时 -340（满跳升约 43px，跳不上 46+ 的高台）
Player.JUMP_V = -420;
Player.CARRY_JUMP_V = -340;
