// 游戏主循环：主菜单 / 双人准备 / 关卡流程；动态摇杆；单人切换角色；联机预留
const cvs = document.getElementById('game');
const ctx = cvs.getContext('2d');
ctx.imageSmoothingEnabled = true;

// 世界可视区：至少看到 MIN_WW x MIN_WH 个世界单位，
// 屏幕更宽/更高时自动多显示一些世界，保证整屏铺满、不拉伸变形
const MIN_WW = 270;
const MIN_WH = 152;
const view = { w: MIN_WW, h: MIN_WH };
const BUILD = '20261230o';   // 版本戳：用来确认浏览器加载的不是旧缓存
const arrivedPair = [false, false];   // Render.goal 复用：避免每帧新建 [P1.arrived, P2.arrived]
let fallGrad = null, fallGradBw = -1; // 坠落暗角径向渐变缓存（按屏幕宽度 bw）

const P1 = new Player({ name: '小狐', slot: 0, pal: { type: 'fox', body: '#f0894b', dark: '#b9542b', light: '#ffe3c2' } });
const P2 = new Player({ name: '小蛙', slot: 1, pal: { type: 'frog', body: '#63c98f', dark: '#357f57', light: '#d8ffe9' } });
const PLAYERS_PAIR = [P1, P2];   // 复用同一数组：物理子步里不再反复新建 [P1, P2]

// 音效实现见 src/sfx.js（程序合成，无外部素材）

const el = {
  lvl: document.getElementById('lvl'),
  elaTag: document.getElementById('elaTag'),
  stars: document.getElementById('stars'),
  deaths: document.getElementById('deaths'),
  tip: document.getElementById('tip'),
  banner: document.getElementById('banner')
};

// 底部字幕导演（src/tips.js）：文案池、场景触发、优先级、冷却去重都在里面，这里只调用
const tipDir = RopeTips.create();

// 单人：一套键位控制当前角色；双人：WASD / 方向键各控一只
const KEYS_ACTIVE = {
  left: ['KeyA', 'ArrowLeft'], right: ['KeyD', 'ArrowRight'],
  jump: ['KeyW', 'ArrowUp', 'Space'], crawl: ['KeyS', 'ArrowDown']
};
const KEYS_IDLE = { left: ['__idleL'], right: ['__idleR'], jump: ['__idleJ'], crawl: ['__idleC'] };
const KEYS_P1 = { left: ['KeyA'], right: ['KeyD'], jump: ['KeyW'], crawl: ['KeyS'] };
const KEYS_P2 = { left: ['ArrowLeft'], right: ['ArrowRight'], jump: ['ArrowUp'], crawl: ['ArrowDown'] };

const SKINS = [
  { name: '小狐', pal: { type: 'fox', body: '#f0894b', dark: '#b9542b', light: '#ffe3c2' } },
  { name: '小蛙', pal: { type: 'frog', body: '#63c98f', dark: '#357f57', light: '#d8ffe9' } },
  { name: '小兔', pal: { type: 'bunny', body: '#e9e4f4', dark: '#b3aec6', light: '#ffffff', inner: '#ffb0c8' } },
  { name: '熊猫', pal: { type: 'panda', body: '#f4f6fa', dark: '#2b2e3a', light: '#ffffff', inner: '#2b2e3a' } },
  { name: '小鸡', pal: { type: 'chick', body: '#ffd75e', dark: '#d99a22', light: '#fff3bd', inner: '#ff9f4a' } },
  { name: '小狗', pal: { type: 'dog', body: '#c98a5e', dark: '#7d4a2c', light: '#ffeed6', inner: '#ff8f8f' } }
];

let mode = 'solo';        // solo | duo
let activeIndex = 0;      // 单人模式当前操控的角色（0/1）
// 主菜单选中的角色：选中即写入 localStorage，下次打开（刷新/重进）沿用上次选择；越界或无法存储时自动兜底
const SKIN_KEY = 'ropeDuo.skin';
let skinIndex = 0;
try {
  const savedSkin = parseInt(localStorage.getItem(SKIN_KEY), 10);
  if (savedSkin >= 0 && savedSkin < SKINS.length) skinIndex = savedSkin;
} catch (_) { /* 无痕模式忽略 */ }
function saveSkin() {
  try { localStorage.setItem(SKIN_KEY, String(skinIndex)); } catch (_) { /* 忽略 */ }
}
// 队友上报的形象：联机时远端角色的外观以它为准，保证两端看到同一只
const remoteProfile = { skin: null, name: '' };

let world = null;
let rope = null;
let levelIndex = 0;
let state = 'menu';       // menu | lobby | select | play | clear | win
let time = 0;
let deaths = 0;
// 复活无敌时长（秒）：期间免疫尖刺/陷阱/怪兽与死亡判定，只做半透明闪烁
const INVULN_T = 2.0;
// 最近的失败时间戳：短时间内连死就自动偏移出生点，避免「复活即死」死循环
let recentDeaths = [];
let flash = 0;
let shake = 0;
let tipCache = '';        // 底部字幕渲染缓存：只有文案或语气变化时才碰 DOM
let micOn = false;
let spkOn = true;
let voiceToastT = 0;
let chatHinted = false;
let midSeq = 0;
// 低频消息 id：弱网/重连时同一 mid 只显示一次、只播一次音效
function nextMid() {
  midSeq++;
  return String(Net.CID || 'c').slice(-6) + '-' + midSeq.toString(36) + '-' + Date.now().toString(36);
}
let lastSysSay = { text: '', at: 0 };
// 系统聊天行：同一条提示 4 秒内不重复刷屏（断线重连时多条事件可能连着来）
function sysSay(text) {
  const t = Date.now();
  if (text === lastSysSay.text && t - lastSysSay.at < 4000) return;
  lastSysSay = { text, at: t };
  pushChat('sys', '', text);
}
let peerAway = false;      // 队友是否真的掉线离开过（区分「重连回来」和「原地被新连接顶替」）
const chatLog = [];        // 联机聊天消息：{ from: 'me'|'them'|'sys', name, text, t }
let chatTimer = 0;

// —— 进度存档：单人 / 双人 × 普通绳 / 弹性绳 四条完全独立的进度线，各自从第 1 关开始逐关解锁 ——
// v3：弹性绳与普通绳彻底分开记（普通模式的进度不会继承到弹性绳，弹性绳的也不会串到普通模式）；
// 旧版 v2 只有单人 / 双人两条线（未区分绳子规则）：整体归入「普通绳」进度，弹性绳从它自己的第 1 关开始
const PROG_KEY = 'ropeDuo.progress.v3';
const PROG_KEY_V2 = 'ropeDuo.progress.v2';
const emptyTrack = () => ({ unlocked: 1, stars: {} });
const progBy = {
  solo: { normal: emptyTrack(), elastic: emptyTrack() },
  duo: { normal: emptyTrack(), elastic: emptyTrack() }
};
// 当前模式使用的进度：模式（单人 / 双人）× 绳子规则（普通 / 弹性）各一条线
function curProg() {
  return progBy[mode === 'duo' ? 'duo' : 'solo'][elasticMode ? 'elastic' : 'normal'];
}

function loadTrack(dst, src) {
  if (!src) return;
  if (typeof src.unlocked === 'number') {
    dst.unlocked = Math.max(1, Math.min(LEVELS.length, Math.floor(src.unlocked)));
  }
  if (src.stars && typeof src.stars === 'object') dst.stars = src.stars;
}

function loadProgress() {
  try {
    const raw = localStorage.getItem(PROG_KEY);
    if (raw) {
      const o = JSON.parse(raw);
      if (o) {
        for (const k of ['solo', 'duo']) {
          if (!o[k]) continue;
          loadTrack(progBy[k].normal, o[k].normal);
          loadTrack(progBy[k].elastic, o[k].elastic);
        }
        return;
      }
    }
  } catch (_) { /* 无痕模式 / 无 localStorage 时忽略 */ }
  // v3 还没有存档：尝试从旧版 v2 迁移——旧进度只归入普通绳，弹性绳不继承
  try {
    const raw = localStorage.getItem(PROG_KEY_V2);
    if (!raw) return;
    const old = JSON.parse(raw);
    if (!old) return;
    for (const k of ['solo', 'duo']) loadTrack(progBy[k].normal, old[k]);
  } catch (_) { /* 忽略 */ }
}
function saveProgress() {
  try { localStorage.setItem(PROG_KEY, JSON.stringify(progBy)); } catch (_) { /* 忽略 */ }
}
function starText(n) {
  const k = Math.max(0, Math.min(3, n | 0));
  return '★★★'.slice(0, k) + '☆☆☆'.slice(0, 3 - k);
}
function totalStars() {
  const track = curProg();
  let n = 0;
  for (let i = 0; i < LEVELS.length; i++) n += Math.max(0, Math.min(3, track.stars[i] | 0));
  return n;
}
// 过关：记录本关星数、解锁下一关（只解锁紧跟着的那一关，不能跳关）
function recordClear(i, got) {
  const track = curProg();
  track.stars[i] = Math.max(track.stars[i] | 0, Math.max(0, Math.min(3, got)));
  track.unlocked = Math.max(track.unlocked, Math.min(LEVELS.length, i + 2));
  saveProgress();
}
loadProgress();

// —— 弹性绳规则：开启后绳子变短变弹，一个人跳跃 / 坠落时同伴会被猛地拽过来 ——
// 单人 / 双人通用；联机时以房主为准，用自定义低频消息 'rule' 同步（服务端原样转发）
const ELASTIC_KEY = 'ropeDuo.elastic';
let elasticMode = false;
try { elasticMode = localStorage.getItem(ELASTIC_KEY) === '1'; } catch (_) { /* 无痕模式忽略 */ }
function saveElastic() {
  try { localStorage.setItem(ELASTIC_KEY, elasticMode ? '1' : '0'); } catch (_) { /* 忽略 */ }
}
// 普通绳：自然长 78、上限 124；弹性绳：自然长 60、上限同为 124，并开启 Rope 的橡皮筋规则
function makeRope() {
  return elasticMode
    ? new Rope({ rest: 60, maxLen: 124, count: 16, elastic: true })
    : new Rope({ rest: 78, maxLen: 124, count: 16 });
}
let cam = { x: 0, y: 0 };
let cakes = [];
let crates = [];
let monsters = [];
let respawnPts = [];
let levelT = 0;

const controlsEl = document.getElementById('controls');

// —— 小地图：左上角正方形，跟随角色滚动，显示周边地形与关键装置 ——
const mmCvs = document.getElementById('mm');
const mmCtx = mmCvs ? mmCvs.getContext('2d') : null;
let mmSize = 72;
let mmDpr = 1;
let mmPan = null;      // 拖动查看时的镜头中心（世界坐标）；null = 跟随角色
let mmFree = false;    // 小地图是否处于「整关俯瞰」查看态
let mmReturnT = 0;     // 松手后镜头平滑回正的过渡计时
let mmDrag = null;

function sizeMinimap() {
  if (!mmCvs) return;
  const { h } = viewportSize();
  // 小地图别做太大：它所在的那块区域是不能生成摇杆的，越小越不碍事
  mmSize = Math.round(Math.max(50, Math.min(84, h * 0.17)));
  mmDpr = Math.min(2, window.devicePixelRatio || 1);
  mmCvs.style.width = mmSize + 'px';
  mmCvs.style.height = mmSize + 'px';
  mmCvs.width = Math.round(mmSize * mmDpr);
  mmCvs.height = Math.round(mmSize * mmDpr);
  // 计分牌 / 聊天区的定位都按小地图实际尺寸算（--mm-size，px）
  try { document.documentElement.style.setProperty('--mm-size', mmSize + 'px'); } catch (_) { /* 忽略 */ }
  scoreLayoutDirty = true;      // 小地图尺寸变了：下一次 renderScore 才重新测量计分牌位置/高度（不每帧读布局）
}

function drawMinimap() {
  if (!mmCtx || !world) return;
  const S = mmSize;
  mmCtx.setTransform(mmDpr, 0, 0, mmDpr, 0, 0);
  mmCtx.clearRect(0, 0, S, S);

  // 两种取景：
  //  · 跟随态（默认）：窗口以两人中点为中心，看得清周边地形
  //  · 查看态（按住小地图拖动）：整关缩进方框，白色方框就是主镜头视野
  let ox = 0;
  let oy = 0;
  let sw = 1;
  let sh = 1;
  if (mmFree) {
    sw = S / world.width;
    sh = S / world.height;
  } else {
    const span = Math.max(170, Math.min(250, view.w * 0.85));
    const half = span / 2;
    ox = Math.min(Math.max(centerX(), half), Math.max(half, world.width - half)) - half;
    // 纵向允许略微往下延伸：让地面落在画面中间偏下，而不是被挤到最底边
    oy = Math.min(Math.max((P1.cy + P2.cy) / 2, half), Math.max(half, world.height - half * 0.25)) - half;
    sw = S / span;
    sh = sw;
  }
  const X = (x) => (x - ox) * sw;
  const Y = (y) => (y - oy) * sh;

  // 关卡边界，给空荡处一点参照
  mmCtx.strokeStyle = 'rgba(140,170,220,.16)';
  mmCtx.lineWidth = 1;
  mmCtx.strokeRect(X(0), Y(0), world.width * sw, world.height * sh);

  // 夯实崖壁：把地面画成实心块，小地图才有「地形」的感觉
  mmCtx.fillStyle = 'rgba(112,142,190,.3)';
  for (const s of world.blocks) {
    if (s.kind !== 'cliff' || s.w * sw < 1) continue;
    mmCtx.fillRect(X(s.x), Y(s.y), Math.max(1, s.w * sw), Math.max(1, s.h * sh));
  }

  // 地形轮廓
  mmCtx.fillStyle = 'rgba(196,220,248,.72)';
  for (const s of world.solids) {
    if (s.w * sw < 1) continue;
    mmCtx.fillRect(X(s.x), Y(s.y), Math.max(1, s.w * sw), Math.max(1.2, s.h * sh));
  }
  // 机关闸门（关闭=橙红，打开=半透明青）与机关板（青/绿）
  for (const g of (world.gates || [])) {
    mmCtx.fillStyle = g.open ? 'rgba(143,227,182,.28)' : 'rgba(255,150,90,.95)';
    mmCtx.fillRect(X(g.x), Y(g.y), Math.max(1.4, g.w * sw), Math.max(1.4, g.h * sh));
  }
  for (const p of (world.plates || [])) {
    mmCtx.fillStyle = p.pressed ? '#8fe3b6' : 'rgba(120,220,255,.9)';
    mmCtx.fillRect(X(p.x), Y(p.y) - 1, Math.max(2, p.w * sw), 2);
  }
  // 触发平台（激活=实体亮色，待机=虚线弱色）
  for (const l of (world.lifts || [])) {
    mmCtx.fillStyle = l.active ? 'rgba(143,227,182,.9)' : 'rgba(120,220,255,.32)';
    mmCtx.fillRect(X(l.x), Y(l.y), Math.max(1.4, l.w * sw), Math.max(1.2, l.h * sh));
  }
  // 尖刺
  mmCtx.fillStyle = 'rgba(255,110,110,.95)';
  for (const s of world.spikes) {
    mmCtx.fillRect(X(s.x), Y(s.y) - 0.5, Math.max(1.4, s.w * sw), Math.max(2, s.h * sh));
  }
  // 终点
  const gl = world.goal;
  mmCtx.fillStyle = 'rgba(255,212,121,.95)';
  mmCtx.fillRect(X(gl.x), Y(gl.y), Math.max(2.5, gl.w * sw), Math.max(2.5, gl.h * sh));
  // 复活点
  for (const cp of world.cps) {
    mmCtx.fillStyle = cp.on ? '#ffd479' : 'rgba(196,206,226,.62)';
    mmCtx.fillRect(X(cp.x) - 1, Y(cp.y) - 4.5, 2, 4.5);
  }
  // 蛋糕（吃掉的变暗）
  for (const c of cakes) {
    mmCtx.fillStyle = c.got ? 'rgba(255,212,121,.25)' : '#ffe28c';
    mmCtx.beginPath();
    mmCtx.arc(X(c.x), Y(c.y) - 2.5, 1.9, 0, Math.PI * 2);
    mmCtx.fill();
  }
  // 木箱
  mmCtx.fillStyle = 'rgba(214,150,86,.96)';
  for (const c of crates) {
    mmCtx.fillRect(X(c.x) - 1.2, Y(c.y) - 1.2, 2.4, 2.4);
  }
  // 怪兽
  mmCtx.fillStyle = 'rgba(198,150,255,.96)';
  for (const m of monsters) {
    mmCtx.beginPath();
    mmCtx.arc(X(m.x + m.w / 2), Y(m.y), 2.1, 0, Math.PI * 2);
    mmCtx.fill();
  }

  // 主视野框：查看态下白色方框就是主画面正在显示的范围
  if (mmFree) {
    mmCtx.strokeStyle = 'rgba(255,255,255,.7)';
    mmCtx.lineWidth = 1.2;
    mmCtx.strokeRect(X(cam.x), Y(cam.y), view.w * sw, view.h * sh);
  }

  // 两个角色
  for (let i = 0; i < 2; i++) {
    const p = i ? P2 : P1;
    mmCtx.beginPath();
    mmCtx.arc(X(p.cx), Y(p.cy), 2.6, 0, Math.PI * 2);
    mmCtx.fillStyle = i ? '#8fe3b6' : '#ffb066';
    mmCtx.fill();
    mmCtx.strokeStyle = 'rgba(10,12,20,.8)';
    mmCtx.lineWidth = 0.9;
    mmCtx.stroke();
  }

  // 查看态：琥珀色描边，表示「现在镜头不在角色身上」
  if (mmFree) {
    mmCtx.strokeStyle = 'rgba(255,196,110,.9)';
    mmCtx.lineWidth = 2;
    mmCtx.strokeRect(1, 1, S - 2, S - 2);
  }
}

// 小地图：只有手指按在小地图方框内部才响应，拖动直接带动主镜头（松手平滑回正）。
// 方框外任何位置都不拦截触摸，左半屏动态摇杆 / 跳跃 / 爬行照常可用。
function initMinimapDrag() {
  // 监听挂在方框（canvas）本身：外层容器是 pointer-events:none，不会拦截任何触摸
  const box = document.getElementById('mm') || document.getElementById('minimap');
  if (!box) return;
  const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), Math.max(lo, hi));
  const inside = (e) => {
    const r = box.getBoundingClientRect();
    return r.width > 0 && e.clientX >= r.left && e.clientX <= r.right &&
           e.clientY >= r.top && e.clientY <= r.bottom;
  };

  box.addEventListener('pointerdown', (e) => {
    if (state !== 'play' || !world || !inside(e)) return;
    e.preventDefault();
    e.stopPropagation();
    mmReturnT = 0;
    mmDrag = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: 0 };
    if (box.setPointerCapture) { try { box.setPointerCapture(e.pointerId); } catch (_) { /* 忽略 */ } }
  });

  box.addEventListener('pointermove', (e) => {
    if (!mmDrag || e.pointerId !== mmDrag.id) return;
    e.preventDefault();
    e.stopPropagation();
    const dx = e.clientX - mmDrag.x;
    const dy = e.clientY - mmDrag.y;
    if (!dx && !dy) return;
    mmDrag.x = e.clientX;
    mmDrag.y = e.clientY;
    mmDrag.moved += Math.abs(dx) + Math.abs(dy);
    if (mmDrag.moved < 8) return;        // 手指轻微抖动不算拖动，避免误把镜头拉走
    // 查看态按「整关缩略」换算：手指移动 1px 对应整关宽/高 ÷ 小地图边长
    mmFree = true;
    if (!mmPan) mmPan = { x: cam.x + view.w / 2, y: cam.y + view.h / 2 };
    const kx = world.width / Math.max(1, mmSize);
    const ky = world.height / Math.max(1, mmSize);
    mmPan.x = clamp(mmPan.x + dx * kx, view.w / 2, Math.max(view.w / 2, world.width - view.w / 2));
    mmPan.y = clamp(mmPan.y + dy * ky, view.h / 2, Math.max(view.h / 2, world.height - view.h / 2 + 120));
  });

  const end = (e) => {
    if (!mmDrag || e.pointerId !== mmDrag.id) return;
    mmDrag = null;
    if (box.releasePointerCapture) { try { box.releasePointerCapture(e.pointerId); } catch (_) { /* 忽略 */ } }
    if (mmPan) {
      // 松手：镜头交给平滑回正，过渡期间小地图继续显示整关俯瞰
      mmPan = null;
      mmReturnT = 0.75;
    } else if (mmReturnT === 0) {
      mmFree = false;                   // 只是轻点：什么都不做
    }
  };
  box.addEventListener('pointerup', end);
  box.addEventListener('pointercancel', end);
}

// 关卡标题只显示关卡名：去掉「第 X 关 ·」前缀（def.name 原样保留给提示/结算用）
function shortLevelName(name) {
  return String(name || '').replace(/^\s*第\s*[0-9０-９一二三四五六七八九十百]+\s*关\s*[·・\-—:：]?\s*/, '').trim() || String(name || '');
}

let hudGotPrev = -1;   // 上一次画 HUD 时已吃到的蛋糕数（用于新吃到的那颗星弹跳一下）
function updateHud() {
  el.deaths.textContent = String(deaths);
  let got = 0;
  for (let i = 0; i < cakes.length; i++) if (cakes[i].got) got++;
  const total = CAKES_PER_LEVEL;
  let s = '';
  for (let i = 0; i < total; i++) {
    if (i < got) s += '<i class="on' + (hudGotPrev >= 0 && i >= hudGotPrev ? ' pop' : '') + '">★</i>';
    else s += '<i>☆</i>';
  }
  el.stars.innerHTML = s;
  hudGotPrev = got;
}

function bannerShow(html, cls) {
  el.banner.className = cls || '';
  el.banner.innerHTML = html;
  // 启动页沙盒需要自己接管拖动，禁用浏览器默认的滚动/缩放手势
  el.banner.style.touchAction = cls === 'splashbg' ? 'none' : '';
  el.banner.classList.remove('hide');
}
function bannerHide() { el.banner.classList.add('hide'); }

// 主菜单角色卡片配色（--c 用于头像底、选中描边/光晕、勾选角标）
const SKIN_ACCENT = {
  fox: '#d96a30', frog: '#3a9c6e', bunny: '#9b8bd0', panda: '#7d8fbd', chick: '#e0a52e', dog: '#a8673a'
};

// 角色卡片小头像（内联 SVG，和游戏内角色同一套配色）
function skinAvatar(type) {
  if (type === 'frog') {
    return `<svg viewBox="0 0 32 32" aria-hidden="true">
      <ellipse cx="16" cy="19.4" rx="11" ry="8.6" fill="#63c98f"/>
      <ellipse cx="16" cy="22.8" rx="6.4" ry="3.9" fill="#d8ffe9"/>
      <circle cx="9.4" cy="10.6" r="4.9" fill="#4dbd80"/><circle cx="22.6" cy="10.6" r="4.9" fill="#4dbd80"/>
      <circle cx="9.4" cy="10.6" r="2.5" fill="#fff"/><circle cx="22.6" cy="10.6" r="2.5" fill="#fff"/>
      <circle cx="9.8" cy="10.9" r="1.1" fill="#1f3a2c"/><circle cx="22.2" cy="10.9" r="1.1" fill="#1f3a2c"/>
      <path d="M11.4 19.6c1.4 2.3 7.8 2.3 9.2 0" fill="none" stroke="#2b6b4c" stroke-width="1.5" stroke-linecap="round"/>
    </svg>`;
  }
  if (type === 'bunny') {
    return `<svg viewBox="0 0 32 32" aria-hidden="true">
      <ellipse cx="11.2" cy="7.6" rx="3" ry="6.6" transform="rotate(-9 11.2 7.6)" fill="#e9e4f4"/>
      <ellipse cx="20.8" cy="7.6" rx="3" ry="6.6" transform="rotate(9 20.8 7.6)" fill="#e9e4f4"/>
      <ellipse cx="11.4" cy="8.4" rx="1.25" ry="4.2" transform="rotate(-9 11.4 8.4)" fill="#ffb0c8"/>
      <ellipse cx="20.6" cy="8.4" rx="1.25" ry="4.2" transform="rotate(9 20.6 8.4)" fill="#ffb0c8"/>
      <ellipse cx="16" cy="19.8" rx="9.8" ry="8.8" fill="#efeaf8"/>
      <circle cx="12.3" cy="18.4" r="1.3" fill="#3a3550"/><circle cx="19.7" cy="18.4" r="1.3" fill="#3a3550"/>
      <circle cx="12.75" cy="17.95" r=".42" fill="#fff"/><circle cx="20.15" cy="17.95" r=".42" fill="#fff"/>
      <ellipse cx="16" cy="21.4" rx="1.25" ry=".95" fill="#ff8fb0"/>
      <path d="M14 23.6c.7.9 1.3 1 2 1s1.3-.1 2-1" fill="none" stroke="#8f88a8" stroke-width="1.25" stroke-linecap="round"/>
      <circle cx="9.6" cy="21.6" r="1.5" fill="#ffc3d6" opacity=".7"/><circle cx="22.4" cy="21.6" r="1.5" fill="#ffc3d6" opacity=".7"/>
    </svg>`;
  }
  if (type === 'panda') {
    return `<svg viewBox="0 0 32 32" aria-hidden="true">
      <circle cx="8.2" cy="9.6" r="4.3" fill="#2b2e3a"/><circle cx="23.8" cy="9.6" r="4.3" fill="#2b2e3a"/>
      <ellipse cx="16" cy="18.8" rx="10.8" ry="9.6" fill="#f7f9fc"/>
      <ellipse cx="11.5" cy="18" rx="3.3" ry="3.8" transform="rotate(-18 11.5 18)" fill="#2b2e3a"/>
      <ellipse cx="20.5" cy="18" rx="3.3" ry="3.8" transform="rotate(18 20.5 18)" fill="#2b2e3a"/>
      <circle cx="11.9" cy="17.7" r="1.05" fill="#fff"/><circle cx="20.1" cy="17.7" r="1.05" fill="#fff"/>
      <circle cx="11.9" cy="17.8" r=".5" fill="#15161d"/><circle cx="20.1" cy="17.8" r=".5" fill="#15161d"/>
      <ellipse cx="16" cy="21.6" rx="1.5" ry="1.1" fill="#2b2e3a"/>
      <path d="M14 23.8c.7.8 1.3.9 2 .9s1.3-.1 2-.9" fill="none" stroke="#2b2e3a" stroke-width="1.25" stroke-linecap="round"/>
      <circle cx="9.3" cy="21.8" r="1.4" fill="#ffc3d6" opacity=".65"/><circle cx="22.7" cy="21.8" r="1.4" fill="#ffc3d6" opacity=".65"/>
    </svg>`;
  }
  if (type === 'dog') {
    // 小狗：深棕垂耳 + 奶茶棕圆脑袋 + 单侧眼圈 + 奶油口鼻 + 小舌头
    return `<svg viewBox="0 0 32 32" aria-hidden="true">
      <ellipse cx="4.9" cy="12.8" rx="3.5" ry="7.4" transform="rotate(15 4.9 12.8)" fill="#8a5532"/>
      <ellipse cx="27.1" cy="12.8" rx="3.5" ry="7.4" transform="rotate(-15 27.1 12.8)" fill="#8a5532"/>
      <ellipse cx="16" cy="17.4" rx="10.6" ry="9.8" fill="#c98a5e"/>
      <ellipse cx="11.7" cy="16.3" rx="4.1" ry="4.5" transform="rotate(-12 11.7 16.3)" fill="#a26b45"/>
      <ellipse cx="16" cy="22.6" rx="6.6" ry="4.6" fill="#ffeed6"/>
      <ellipse cx="11.9" cy="16.5" rx="2.0" ry="2.2" fill="#fff"/><ellipse cx="20.1" cy="16.5" rx="2.0" ry="2.2" fill="#fff"/>
      <circle cx="12.15" cy="16.75" r="1.25" fill="#2f1c10"/><circle cx="20.35" cy="16.75" r="1.25" fill="#2f1c10"/>
      <circle cx="12.6" cy="16.25" r=".45" fill="#fff"/><circle cx="20.8" cy="16.25" r=".45" fill="#fff"/>
      <ellipse cx="16.1" cy="20.4" rx="1.9" ry="1.4" fill="#3a2418"/>
      <ellipse cx="15.6" cy="19.95" rx=".55" ry=".32" transform="rotate(-18 15.6 19.95)" fill="#fff" opacity=".5"/>
      <path d="M13.2 22.4c1.0 2.0 4.6 2.0 5.6 0" fill="none" stroke="#8a5532" stroke-width="1.3" stroke-linecap="round"/>
      <ellipse cx="16" cy="24.5" rx="1.2" ry=".95" fill="#ff8f8f"/>
      <circle cx="7.9" cy="21.2" r="1.4" fill="#ffb3a8" opacity=".6"/><circle cx="24.1" cy="21.2" r="1.4" fill="#ffb3a8" opacity=".6"/>
    </svg>`;
  }
  if (type === 'chick') {
    return `<svg viewBox="0 0 32 32" aria-hidden="true">
      <path d="M15.4 5.4c-.7-1.9.2-3 1.5-3.4-.1 1.2.7 1.7 1.2 2.9" fill="none" stroke="#d99a22" stroke-width="1.7" stroke-linecap="round"/>
      <ellipse cx="16" cy="18.6" rx="10.4" ry="9.6" fill="#ffd75e"/>
      <ellipse cx="16" cy="22.2" rx="6.2" ry="4.6" fill="#fff3bd"/>
      <circle cx="12.2" cy="16.8" r="1.35" fill="#3a2a10"/><circle cx="19.8" cy="16.8" r="1.35" fill="#3a2a10"/>
      <circle cx="12.65" cy="16.35" r=".42" fill="#fff"/><circle cx="20.25" cy="16.35" r=".42" fill="#fff"/>
      <path d="M13.6 19.8 16 21.5l2.4-1.7z" fill="#ff9f4a"/>
      <circle cx="9.4" cy="20.4" r="1.4" fill="#ffb26b" opacity=".55"/><circle cx="22.6" cy="20.4" r="1.4" fill="#ffb26b" opacity=".55"/>
    </svg>`;
  }
  // fox（默认）
  return `<svg viewBox="0 0 32 32" aria-hidden="true">
    <path d="M6.2 13 5 4.8l6.2 4.3z" fill="#d96a34"/>
    <path d="M25.8 13 27 4.8l-6.2 4.3z" fill="#d96a34"/>
    <path d="M7.6 10.8 7.1 7l3.3 2.3z" fill="#ffe3c2"/>
    <path d="M24.4 10.8 24.9 7l-3.3 2.3z" fill="#ffe3c2"/>
    <ellipse cx="16" cy="18.4" rx="10.6" ry="9.4" fill="#f0894b"/>
    <ellipse cx="16" cy="22.4" rx="6.6" ry="5" fill="#ffe3c2"/>
    <circle cx="11.8" cy="16.8" r="1.3" fill="#33200f"/><circle cx="20.2" cy="16.8" r="1.3" fill="#33200f"/>
    <circle cx="12.25" cy="16.35" r=".42" fill="#fff"/><circle cx="20.65" cy="16.35" r=".42" fill="#fff"/>
    <ellipse cx="16" cy="20.6" rx="1.7" ry="1.25" fill="#3a2418"/>
    <path d="M12.4 23.4c1.1 1.5 2.2 1.7 3.6 1.7s2.5-.2 3.6-1.7" fill="none" stroke="#b9542b" stroke-width="1.3" stroke-linecap="round"/>
  </svg>`;
}

function skinsHtml() {
  return `<div class="skins">` + SKINS.map((s, i) => {
    const t = s.pal.type;
    const accent = SKIN_ACCENT[t] || '#5c76a8';
    return `<button class="skin" data-act="skin" data-skin="${i}" style="--c:${accent}" title="${s.name}">` +
      `<span class="ava">${skinAvatar(t)}</span><span class="sn">${s.name}</span><span class="tick">✓</span></button>`;
  }).join('') + `</div>`;
}

function paintSkins() {
  el.banner.querySelectorAll('.skin').forEach((c) => {
    c.classList.toggle('on', Number(c.dataset.skin) === skinIndex);
  });
}

// —— 音效开关：M 键 / 局内喇叭按钮都能切换（只影响本次会话，不再被旧的静音记录永久锁死） ——
function paintMute() {
  paintBgm();
  const b = document.querySelector ? document.querySelector('[data-sys="mute"]') : null;
  if (!b) return;
  const muted = Sfx.muted;
  b.classList.toggle('off', muted);
  b.classList.toggle('on', !muted);
  b.title = muted ? '音效：关（点击开启）' : '音效：开（点击静音）';
  b.setAttribute('aria-pressed', muted ? 'false' : 'true');
}

// 局内音乐开关：音符图标亮起 = 正在播放（只管局内音乐，与主菜单音乐、「音效」静音开关互不影响）
function paintBgm() {
  const b = document.querySelector ? document.querySelector('[data-sys="bgm"]') : null;
  if (!b) return;
  const on = Sfx.bgmOn;
  b.classList.toggle('on', on);
  b.classList.toggle('off', !on);
  b.title = on ? '局内音乐：开（点击关闭）' : '局内音乐：关（点击开启）';
}

function toggleBgm() {
  // 局内音乐可自由开启 / 关闭；回主菜单时局内音乐停止并切回主菜单音乐（见 showMenu）
  Sfx.setBgm(!Sfx.bgmOn);
  paintBgm();
  Sfx.uiTick();
}

function toggleMute() {
  Sfx.toggle();
  paintMute();
}

// ================= 启动页互动沙盒：可拖拽的小动物 + 连着的绳子 + 传送门入口 =================
// 纯本地物理（不碰联机 / 存档 / 玩法）：小狐·熊猫·小兔·小鸡被三根绳子串成一串站在草地上，
// 手指 / 鼠标可以单独拖任意一只 → 绳子牵引其余几只跟着滑动、摆荡、互相弹性碰撞；
// 四周上下左右都有边界碰撞，宠物不会飞出屏幕；只有点击右侧传送门才进入主菜单。
const SPL_FLOOR = 238;          // 草地站立线（脚底 y）
const SPL_TOP = 62;             // 顶部边界（小动物中心 y 下限；标题和副提示在它上面）
const SPL_MARG = 8;             // 左右边界留白
const SPL_R = 11.5;             // 小动物碰撞半径
const SPL_ROPE = 64;            // 相邻两只之间绳子的最大长度
const SPL_GRAV = 880;           // 重力
const SPL_TYPES = ['fox', 'panda', 'bunny', 'chick'];
const SPL_PORTAL_W = 46, SPL_PORTAL_H = 52;   // 与游戏内通关传送门同比例（44×46 略放大一点在启动页更醒目）

// 角色内心独白（吐槽）：按角色 + 触发场景分类，随机挑一句冒在头顶
const SPLASH_SAY = {
  fox: {
    drag: ['放我下来！尾巴要断了！', '喂喂，我是狐狸不是风筝！'],
    taut: ['别拽啦，脚底打滑了！', '绳子绷紧啦，慢点慢点！'],
    hit: ['哎哟！撞到脑袋了！', '谁扔的狐狸！疼疼疼'],
    fall: ['咿呀——要掉啦！', '尾巴先着地，稳住！'],
    idle: ['谁先到传送门谁赢！', '今天尾巴特别蓬松～', '好想被拖去门那边…'],
    portal: ['就差一步，拖我进门！', '传送门在发光，冲呀！']
  },
  panda: {
    drag: ['团子被拎起来了…', '竹子吃太多，好重啊'],
    taut: ['哎哎，绳子勒到肚子了', '慢点拖，团子要散架'],
    hit: ['咚…团子撞到了', '圆滚滚，弹一下！'],
    fall: ['哎——团子要滚下去啦', '小心，别摔成两半…'],
    idle: ['先睡一会儿…就一会儿', '有谁带了竹叶吗？', '传送门里有没有竹子？'],
    portal: ['传送门…看起来软软的']
  },
  bunny: {
    drag: ['耳朵耳朵！我的耳朵！', '蹦蹦！被拖上天啦～'],
    taut: ['绳子拉住我啦，别跑～', '耳朵都绷直了！'],
    hit: ['呀！撞到啦！', '轻点轻点，兔兔怕疼'],
    fall: ['啊啊呀——蹦过头啦！', '长耳朵先落地！'],
    idle: ['有没有胡萝卜味的传送门？', '兔兔跳得最高～', '耳朵在听风～'],
    portal: ['门里会有胡萝卜吗？']
  },
  chick: {
    drag: ['叽！毛毛要飞了！', '小鸡也是会飞的叽！'],
    taut: ['叽叽！绳子拽我腿！', '等等，我的小短腿！'],
    hit: ['叽！撞出小鸡星星了', '叽呀！谁撞我！'],
    fall: ['叽啊啊——救命！', '翅膀扇不动啦叽！'],
    idle: ['叽叽，毛理好了吗？', '咕咕…有点饿了', '叽！门在那边！'],
    portal: ['叽！我想钻进去看看！']
  }
};

const splash = {
  ready: false, W: 480,
  pets: [], links: [{ a: 0, b: 1 }, { a: 1, b: 2 }, { a: 2, b: 3 }],
  drag: null, hover: -1, sayCd: 0, idleT: 5, portalCd: 1.4,
  portal: { x: 0, y: 0, w: SPL_PORTAL_W, h: SPL_PORTAL_H, hover: 0 },
  ptr: { x: -999, y: -999, on: false },
  _cur: ''
};

// 启动页屏幕坐标系：高度恒为 270，宽度随屏幕比例变化（和 Render.splash / 主菜单背景一致）
function splashW() {
  return (cvs.width * 270) / Math.max(1, cvs.height);
}

function splashMakePet(type, idx) {
  const sk = SKINS.find((s) => s.pal.type === type) || SKINS[0];
  return {
    type, pal: sk.pal, r: SPL_R,
    x: 0, y: SPL_FLOOR - SPL_R, vx: 0, vy: 0,
    facing: 1, walkPhase: idx * 0.7, onGround: true,
    takeoffT: 0, landT: 0, exprFear: 0, exprStrain: 0,
    _fear: 0, _strain: 0, _hit: 0, _fall: 0, _tautNow: false, _tautPrev: false, _wasGround: true,
    bubble: null, sayCd: 0, lastSay: '',
    act: null
  };
}

function splashPlacePortal() {
  const W = splash.W, P = splash.portal;
  P.w = SPL_PORTAL_W; P.h = SPL_PORTAL_H;
  P.x = Math.round(Math.max(64, Math.min(W - P.w - 30, W * 0.845 - P.w / 2)));
  P.y = SPL_FLOOR - P.h - 2;
}

function splashReset() {
  splash.W = splashW();
  splash.pets = SPL_TYPES.map((tp, i) => splashMakePet(tp, i));
  const W = splash.W, n = splash.pets.length;
  // 四只排成一串站在草地上（屏幕太窄时自动收拢间距）
  const gap = Math.max(26, Math.min(58, (W - 300) / (n - 1) + 26));
  const cx = Math.max(60, Math.min(W * 0.40, W - 110 - gap * (n - 1) / 2));
  for (let i = 0; i < n; i++) {
    const p = splash.pets[i];
    p.x = Math.max(SPL_MARG + p.r, Math.min(W - SPL_MARG - p.r, cx + (i - (n - 1) / 2) * gap));
    p.y = SPL_FLOOR - p.r;
  }
  splash.drag = null; splash.hover = -1; splash.sayCd = 0; splash.idleT = 5; splash.portalCd = 1.4;
  splash.portal.hover = 0;
  splash.ptr.on = false;
  splash._cur = '';
  splashPlacePortal();
  // 开场先让小狐打个招呼，告诉玩家「可以拖」
  const f = splash.pets[0];
  if (f) f.bubble = { text: '拖拖看，绳子会拉着大家跑哦～', t: 3.6, dur: 3.6 };
  splash.ready = true;
}

// 屏幕宽度变化（旋转 / 改窗口大小）：按比例平移小动物与传送门，不打断正在进行的拖拽
function splashFit() {
  if (!splash.ready) { splashReset(); return; }
  const W = splashW();
  if (Math.abs(W - splash.W) < 0.6) return;
  const k = W / splash.W;
  for (const p of splash.pets) {
    p.x = Math.max(SPL_MARG + p.r, Math.min(W - SPL_MARG - p.r, p.x * k));
  }
  if (splash.drag) splash.drag.tx *= k;
  splash.W = W;
  splashPlacePortal();
}

// 触发一句吐槽（force = 拖拽瞬间立刻说，可顶掉当前气泡；其余受全局 / 个人冷却限制不刷屏）
function splashSay(i, cat, force) {
  const p = splash.pets[i];
  if (!p) return false;
  const bank = SPLASH_SAY[p.type] && SPLASH_SAY[p.type][cat];
  if (!bank || !bank.length) return false;
  if (!force && (splash.sayCd > 0 || p.sayCd > 0 || p.bubble)) return false;
  let k = (Math.random() * bank.length) | 0;
  if (bank.length > 1 && bank[k] === p.lastSay) k = (k + 1) % bank.length;
  p.lastSay = bank[k];
  const dur = force ? 2.2 : 2.6;
  p.bubble = { text: bank[k], t: dur, dur };
  p.sayCd = force ? 1.6 : 2.4;
  splash.sayCd = force ? 0.35 : 0.7;
  return true;
}

// —— 屏幕坐标换算与命中检测 ——
function splashToScreen(e) {
  const r = el.banner.getBoundingClientRect();
  const rw = r.width || 1, rh = r.height || 1;
  return { x: ((e.clientX - r.left) / rw) * splash.W, y: ((e.clientY - r.top) / rh) * 270 };
}

function splashPetAt(x, y) {
  const pets = splash.pets;
  let best = -1, bd = 1e9;
  for (let i = 0; i < pets.length; i++) {
    const p = pets[i];
    const dx = (x - p.x) / (p.r + 7.5);
    const dy = (y - (p.y - 4.5)) / (p.r + 9.5);     // 椭圆判定：包住整个角色立绘，手指更好点
    const d = dx * dx + dy * dy;
    if (d <= 1 && d < bd) { bd = d; best = i; }
  }
  return best;
}

function splashHitPortal(x, y) {
  const P = splash.portal;
  return x >= P.x - 6 && x <= P.x + P.w + 6 && y >= P.y - 24 && y <= P.y + P.h + 4;
}

function splashPointerDown(e) {
  if (state !== 'splash') return;
  if (!splash.ready) splashReset();
  e.preventDefault();
  e.stopPropagation();
  Sfx.unlock();
  const pt = splashToScreen(e);
  splash.ptr.x = pt.x; splash.ptr.y = pt.y; splash.ptr.on = e.pointerType !== 'touch';
  // 先判定小动物（后画的在上层，用最近距离近似），再判定传送门（唯一进主菜单的入口）
  const pi = splashPetAt(pt.x, pt.y);
  if (pi >= 0) {
    const p = splash.pets[pi];
    splash.drag = { i: pi, id: e.pointerId, ox: p.x - pt.x, oy: p.y - pt.y, tx: p.x, ty: p.y };
    splash.hover = pi;
    try { el.banner.setPointerCapture(e.pointerId); } catch (_) { /* 个别浏览器不支持捕获，忽略 */ }
    p.onGround = false;
    splashSay(pi, 'drag', true);
    return;
  }
  if (splashHitPortal(pt.x, pt.y)) {
    splash.drag = null;
    Sfx.uiTick();
    showMenu();
  }
}

function splashPointerMove(e) {
  if (state !== 'splash') return;
  const pt = splashToScreen(e);
  const d = splash.drag;
  if (e.pointerType !== 'touch') { splash.ptr.x = pt.x; splash.ptr.y = pt.y; splash.ptr.on = true; }
  if (d && d.id === e.pointerId) {
    // 拖动中：目标点 = 指针位置 + 抓取时的偏移（角色不会瞬移到指尖中心）
    d.tx = pt.x + d.ox; d.ty = pt.y + d.oy;
    splash.ptr.x = pt.x; splash.ptr.y = pt.y;
  } else if (!d) {
    splash.hover = (pt.x < 0 || pt.x > splash.W || pt.y < 0 || pt.y > 270) ? -1 : splashPetAt(pt.x, pt.y);
  }
}

function splashPointerUp(e) {
  const d = splash.drag;
  if (d && d.id === e.pointerId) {
    splash.drag = null;                    // 松手保留当前速度：可以把小动物「甩」出去
    try { el.banner.releasePointerCapture(e.pointerId); } catch (_) { /* ignore */ }
  }
  if (e.pointerType === 'touch') splash.ptr.on = false;
}

// 单个物理子步：积分 → 绳子 / 圆形碰撞约束 → 边界反弹与摩擦
function splashStep(h) {
  const W = splash.W, pets = splash.pets, links = splash.links;
  const drag = splash.drag;
  const di = drag ? drag.i : -1;
  const minX = SPL_MARG + SPL_R, maxX = W - SPL_MARG - SPL_R;
  const minY = SPL_TOP, fy = SPL_FLOOR - SPL_R;

  // （1）被拖拽的那只做运动学跟随（手指到哪跟到哪，同时把速度传给绳子）；其余受重力
  for (let i = 0; i < pets.length; i++) {
    const p = pets[i];
    if (i === di && drag) {
      const tx = Math.max(minX, Math.min(maxX, drag.tx));
      const ty = Math.max(minY, Math.min(fy, drag.ty));
      const k = 1 - Math.exp(-34 * h);
      const nx = p.x + (tx - p.x) * k, ny = p.y + (ty - p.y) * k;
      p.vx = Math.max(-1400, Math.min(1400, (nx - p.x) / h));
      p.vy = Math.max(-1400, Math.min(1400, (ny - p.y) / h));
      p.x = nx; p.y = ny;
      p.onGround = false;
    } else {
      p.vy += SPL_GRAV * h;
      p.vx *= 1 - 0.22 * h;                 // 很轻的空气阻尼
      p.x += p.vx * h; p.y += p.vy * h;
    }
  }

  // 质量权重：被拖着的宠物 = 无限重（只拉别人，不会被别人拉动）
  const invW = (i) => (i === di ? 0 : 1);

  // （2）约束迭代：绳子长度上限 + 宠物之间的圆形碰撞（位置修正 + 弹性速度冲量）
  for (let it = 0; it < 4; it++) {
    for (let li = 0; li < links.length; li++) {
      const ln = links[li];
      const a = pets[ln.a], b = pets[ln.b];
      let dx = b.x - a.x, dy = b.y - a.y;
      const d = Math.hypot(dx, dy);
      if (d <= SPL_ROPE || d < 1e-6) continue;
      const nx = dx / d, ny = dy / d, over = d - SPL_ROPE;
      const wa = invW(ln.a), wb = invW(ln.b), s = wa + wb;
      if (s <= 0) continue;
      if (wa) { a.x += nx * over * (wa / s); a.y += ny * over * (wa / s); }
      if (wb) { b.x -= nx * over * (wb / s); b.y -= ny * over * (wb / s); }
    }
    for (let i = 0; i < pets.length; i++) {
      for (let j = i + 1; j < pets.length; j++) {
        const a = pets[i], b = pets[j];
        let dx = b.x - a.x, dy = b.y - a.y;
        const rr = a.r + b.r;
        let d = Math.hypot(dx, dy);
        if (d >= rr) continue;
        if (d < 1e-6) { dx = 1; dy = 0; d = 1e-6; }
        const nx = dx / d, ny = dy / d, over = rr - d;
        const wa = invW(i), wb = invW(j), s = wa + wb;
        if (s > 0) {
          if (wa) { a.x -= nx * over * (wa / s); a.y -= ny * over * (wa / s); }
          if (wb) { b.x += nx * over * (wb / s); b.y += ny * over * (wb / s); }
        }
        // 速度冲量：只在相互靠近时生效，带一点弹性（碰撞反馈）
        const rvn = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny;
        if (rvn < 0) {
          const J = -(1 + 0.42) * rvn / Math.max(1e-6, s);
          if (wa) { a.vx -= nx * J * wa; a.vy -= ny * J * wa; }
          if (wb) { b.vx += nx * J * wb; b.vy += ny * J * wb; }
          if (-rvn > 160) { a._hit = Math.max(a._hit, -rvn); b._hit = Math.max(b._hit, -rvn); }
        }
      }
    }
  }

  // （3）绳子的速度约束：拉紧且还在互相远离时给一个弹性回拉冲量（拖动时的「拽感」与摆动）
  for (let li = 0; li < links.length; li++) {
    const ln = links[li];
    const a = pets[ln.a], b = pets[ln.b];
    const dx = b.x - a.x, dy = b.y - a.y;
    const d = Math.hypot(dx, dy);
    if (d < SPL_ROPE * 0.985 || d < 1e-6) continue;
    const nx = dx / d, ny = dy / d;
    const rv = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny;   // >0 = 正在被拉长
    if (rv <= 0) continue;
    const wa = invW(ln.a), wb = invW(ln.b), s = wa + wb;
    if (s <= 0) continue;
    const J = (1 + 0.22) * rv / s;
    if (wa) { a.vx += nx * J * wa; a.vy += ny * J * wa; }
    if (wb) { b.vx -= nx * J * wb; b.vy -= ny * J * wb; }
  }

  // （4）四周边界：左右墙 / 顶边 / 草地，反弹 + 地面摩擦
  for (let i = 0; i < pets.length; i++) {
    const p = pets[i];
    if (i === di) {
      p.x = Math.max(minX, Math.min(maxX, p.x));
      p.y = Math.max(minY, Math.min(fy, p.y));
      p.onGround = false;
      continue;
    }
    if (p.x < minX) {
      p.x = minX;
      if (p.vx < 0) { if (-p.vx > 170) p._hit = Math.max(p._hit, -p.vx); p.vx = -p.vx * 0.48; }
    } else if (p.x > maxX) {
      p.x = maxX;
      if (p.vx > 0) { if (p.vx > 170) p._hit = Math.max(p._hit, p.vx); p.vx = -p.vx * 0.48; }
    }
    if (p.y < minY) {
      p.y = minY;
      if (p.vy < 0) { if (-p.vy > 180) p._hit = Math.max(p._hit, -p.vy); p.vy = -p.vy * 0.42; }
    }
    if (p.y > fy) {
      p.y = fy;
      if (p.vy > 0) {
        const imp = p.vy;
        if (imp > 150) {
          p.vy = -imp * 0.36;              // 落地小弹跳，有弹性
          p.landT = 0.14;
          if (imp > 330) p._fall = Math.max(p._fall, imp);
        } else p.vy = 0;
      }
    }
    if (p.y >= fy - 0.25 && p.vy >= -1e-6) {
      p.vx *= Math.max(0, 1 - 6.5 * h);    // 草地摩擦
      if (Math.abs(p.vx) < 3) p.vx = 0;
      p.onGround = true;
    } else p.onGround = false;
  }
}

function splashUpdate(dt) {
  if (!splash.ready) splashReset();
  else splashFit();
  const W = splash.W, pets = splash.pets, links = splash.links, P = splash.portal;

  // 物理子步：每步 ≤ 1/120 秒，最多 6 步（和帧率解耦，低帧率下也不穿不抖）
  const sub = Math.max(1, Math.min(6, Math.ceil(dt / (1 / 120))));
  const h = dt / sub;
  for (let s = 0; s < sub; s++) splashStep(h);

  // 统计绳子张力（供表情 / 吐槽用）
  for (const p of pets) p._tautNow = false;
  for (const ln of links) {
    const a = pets[ln.a], b = pets[ln.b];
    ln.d = Math.hypot(b.x - a.x, b.y - a.y);
    ln.ratio = ln.d / SPL_ROPE;
    if (ln.ratio > 0.965) { a._tautNow = true; b._tautNow = true; }
  }

  splash.sayCd = Math.max(0, splash.sayCd - dt);
  splash.portalCd = Math.max(0, splash.portalCd - dt);

  const drag = splash.drag;
  for (let i = 0; i < pets.length; i++) {
    const p = pets[i];
    const dragged = !!drag && drag.i === i;
    const speed = Math.hypot(p.vx, p.vy);

    // 朝向 / 步伐 / 起跳与落地计时
    if (Math.abs(p.vx) > 26) p.facing = p.vx > 0 ? 1 : -1;
    if (p.onGround && Math.abs(p.vx) > 14) p.walkPhase += dt * (5 + Math.abs(p.vx) * 0.05);
    else p.walkPhase *= Math.pow(0.08, dt);
    if (p._wasGround && !p.onGround && p.vy < -110 && !dragged) p.takeoffT = 0.14;
    p._wasGround = p.onGround;
    p.takeoffT = Math.max(0, p.takeoffT - dt);
    p.landT = Math.max(0, p.landT - dt);
    p.sayCd = Math.max(0, p.sayCd - dt);

    // 表情：被拖 / 绳子绷紧 / 腾空下坠 / 被弹开 都会变化，平时慢慢恢复平静
    let tf = 0, ts = 0;
    if (dragged) { tf = 0.55 + Math.min(0.35, speed / 1500); ts = 0.22; }
    else if (p._tautNow && speed > 60) { ts = 0.78; tf = 0.12; }
    else if (p._tautNow) { ts = 0.5; }
    if (!p.onGround && !dragged) {
      if (p.vy > 120) tf = Math.max(tf, Math.min(0.95, 0.45 + p.vy / 900));
      else if (p.vy < -140) tf = Math.max(tf, 0.5);
    }
    if (p._hit > 0) { tf = Math.max(tf, 0.8); ts = Math.min(ts, 0.15); }
    const ek = Math.min(1, 11 * dt);
    p.exprFear += (tf - p.exprFear) * ek;
    p.exprStrain += (ts - p.exprStrain) * ek;

    // 事件吐槽：碰撞 / 重摔 / 绳子突然绷紧
    if (p._hit > 220) splashSay(i, 'hit');
    else if (p._fall > 330) splashSay(i, 'fall');
    if (p._tautNow && !p._tautPrev && !dragged) splashSay(i, 'taut');
    p._tautPrev = p._tautNow;
    p._hit = 0; p._fall = 0;

    // 气泡倒计时
    if (p.bubble) { p.bubble.t -= dt; if (p.bubble.t <= 0) p.bubble = null; }
  }

  // 安静时偶尔来一句闲话（只挑站着不动、没气泡、没被拖的）
  splash.idleT -= dt;
  if (splash.idleT <= 0) {
    splash.idleT = 4.2 + Math.random() * 4.6;
    const cand = [];
    for (let i = 0; i < pets.length; i++) {
      const p = pets[i];
      if (!(drag && drag.i === i) && !p.bubble && Math.abs(p.vx) < 30 && p.onGround) cand.push(i);
    }
    if (cand.length) splashSay(cand[(Math.random() * cand.length) | 0], 'idle');
  }
  // 被拖到传送门附近时提一句
  if (splash.portalCd <= 0) {
    const pcx = P.x + P.w / 2, pcy = P.y + P.h / 2;
    for (let i = 0; i < pets.length; i++) {
      const p = pets[i];
      if (Math.hypot(p.x - pcx, p.y - pcy) < 58 && splashSay(i, 'portal')) { splash.portalCd = 9; break; }
    }
  }

  // 传送门悬停高亮 + 鼠标指针形状
  const overPortal = splash.ptr.on && !drag && splashHitPortal(splash.ptr.x, splash.ptr.y);
  P.hover += ((overPortal ? 1 : 0) - P.hover) * Math.min(1, 12 * dt);
  const cur = drag ? 'grabbing' : (overPortal ? 'pointer' : (splash.hover >= 0 ? 'grab' : 'default'));
  if (cur !== splash._cur) { splash._cur = cur; el.banner.style.cursor = cur; }
}

// 启动页头顶气泡（屏幕坐标；贴近左右边缘 / 顶边时自动夹住，不出屏）
function splashBubble(ctx, p, b, W) {
  const dur = b.dur || 2.6;
  const fade = Math.min(0.45, dur * 0.3);
  const life = Math.max(0, Math.min(1, b.t / fade));
  ctx.save();
  ctx.globalAlpha = life;
  const fs = 7.8;
  ctx.font = '700 ' + fs + 'px "PingFang SC","Microsoft YaHei","Noto Sans SC",system-ui,sans-serif';
  let tw = 40;
  try { tw = ctx.measureText(b.text).width || 40; } catch (_) { /* 测量失败用默认宽度 */ }
  const maxW = 126;
  const bw = Math.min(maxW, tw) + 9;
  const bh = fs + 6.2;
  const cx = p.x;
  const headTop = p.y + p.r - 29.6;              // 角色视觉头顶（Render.player 缩放 S=1.62 后的高度）
  const rise = Math.min(2.4, (dur - b.t) * 3.2);
  let bx = cx - bw / 2;
  bx = Math.max(4, Math.min(W - 4 - bw, bx));
  let by = headTop - bh - 6.4 - rise;
  if (by < 3) by = 3;
  const r = 4.2;
  const rr = () => {
    ctx.beginPath();
    if (ctx.roundRect) { ctx.roundRect(bx, by, bw, bh, r); return; }
    ctx.moveTo(bx + r, by);
    ctx.lineTo(bx + bw - r, by); ctx.quadraticCurveTo(bx + bw, by, bx + bw, by + r);
    ctx.lineTo(bx + bw, by + bh - r); ctx.quadraticCurveTo(bx + bw, by + bh, bx + bw - r, by + bh);
    ctx.lineTo(bx + r, by + bh); ctx.quadraticCurveTo(bx, by + bh, bx, by + bh - r);
    ctx.lineTo(bx, by + r); ctx.quadraticCurveTo(bx, by, bx + r, by);
    ctx.closePath();
  };
  // 尾巴（先画，让框体盖住接缝）
  const tx = Math.max(bx + r + 2.4, Math.min(bx + bw - r - 2.4, cx));
  ctx.beginPath();
  ctx.moveTo(tx - 2.3, by + bh - 0.2);
  ctx.lineTo(tx + 2.3, by + bh - 0.2);
  ctx.lineTo(tx, by + bh + 3.8);
  ctx.closePath();
  ctx.fillStyle = 'rgba(250,252,255,.96)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(28,38,62,.6)';
  ctx.lineWidth = 0.65;
  ctx.stroke();
  rr();
  ctx.fillStyle = 'rgba(250,252,255,.96)';
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#1c2740';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(b.text, bx + bw / 2, by + bh / 2 + 0.4, maxW);
  ctx.restore();
}

// 启动页画布层：传送门 → 绳子 → 小动物（按脚底 y 排序，被拖的永远最上层）→ 吐槽气泡
function splashRender(ctx, t) {
  if (!splash.ready) splashReset();
  else splashFit();
  const P = splash.portal, pets = splash.pets, links = splash.links, drag = splash.drag;

  // 1）传送门（唯一入口：圆拱造型和游戏内通关传送门一致）
  Render.splashPortal(ctx, P.x, P.y, P.w, P.h, t, P.hover);

  // 2）绳子：两端固定在朝同伴一侧的小手上，松弛时自然下垂成小弧线，拉紧时绷直发亮 + 流动条纹
  ctx.save();
  ctx.lineCap = 'round';
  for (let li = 0; li < links.length; li++) {
    const a = pets[links[li].a], b = pets[links[li].b];
    const dx = b.x - a.x;
    let side = Math.abs(dx) > 0.5 ? (dx > 0 ? 1 : -1) : (a.facing >= 0 ? 1 : -1);
    // 两只贴得很近时抓绳的手向中间收，避免绳子越过对方身体交叉
    const lat = Math.min(8.4, Math.max(2.8, Math.abs(dx) * 0.5 - 0.8));
    const ax = a.x + side * lat, ay = a.y + a.r - 10.8;
    const bx = b.x - side * lat, by = b.y + b.r - 10.8;
    const d = Math.hypot(bx - ax, by - ay);
    const taut = d > SPL_ROPE * 0.96;
    const slack = Math.max(0, SPL_ROPE * SPL_ROPE - d * d);
    const sag = taut ? 0 : Math.min(11, Math.sqrt(slack) * 0.26) + Math.sin(t * 1.7 + li * 1.9) * 0.5 * Math.min(1, slack / 400);
    const mx = (ax + bx) / 2, my = (ay + by) / 2 + sag * 2;
    const path = () => { ctx.beginPath(); ctx.moveTo(ax, ay); ctx.quadraticCurveTo(mx, my, bx, by); };
    ctx.strokeStyle = 'rgba(60,40,30,.2)';
    ctx.lineWidth = 5.6;
    ctx.save(); ctx.translate(0, 1.4); path(); ctx.stroke(); ctx.restore();
    ctx.strokeStyle = '#a85a2e';
    ctx.lineWidth = 4.8;
    path(); ctx.stroke();
    ctx.strokeStyle = taut ? '#fff0b8' : '#ffd88a';
    ctx.lineWidth = 3.1;
    path(); ctx.stroke();
    ctx.strokeStyle = '#f0894b';
    ctx.lineWidth = 3.1;
    ctx.setLineDash([4.6, 6.2]);
    ctx.lineDashOffset = -t * 28;
    path(); ctx.stroke();
    ctx.setLineDash([]);
  }
  ctx.restore();

  // 3）空中宠物的地面投影 + 鼠标悬停柔光
  for (let i = 0; i < pets.length; i++) {
    const p = pets[i];
    if (!p.onGround) {
      const hgt = Math.max(0, (SPL_FLOOR - p.r) - p.y);
      const sh = Math.max(0.35, 1 - hgt / 170);
      ctx.fillStyle = 'rgba(20,60,40,' + (0.2 * sh).toFixed(3) + ')';
      ctx.beginPath();
      ctx.ellipse(p.x, SPL_FLOOR - 1, 8.2 * sh, 2.1 * sh, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    if (splash.hover === i && !drag) {
      const g = ctx.createRadialGradient(p.x, p.y + p.r - 15, 2, p.x, p.y + p.r - 15, 21);
      g.addColorStop(0, 'rgba(255,252,220,.34)');
      g.addColorStop(1, 'rgba(255,252,220,0)');
      ctx.fillStyle = g;
      ctx.fillRect(p.x - 22, p.y - 22, 44, 46);
    }
  }

  // 4）小动物本体（复用游戏内 Render.player；按脚底 y 排序，被拖拽的最后画）
  const order = pets.map((p, i) => i).sort((i, j) => {
    const di = drag && drag.i === i ? 1 : 0, dj = drag && drag.i === j ? 1 : 0;
    if (di !== dj) return di - dj;
    return (pets[i].y + pets[i].r) - (pets[j].y + pets[j].r);
  });
  for (const i of order) {
    const p = pets[i];
    if (!p.act) {
      p.act = {
        pal: p.pal, w: 10, h: 14, x: 0, y: 0, facing: 1, walkPhase: 0, onGround: true, vy: 0, vx: 0,
        crawling: false, crawlVis: 0, climbVis: 0, squashVis: 0, takeoffT: 0, landT: 0,
        exprFear: 0, exprStrain: 0, invuln: 0, falling: false, wallDir: 1
      };
    }
    const a = p.act;
    a.pal = p.pal;
    a.x = p.x - 5; a.y = p.y + p.r - 14;          // 脚底 = p.y + r
    a.facing = p.facing; a.walkPhase = p.walkPhase; a.onGround = p.onGround;
    a.vx = p.vx; a.vy = p.vy; a.takeoffT = p.takeoffT; a.landT = p.landT;
    a.exprFear = p.exprFear; a.exprStrain = p.exprStrain;
    Render.player(ctx, a, t);
  }

  // 5）吐槽气泡（画在小动物上层）
  for (let i = 0; i < pets.length; i++) {
    const p = pets[i];
    if (p.bubble) splashBubble(ctx, p, p.bubble, splash.W);
  }
}

// —— 启动页：互动沙盒场景（canvas 绘制，标题 + 可拖拽小动物 + 传送门入口） ——
const SPLASH_HTML = `
  <div style="position:absolute;left:50%;top:2.2%;transform:translateX(-50%);pointer-events:none;white-space:nowrap;text-align:center;line-height:1.12;">
    <div style="font-weight:900;font-size:clamp(24px,8.4vh,62px);letter-spacing:.18em;padding-left:.18em;font-family:'YouYuan','Yuanti SC','Hiragino Maru Gothic ProN','Comic Sans MS','Chalkboard SE','PingFang SC','Microsoft YaHei',sans-serif;background:linear-gradient(180deg,#ffffff 6%,#fff3cf 48%,#ffc261 100%);-webkit-background-clip:text;background-clip:text;color:transparent;filter:drop-shadow(0 .05em 0 rgba(92,52,16,.95)) drop-shadow(0 .12em .22em rgba(10,40,60,.45));">绳命相连</div>
    <div style="margin-top:.35em;font-size:clamp(10px,2.15vh,15px);letter-spacing:.16em;padding-left:.16em;color:rgba(255,255,255,.92);text-shadow:0 1px 3px rgba(18,52,78,.75);font-family:'PingFang SC','Microsoft YaHei','Noto Sans SC',system-ui,sans-serif;">拖动小动物玩耍 · 点击传送门进入</div>
  </div>`;

function showSplash() {
  transitCancel();
  state = 'splash';
  Voice.leave();
  micOn = false;
  spkOn = true;
  controlsEl.classList.remove('playing');
  document.getElementById('btnSwitch').classList.add('hidden');
  showSysbar(false);
  hideChat();
  bannerShow(SPLASH_HTML, 'splashbg');
  if (el.elaTag) el.elaTag.classList.add('hidden');
  el.lvl.textContent = '绳命相连';
  el.stars.textContent = '';
  el.deaths.textContent = '';
  splashReset();                 // 每次回到启动页都重新摆好小动物（新的一局沙盒）
}

function showMenu() {
  transitCancel();
  state = 'menu';
  Sfx.setScene('menu');          // 回主菜单：局内音乐停止，切回音量更小、更轻柔的主菜单音乐
  Voice.leave();                 // 回主菜单就退出语音频道
  micOn = false;
  spkOn = true;
  controlsEl.classList.remove('playing');
  document.getElementById('btnSwitch').classList.add('hidden');
  showSysbar(false);
  hideChat();
  bannerShow(`
    <div class="menu">
      <div class="menu-head">
        <h1 class="title">绳命相连</h1>
        <p class="tagline">两个像素小人，一根牵着彼此的绳子</p>
      </div>
      <div class="modes">
        <button class="mode solo" data-act="solo">
          <span class="mode-ico"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="6.2" r="2.7"></circle><path d="M12 9.4v6.2"></path><path d="M12 15.6 8.6 20.6"></path><path d="M12 15.6l3.4 5"></path><path d="M7.2 12 12 11.2l4.8.8"></path></svg></span>
          <span class="mode-txt"><b>单人模式</b><small>随时切换两个角色</small></span>
        </button>
        <button class="mode duo" data-act="duo">
          <span class="mode-ico"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="8" cy="7.2" r="2.3"></circle><circle cx="16" cy="7.2" r="2.3"></circle><path d="M4.2 19.4c.3-3.4 1.7-5.5 3.8-5.5s3.5 2.1 3.8 5.5"></path><path d="M12.2 19.4c.3-3.4 1.7-5.5 3.8-5.5s3.5 2.1 3.8 5.5"></path><path d="M8.4 11.6c2.4 1.6 4.8 1.6 7.2 0"></path></svg></span>
          <span class="mode-txt"><b>双人联机</b><small>联机闯关 / 双人配合</small></span>
        </button>
      </div>
      <button class="ela-chip" data-act="elastic" aria-pressed="${elasticMode}" title="弹性绳规则：跳跃 / 坠落会把同伴猛地拽过来（按 E 快速切换）">
        <span class="ela-sw"><i></i></span>
        <span class="ela-txt"><b>弹性绳 <em class="ela-st">${elasticMode ? '开' : '关'}</em></b><small>跳跃会拽动同伴</small></span>
      </button>
      <div class="skin-box">
        <span class="skin-label">选择角色</span>
        ${skinsHtml()}
      </div>
      <div class="menu-foot">
        <button class="pill" data-act="splash" title="回到启动页互动场景">← 返回</button>
        <span class="start-hint">选个模式开始</span>
      </div>
    </div>`, 'menubg');
  paintSkins();
  paintMute();
  paintElastic();
  if (el.elaTag) el.elaTag.classList.add('hidden');
  el.lvl.textContent = '绳命相连';
  el.stars.textContent = '☆☆☆';
}

// 房主判定：以服务端下发的 host 为准；只剩自己一个人在房里时，
// 也算房主（队友掉线/还没进来，不能把自己卡在「等待房主」）
function isRoomHost() {
  return Net.connected && (Net.host || Net.peers < 2);
}

// —— 弹性绳规则：切换 / 描画开关 / 联机同步（自定义低频消息 'rule'，服务端原样转发） ——
function ruleSend() {
  if (!Net.connected || !isRoomHost()) return;
  Net.send('rule', { elastic: elasticMode ? 1 : 0 });
}

function paintElastic() {
  if (!el.banner) return;
  const locked = mode === 'duo' && Net.connected && state !== 'menu' && !isRoomHost();
  const list = el.banner.querySelectorAll('.ela-chip');
  for (const b of list) {
    b.classList.toggle('on', elasticMode);
    b.classList.toggle('locked', locked);
    b.setAttribute('aria-pressed', elasticMode ? 'true' : 'false');
    const st = b.querySelector('.ela-st');
    if (st) st.textContent = elasticMode ? '开' : '关';
    const sub = b.querySelector('small');
    if (sub) sub.textContent = locked ? '由房主决定' : '跳跃会拽动同伴';
  }
}

function toggleElastic() {
  // 联机房间里只有房主能改规则（客人界面上的开关是锁定的）
  if (mode === 'duo' && Net.connected && state !== 'menu' && !isRoomHost()) {
    Sfx.uiTick();
    return;
  }
  elasticMode = !elasticMode;
  saveElastic();
  ruleSend();
  paintElastic();
  Sfx.uiTick();
}

// 收到房主的规则：更新本地并（若在局内）按新规则重建绳子
function netRule(m) {
  if (!m || !Net.connected) return;
  const on = !!Number(m.elastic);
  if (on === elasticMode) return;
  elasticMode = on;
  paintElastic();
  const sr = document.getElementById('selRule');
  if (sr) sr.textContent = on ? '弹性绳' : '普通绳';
  // 选关页（等待房主时）跟着房主的规则切换主题色
  if (state === 'select' && el.banner && el.banner.classList.contains('selbg')) {
    el.banner.classList.toggle('elamode', on);
    el.banner.classList.toggle('normmode', !on);
  }
  if (state === 'play' && world && rope) {
    rope = makeRope();
    rope.reset(P1, P2, world);
    if (el.elaTag) el.elaTag.classList.toggle('hidden', !elasticMode);
    tipDir.setElastic(elasticMode);
    tipDir.event(elasticMode ? 'elasticOn' : 'elasticOff');
  }
  sysSay('已切换为' + (on ? '「弹性绳」' : '「普通绳」') + '（房主设置）');
  Sfx.uiTick();
}

// 未解锁关卡的卡通小锁（圆润金色锁身 + 爱心钥匙孔 + 小腮红，和角色同一画风）
const LOCK_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true">` +
  `<path d="M7.6 10.8V8.3a4.4 4.4 0 0 1 8.8 0v2.5" fill="none" stroke="#ffd166" stroke-width="2.7" stroke-linecap="round"/>` +
  `<rect x="4.4" y="9.8" width="15.2" height="11.4" rx="3.8" fill="#ffcf6e" stroke="#8a5a24" stroke-width="1.3"/>` +
  `<rect x="6.6" y="11.4" width="10.8" height="2.2" rx="1.1" fill="#ffe9b0" opacity=".8"/>` +
  `<path d="M12 13.7c-1.1-1.1-2.5-.6-2.5.7 0 .5.3.9.7 1.2l-.5 2.5h4.6l-.5-2.5c.4-.3.7-.7.7-1.2 0-1.3-1.4-1.8-2.5-.7z" fill="#a8642c"/>` +
  `<circle cx="8.1" cy="17.9" r="1" fill="#ff9fb0" opacity=".85"/>` +
  `<circle cx="15.9" cy="17.9" r="1" fill="#ff9fb0" opacity=".85"/></svg>`;

// —— 选关页：普通绳 / 弹性绳是两套独立主题（颜色、标识、背景插画、进度都不同） ——
// 普通绳：暖金夜色主题；弹性绳：青蓝弹簧主题（背景插画也换成青色夜空）
const BADGE_NORMAL = `<span class="mode-badge nor">` +
  `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="8.6" r="2.4" fill="currentColor"/><circle cx="19" cy="8.6" r="2.4" fill="currentColor"/>` +
  `<path d="M7.4 9.2c2.3 4.6 7 4.6 9.2 0" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"/></svg>` +
  `普通绳模式</span>`;
const BADGE_ELASTIC = `<span class="mode-badge ela">` +
  `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="4.6" cy="17.8" r="2.3" fill="currentColor"/><circle cx="19.4" cy="6.2" r="2.3" fill="currentColor"/>` +
  `<path d="M6.6 16.2c2.5 1.4 2.2-2.6 4.1-3.4 2-.8 1.6 2.4 3.4 2.4 2 0 1.9-2.9 3.8-3.8" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"/></svg>` +
  `弹性绳模式</span>`;

// —— 次界面：关卡选择（继续游戏 + 关卡列表 + 星级进度；背景为独立夜色插画，格子在最上层） ——
function showSelect(forMode) {
  transitCancel();
  state = 'select';
  if (forMode) mode = forMode;
  Sfx.setScene('game');          // 离开主菜单进入游戏流程：主菜单音乐停止，切到局内音乐
  controlsEl.classList.remove('playing');
  document.getElementById('btnSwitch').classList.add('hidden');
  showSysbar(false);
  hideChat();
  const ela = !!elasticMode;
  const theme = ela ? 'elamode' : 'normmode';
  // 联机房主权限：只有房主能选关，加入方只等房主开
  if (mode === 'duo' && Net.connected && !isRoomHost()) {
    bannerShow(`
      <h1>等待房主</h1>
      <p>房间 <b>${Net.roomCode}</b> · ${Net.peers > 1 ? '房主正在选择关卡…' : '房主暂时掉线，正在等他回来…'}</p>
      <p class="keys">当前绳子：<b id="selRule">${ela ? '弹性绳' : '普通绳'}</b>（由房主决定）</p>
      <p class="keys"><span class="blink">房主开始后会自动进入关卡</span></p>
      <p class="keys"><button class="pill" data-act="back">返回</button></p>`, 'selbg ' + theme);
    el.lvl.textContent = '双人联机';
    el.stars.textContent = '';
    paintElastic();
    if (el.elaTag) el.elaTag.classList.add('hidden');
    return;
  }
  // 回到选关就表示「当前不在对局里」：让服务端清掉房间关卡，
  // 这样队友这时重连会回到选关而不是被直接丢进上一关
  if (mode === 'duo' && Net.connected && isRoomHost()) Net.send(Net.MSG.LEVEL, { index: -1 });
  // 进度只读当前这一条线：单人/双人 × 普通绳/弹性绳 各自独立，互不继承
  const cur = Math.min(curProg().unlocked, LEVELS.length);
  const track = curProg();
  let tiles = '';
  for (let i = 0; i < LEVELS.length; i++) {
    const unlocked = i < track.unlocked;
    const st = Math.max(0, Math.min(3, track.stars[i] | 0));
    const cls = 'lv' + (unlocked ? (st >= 3 ? ' done' : '') : ' lock') + (i === cur - 1 ? ' cur' : '');
    if (unlocked) {
      let stHtml = '';
      for (let k = 0; k < 3; k++) stHtml += k < st ? '<i class="on">★</i>' : '<i>☆</i>';
      tiles += `<button class="${cls}" data-act="pick" data-lv="${i}" aria-label="第 ${i + 1} 关，${st} 颗蛋糕星">` +
        `<span class="n">${i + 1}</span>` +
        `<span class="s" aria-hidden="true">${stHtml}</span>` +
        `</button>`;
    } else {
      tiles += `<button class="${cls}" data-act="pick" data-lv="${i}" disabled aria-disabled="true" aria-label="第 ${i + 1} 关，未解锁">` +
        `<span class="n">${i + 1}</span>` +
        `<span class="lk" aria-hidden="true">${LOCK_SVG}</span>` +
        `</button>`;
    }
  }
  bannerShow(`
    <div class="selwrap">
      <div class="selhead">
        <h2>选择关卡</h2>
        ${ela ? BADGE_ELASTIC : BADGE_NORMAL}
        <span class="sub">${mode === 'solo' ? '单人模式' : '双人模式'} · ${ela ? '弹性绳专属进度' : '普通模式进度'} · 已闯到第 <b>${cur}</b> 关 · 蛋糕 <b>★${totalStars()}</b>/${LEVELS.length * CAKES_PER_LEVEL}</span>
      </div>
      <div class="lvgrid">${tiles}</div>
      <div class="selfoot">
        <button class="go" data-act="continue">从第 1 关开始</button>
        <button class="ghost" data-act="menu">返回主菜单</button>
      </div>
    </div>`, 'selbg ' + theme);
  el.lvl.textContent = ela ? '弹性绳 · 选择关卡' : '普通绳 · 选择关卡';
  el.stars.textContent = '★' + totalStars();
  paintMute();
  if (el.elaTag) el.elaTag.classList.add('hidden');
}

function showLobby() {
  transitCancel();
  state = 'lobby';
  Sfx.setScene('game');          // 进入联机大厅：主菜单音乐停止，切到局内音乐
  controlsEl.classList.remove('playing');
  showSysbar(false);
  hideChat();
  const on = Net.connected;
  const host = !(on && !isRoomHost());
  bannerShow(`
    <h1>双人联机</h1>
    <p>一人建房拿房间码，另一人输入房间码加入</p>
    <div class="lobby">
      <div class="row">
        <input class="code" id="roomCode" maxlength="4" inputmode="numeric" placeholder="房间码" value="${on ? Net.roomCode : ''}" />
        <button class="go" data-act="create">创建房间</button>
        <button class="go" data-act="join">加入</button>
      </div>
      <p class="hint" id="lobbyMsg">${on
        ? `${Net.peers > 1 ? `已连接 · 房间 ${Net.roomCode} · 对手已就位，点「开始联机」` : `已连接 · 房间 ${Net.roomCode} · 等待对方加入…`}${netLinkTag()}`
        : '未连接 · 点「创建房间」或输入房间码后点「加入」'} · v${BUILD}</p>
      <div class="lobby-actions">
        <button class="back" data-act="back">返回</button>
        <div class="start-col">
          <button class="go wide" data-act="duoOnline">开始联机</button>
          <button class="ela-chip" data-act="elastic" aria-pressed="${elasticMode}" title="弹性绳规则：跳跃 / 坠落会把同伴猛地拽过来">
            <span class="ela-sw"><i></i></span>
            <span class="ela-txt"><b>弹性绳 <em class="ela-st">${elasticMode ? '开' : '关'}</em></b><small>${host ? '跳跃会拽动同伴' : '由房主决定'}</small></span>
          </button>
        </div>
        <span class="lobby-spacer" aria-hidden="true"></span>
      </div>
    </div>`);
  el.lvl.textContent = '双人联机';
  paintElastic();
  if (el.elaTag) el.elaTag.classList.add('hidden');
}

function netLinkTag() {
  return Net.lan ? ' · 局域网直连' : '';
}

function lobbyMsg(text) {
  const e = document.getElementById('lobbyMsg');
  if (e) e.textContent = text;
}

// 联机开打：房间已连上、对手已入座
// 点击方本机立即进入选关（本地预测，不等服务器往返），同时通知服务端转发给队友；
// 队友收到服务端转发的 start 后同样立即进入，两端同时到位。
function startDuoOnline(fromNet) {
  if (!Net.connected) {
    lobbyMsg('还没连上服务器，先「创建房间」或「加入」');
    return;
  }
  if (Net.peers < 2) {
    lobbyMsg('等对手进来再开始（把房间码 ' + Net.roomCode + ' 发给对方）');
    return;
  }
  if (!fromNet) {
    Sfx.uiTick();
    Net.send(Net.MSG.START, {});
  }
  mode = 'duo';
  Net.mode = 'duo';
  Sfx.uiOpen();
  showSelect('duo');
}

function startSolo() {
  mode = 'solo';
  showSelect('solo');
}

// 真正进入某一关（选关页 / 继续游戏 / 下一关都走这里）
function beginLevel(i) {
  Sfx.unlock();
  Sfx.setScene('game');          // 对局内固定用局内音乐（局内音乐开关状态由 Sfx.setBgm 控制）
  lockLandscape();
  deaths = 0;
  skinIndex = Math.min(skinIndex, SKINS.length - 1);
  applySkins();
  if (mode === 'solo') activeIndex = 0;
  applyControls();
  document.getElementById('btnSwitch').classList.toggle('hidden', mode !== 'solo');
  loadLevel(Math.max(0, Math.min(LEVELS.length - 1, i | 0)));
  // 联机时把关卡同步给对方，两个人必须跑同一张图；开打前先把绳子规则发过去
  if (mode === 'duo' && Net.connected && !netApplyingLevel) {
    ruleSend();
    Net.send(Net.MSG.LEVEL, { index: levelIndex });
  }
}

// 「从第 1 关开始」：所有入口都从第 1 关起步，靠通关逐关解锁，不允许跳关
function startRun() {
  beginLevel(0);
}

function applySkins() {
  const a = SKINS[skinIndex];
  // 联机：自己的角色用我选的皮肤，另一个角色必须用队友上报的皮肤，
  // 否则两边各按「自己的选择 + 下一个」去画，看到的队友外观就不一样
  if (mode === 'duo' && Net.connected) {
    const lp = Net.role === 0 ? P1 : P2;
    const rp = Net.role === 0 ? P2 : P1;
    lp.pal = a.pal; lp.name = a.name;
    const rs = remoteProfile.skin == null
      ? (skinIndex + 1) % SKINS.length
      : Math.max(0, Math.min(SKINS.length - 1, remoteProfile.skin | 0));
    rp.pal = SKINS[rs].pal;
    rp.name = remoteProfile.name || SKINS[rs].name;
    renderScore();              // 皮肤/昵称变化后同步计分牌上的名字
    return;
  }
  const b = SKINS[(skinIndex + 1) % SKINS.length];
  P1.pal = a.pal; P1.name = a.name;
  P2.pal = b.pal; P2.name = b.name;
  renderScore();
}

// 本地输入归属：单人只给当前角色，双人各给一套键
// 未来联机：mode==='duo' 且 Net.connected 时把 P2.remote 设为 true，
// P2 的输入就完全来自 Net.getRemoteInput()，本地逻辑不用改。
function applyControls() {
  Net.mode = mode;
  Net.clearRemote();
  resetNetSync();
  if (!Net.connected) Net.role = 0;      // 联机时角色由服务器分配，不能覆盖
  const online = mode === 'duo' && Net.connected;
  if (mode === 'duo') {
    if (online) {
      // 联机：自己操控的那个角色用全套键位，另一个完全由快照驱动
      const lp = Net.role === 0 ? P1 : P2;
      const rp = Net.role === 0 ? P2 : P1;
      lp.keys = KEYS_ACTIVE; lp.remote = false;
      rp.keys = KEYS_IDLE; rp.remote = true;
    } else {
      P1.remote = false;
      P2.remote = true;
      P1.keys = KEYS_P1;
      P2.keys = KEYS_P2;
    }
  } else {
    P1.remote = false;
    P2.remote = false;
    P1.keys = activeIndex === 0 ? KEYS_ACTIVE : KEYS_IDLE;
    P2.keys = activeIndex === 1 ? KEYS_ACTIVE : KEYS_IDLE;
  }
  Input.releaseAll();
}

function switchActive() {
  if (mode !== 'solo') return;
  activeIndex = 1 - activeIndex;
  applyControls();
  const p = activeIndex === 0 ? P1 : P2;
  tipDir.event('switch', { name: p.name, key: p.name });
  Sfx.switchRole();
}

// 出生点安全化：如果复活点正好压在尖刺上 / 卡进方块 / 脚下悬空，就往两边挪到安全落脚点
// 注意：y 是角色头顶坐标（脚底 = y + h），rectFree/touchesSpike 都要按 y 检查
function safeSpawnPoint(x, y) {
  if (!world) return [x, y];
  const w = 10;
  const h = 14;
  const offsets = [0, -12, 12, -24, 24, -36, 36, -48, 48, -64, 64];
  for (const dx of offsets) {
    const nx = Math.max(4, Math.min(Math.max(4, world.width - w - 4), x + dx));
    if (!world.rectFree(nx, y, w, h)) continue;                     // 身体不能卡进方块
    if (world.touchesSpike({ x: nx, y, w, h })) continue;           // 不能落在尖刺上
    if (world.rectFree(nx, y + 3, w, h)) continue;                  // 脚下 3px 内必须有实心落脚点（不悬空/不选在悬崖外）
    return [nx, y];
  }
  return [x, y];
}

function loadLevel(i) {
  levelIndex = i;
  const def = LEVELS[i];
  world = new World(def);
  // 机关/平台的上一次开关状态：只在变化时播声音、触发计分（替代每子步新建 before 数组）
  for (const g of world.gates) g._wasOpen = g.open;
  for (const l of world.lifts) l._wasActive = l.active;
  // 真实分段物理绳：16 质点（15 段）；普通绳自然长 78，弹性绳自然长 60，最大拉伸都是 124
  rope = makeRope();
  if (el.elaTag) el.elaTag.classList.toggle('hidden', !elasticMode);
  cakes = def.cakes.slice(0, CAKES_PER_LEVEL).map((c, idx) => ({ x: c[0], y: c[1], i: idx, got: false }));
  crates = (def.crates || []).map((c) => new Crate(c[0], c[1]));
  monsters = (def.monsters || []).map((m) => new Monster(m));
  respawnPts = def.spawn.map((s) => safeSpawnPoint(s[0], s[1]));
  P1.reset(respawnPts[0][0], respawnPts[0][1]);
  P2.reset(respawnPts[1][0], respawnPts[1][1]);
  recentDeaths = [];
  // 联机计分：过关/重开/换关 = 新一局，双方分数与单局授权记录全部归零（复活/复位不走这里，不清分）
  scoreReset();
  scoreTransientReset();
  mvpCancel();
  // 清干净本关的一切瞬时状态：通关标记 / 复活点 / 计时 / 提示
  P1.arrived = false;
  P2.arrived = false;
  levelT = 0;
  rope.reset(P1, P2, world);
  // 联机同步代 / 冻结窗口 / 待处理输入在新关卡一律清零：重连、换关都从干净状态开始
  netPendingJump = false;
  netPendingCrawl = false;
  resetNetEvt();
  netEpoch = 0;
  netPeerEpoch = -1;
  netPeerEpochSeen = -1;
  netPeerWait = false;
  netPeerWaitT = 0;
  respawnHold = 0;
  Net.setExpectEpoch(0, -1);
  Net.setExpectEpoch(1, -1);
  Net.clearState();
  // 新关卡重新跟随角色，并清掉上一关残留的查看状态
  mmPan = null;
  mmFree = false;
  mmReturnT = 0;
  mmDrag = null;
  cam.x = centerX() - view.w / 2;
  cam.y = centerY() - view.h / 2;
  clampCam();
  el.lvl.textContent = shortLevelName(def.name);
  groundDefault = groundMaterialOf(def);
  stepT = [0, 0];
  prevCrawl = [false, false];
  climbT = [0, 0];
  prevClimb = [false, false];
  prevSquash = [false, false];
  stompCd = 0;
  fxClear();
  sizeMinimap();
  // 计分牌 / 聊天区的定位都按小地图实际尺寸算（--mm-size，px）
  try { document.documentElement.style.setProperty('--mm-size', mmSize + 'px'); } catch (_) { /* 忽略 */ }
  hudGotPrev = -1;
  updateHud();
  tipDir.enterLevel({ index: levelIndex, def, elastic: elasticMode, mode: mode === 'duo' ? 'duo' : 'solo' });
  tipCache = '';
  // 联机过场幕后初始化（netLevelHold）：只重建关卡/角色/计分，state 保持 'transit'，
  // 物理与高频同步继续冻结，等双方都确认下一关初始化完成后再由过场统一激活
  if (!netLevelHold) activatePlayUi();
}

// 进入可玩状态：HUD / 控制条 / 计分牌 / 提示就绪，state 切回 'play'（物理与联机同步随之恢复）
function activatePlayUi() {
  state = 'play';
  controlsEl.classList.add('playing');
  showSysbar(true);
  const bar = document.getElementById('sysbar');
  if (bar) bar.classList.toggle('duo', mode === 'duo');
  paintMute();
  paintVoice();
  hideChat();
  resetMutters();
  closeMicConfirm();
  renderChat();
  renderScore(true);      // 联机计分牌：新一局从 0:0 开始显示（换关/换视口后强制重测一次布局）
  bannerHide();
  refreshTip();
}

// ============================================================================
// 联机模式局内计分制（仅 mode==='duo' && Net.connected 时生效；单人/本地双人完全不参与）
//  · 加分项（只保留「可视、可观测」的彩头，单局每项只计一次）：吃蛋糕 +5 / 激活复活点 +3 / 击败怪兽 +2。
//    （踩队友头顶、木箱叠高、贴墙爬高墙、木箱压机关板等常见/易触发的巧思加分已取消，减少计分消息与传输负担。）
//    由「实际触发事件的那一端」本地结算：入账后只发一条低频 'score' 消息；
//    另一端按同一份授权记录（scoreGrants）入账，同一项重复触发不再加分。
//    两端几乎同时认领同一项（如同时踩到同一只怪兽）时按座位号小者胜出——两端都按
//    同一条规则收敛到相同结果；超出竞争窗口的认领视为「重复触发」忽略。
//  · 扣分项（可重复，每次发生都扣）：掉崖先掉/触发绳子拉扯 -2、被队友带下去/后掉 -1、
//    被怪兽击败 -1、踩到尖刺 -2。掉崖归属用「坠落起始时刻 + 掉之前是否正被绳子拖拽」判断。
//  · 复活 / 手动复位不重置本局累计分；过关进下一关 / 重开 / 换关（loadLevel）开启新一局归零。
//  · 只在计分事件发生时发一条低频消息，不随帧广播，不影响原有的输入/状态同步节拍。
// ============================================================================
const roundScore = [0, 0];        // 本局得分：下标 = 座位号（0 = P1 小狐侧，1 = P2 小蛙侧）
const scoreGrants = new Map();    // 单局加分授权：'kind:id' → { slot, at }
let scoreLocalSeq = 0;            // 本端已发出的计分事件序号（重连快照用，防止旧快照覆盖新事件）
let scorePeerSeq = -1;
const SCORE_CONCUR_MS = 600;      // 同一加分项两端同时认领的竞争窗口（远小于怪兽眩晕恢复 3s：恢复后再击败不会加分）

function scoreReset() {
  roundScore[0] = 0;
  roundScore[1] = 0;
  scoreGrants.clear();
  scoreLocalSeq = 0;
  scorePeerSeq = -1;
  scoreShownVal[0] = '';
  scoreShownVal[1] = '';
}

// 瞬时状态复位（复活 / 换关共用）：坠落起始时刻、被绳拖拽时刻、木箱最后经手人
function scoreTransientReset() {
  P1._fallAt = null; P1._ropeDragT = -99;
  P2._fallAt = null; P2._ropeDragT = -99;
  for (const cr of (crates || [])) cr.lastBy = -1;
}

// 加分入账（单局一次）。两端都走这一个函数，保证结果一致：
//  · 首次认领：授权并加给认领人；
//  · 同一端重复：忽略；
//  · 另一端在竞争窗口内认领且座位号更小：转让给它（对方按同规则也会转让过来，两端收敛）。
function applyScoreGrant(kind, id, delta, slot) {
  if (slot !== 0 && slot !== 1) return false;
  const key = kind + ':' + id;
  const cur = scoreGrants.get(key);
  const now = Date.now();
  if (!cur) {
    scoreGrants.set(key, { slot, at: now });
    roundScore[slot] += delta;
    renderScore();
    return true;
  }
  if (cur.slot === slot) return false;
  if (now - cur.at <= SCORE_CONCUR_MS && slot < cur.slot) {
    roundScore[cur.slot] -= delta;
    roundScore[slot] += delta;
    cur.slot = slot;
    cur.at = now;
    renderScore();
    return true;
  }
  return false;
}

// 扣分入账（可重复；分数允许为负）
function applyScorePenalty(slot, delta) {
  if (slot !== 0 && slot !== 1) return;
  roundScore[slot] += delta;
  renderScore();
}

// 本端触发一次加分：本地先入账，真正生效（新增或转让）才发一条低频消息
function scoreGrantEvent(kind, id, delta, slot) {
  if (!(mode === 'duo' && Net.connected)) return false;
  if (slot !== 0 && slot !== 1) return false;
  if (!applyScoreGrant(kind, id, delta, slot)) return false;
  scoreLocalSeq++;
  Net.send('score', { mid: nextMid(), lv: levelIndex, k: kind, id, d: delta, s: slot, n: scoreLocalSeq });
  return true;
}

// 本端触发一次扣分：每次事件都发一条（可重复扣）
function scorePenaltyEvent(kind, delta, slot) {
  if (!(mode === 'duo' && Net.connected)) return;
  if (slot !== 0 && slot !== 1) return;
  applyScorePenalty(slot, delta);
  scoreLocalSeq++;
  Net.send('score', { mid: nextMid(), lv: levelIndex, p: 1, k: kind, d: delta, s: slot, n: scoreLocalSeq });
}

// 对方发来的计分事件 / 重连快照
function netScore(m) {
  if (!(mode === 'duo' && Net.connected) || !m) return;
  if ((Number(m.lv) | 0) !== levelIndex) return;      // 上一局/下一局的在途消息：不串局
  if (m.full) {
    const n = Number(m.n) || 0;
    const s = m.s;
    if (n < scorePeerSeq || !Array.isArray(s)) return;
    scorePeerSeq = n;
    roundScore[0] = Math.max(-999, Math.min(999, Math.round(Number(s[0]) || 0)));
    roundScore[1] = Math.max(-999, Math.min(999, Math.round(Number(s[1]) || 0)));
    scoreGrants.clear();
    const now = Date.now();
    if (Array.isArray(m.g)) {
      for (const it of m.g) {
        if (!Array.isArray(it) || it.length < 4) continue;
        const sl = it[2] | 0;
        if (sl !== 0 && sl !== 1) continue;
        const age = Math.max(0, Number(it[3]) || 0);
        scoreGrants.set(String(it[0]) + ':' + Number(it[1]), { slot: sl, at: now - age });
      }
    }
    renderScore();
    return;
  }
  const n = Number(m.n);
  if (Number.isFinite(n) && n > 0) scorePeerSeq = Math.max(scorePeerSeq, n);
  const slot = Number(m.s);
  const delta = Math.trunc(Number(m.d) || 0);
  if (!delta) return;
  if (m.p) applyScorePenalty(slot, delta);
  // 只接受保留的可视加分项（蛋糕 / 复活点 / 击败怪兽）；旧版客户端发来的 trick / plate 等一概忽略
  else if (m.k === 'cake' || m.k === 'mon' || m.k === 'cp') applyScoreGrant(String(m.k), Number(m.id), delta, slot);
}

// 重连 / 新人中途加入：把本端的分数与授权记录整体补发（只在进度补发时顺带发一次）
function scoreSendFull() {
  if (!Net.connected || mode !== 'duo') return;
  const now = Date.now();
  const g = [];
  for (const [key, v] of scoreGrants) {
    const i = key.indexOf(':');
    g.push([key.slice(0, i), Number(key.slice(i + 1)), v.slot, Math.max(0, now - v.at)]);
  }
  Net.send('score', { full: 1, lv: levelIndex, n: scoreLocalSeq, s: [roundScore[0], roundScore[1]], g });
}

// 联机失败扣分规则（可重复）：
//  · 被巡逻的怪兽撞到 -1；踩到尖刺 -2；
//  · 掉崖：先掉下去 / 触发绳子拉扯的人 -2；被队友带下去 / 后掉下去的人 -1。
function failPenaltyFor(reason, lp, rp) {
  if (reason === '被巡逻的怪兽撞到了') return { kind: 'monster', d: -1 };
  if (reason === '踩到尖刺了') return { kind: 'spike', d: -2 };
  if (reason === '彻底坠入深渊' || reason === '掉得太远，绳子到了极限') {
    // 队友先开始坠落、自己后掉：被队友带下去
    if (rp && rp._fallAt != null && lp && lp._fallAt != null && rp._fallAt < lp._fallAt - 0.15) {
      return { kind: 'dragged', d: -1 };
    }
    // 掉之前 0.7s 内正被绳子猛拽（弹性绳被队友的跳跃/坠落带下悬崖）
    if (lp && lp._ropeDragT != null && time - lp._ropeDragT < 0.7) {
      return { kind: 'dragged', d: -1 };
    }
    return { kind: 'fall', d: -2 };
  }
  return null;
}

// —— 联机计分牌（左上角小地图正下方；只在联机 + 局内显示）——
let scoreEls = null;
let scoreShownVal = ['', ''];
let scoreShownLead = [false, false];  // DOM 镜像：只在王冠归属变化时才 toggle('lead')
let scoreShownShow = null;            // DOM 镜像：只在显示态变化时才 toggle('off')
let scoreAnim = [null, null];         // 每侧最多保留一个分数弹跳动画，新动画前先取消旧的
let scoreLayoutDirty = true;          // 只有小地图/视口/显隐变化后才重新测量计分牌布局
let scoreBoxH = 0;
let scoreSbTop = -1;    // 计分牌顶部定位（px，小地图外框底边 + 6px）
function scoreDom() {
  if (scoreEls) return scoreEls;
  scoreEls = {
    box: document.getElementById('scorebox'),
    row: [document.getElementById('scRow0'), document.getElementById('scRow1')],
    name: [document.getElementById('scName0'), document.getElementById('scName1')],
    val: [document.getElementById('scVal0'), document.getElementById('scVal1')]
  };
  return scoreEls;
}

function renderScore(force) {
  const d = scoreDom();
  if (!d.box) return;
  const show = state === 'play' && mode === 'duo' && Net.connected;
  if (scoreShownShow !== show) {
    scoreShownShow = show;
    d.box.classList.toggle('off', !show);
    force = true;               // 显隐变化会改变计分牌高度/聊天避让，需要重新测一次
  }
  const a = roundScore[0], b = roundScore[1];
  for (let i = 0; i < 2; i++) {
    const nm = i === 0 ? (P1.name || '小狐') : (P2.name || '小蛙');
    if (d.name[i] && d.name[i].textContent !== nm) d.name[i].textContent = nm;
    const txt = String(roundScore[i]);
    if (d.val[i] && scoreShownVal[i] !== txt) {
      const first = scoreShownVal[i] === '';
      d.val[i].textContent = txt;
      scoreShownVal[i] = txt;
      if (scoreAnim[i]) { try { scoreAnim[i].cancel(); } catch (_) { /* 忽略 */ } scoreAnim[i] = null; }
      if (!first && d.val[i].animate) {
        try {
          scoreAnim[i] = d.val[i].animate(
            [{ transform: 'scale(1.32)' }, { transform: 'scale(1)' }],
            { duration: 240, easing: 'cubic-bezier(.2,.9,.3,1.2)' }
          );
        } catch (_) { scoreAnim[i] = null; }
      }
    }
    const lead = i === 0 ? a > b : b > a;      // 同分不显示王冠
    if (d.row[i] && scoreShownLead[i] !== lead) {
      scoreShownLead[i] = lead;
      d.row[i].classList.toggle('lead', lead);
    }
  }
  // 聊天区避让：把计分牌实际高度（px）写给 CSS，聊天记录永远排在它下面。
  // 计分牌贴在小地图正下方：--mm-top 里带 em，若直接在 #scorebox 的 top 里用会按它更小的字号缩水，
  // 所以这里按小地图外框（含 1px 边框）实测的像素位置写 --sb-top / --mm-size，保证两者严丝合缝不重叠。
  // 分数变化只改文本/class；布局测量只在 dirty/force（视口、小地图、显隐变化）时集中读一次再写。
  if (!force && !scoreLayoutDirty) return;
  let h = 0, mmH = -1, sbTop = -1;
  if (show && !d.box.classList.contains('hidden')) {
    try { h = Math.round(d.box.getBoundingClientRect().height); } catch (_) { h = 0; }
    try {
      const mm = (mmCvs && mmCvs.parentElement) || document.getElementById('minimap');
      if (mm) {
        const r = mm.getBoundingClientRect();
        const par = mm.offsetParent || mm.parentElement || document.body;
        const pr = par.getBoundingClientRect();
        mmH = Math.round(r.height);
        sbTop = Math.round(r.bottom - pr.top + 6);
      }
    } catch (_) { /* 忽略 */ }
  }
  const root = document.documentElement.style;
  if (mmH >= 0) {
    try {
      root.setProperty('--mm-size', mmH + 'px');      // 每次实测都写回，避免被 sizeMinimap 的初值盖掉后不刷新
      if (sbTop !== scoreSbTop) { scoreSbTop = sbTop; root.setProperty('--sb-top', sbTop + 'px'); }
    } catch (_) { /* 忽略 */ }
  }
  if (h !== scoreBoxH) {
    scoreBoxH = h;
    try { root.setProperty('--sc-h', h + 'px'); } catch (_) { /* 忽略 */ }
  }
  scoreLayoutDirty = false;
}

// ———————————————— 过关前 MVP 结算小动画（仅联机双人；单机保持原流程不播） ————————————————
const MVP_MS = 2800;        // 结算动画自动播放总时长（毫秒）；期间任意点击 / 回车可快速跳过
const MVP_WAIT_MS = 800;    // 被动端播完后等发起方 LEVEL 的兜底时长（正常只等几十毫秒）
const mvp = { active: false, sync: false, wait: false, next: 0, timers: [], gen: 0 };
let mvpPending = -1;        // 本端还在 play 时收到对方的结算通知：等本端过关结算弹出后立刻补播
let mvpEls = null;
let mvpAvaKey = [null, null];   // 已渲染的结算头像皮肤：皮肤没变就不重建 SVG 节点

function mvpDom() {
  if (mvpEls) return mvpEls;
  mvpEls = {
    box: document.getElementById('mvp'),
    lv: document.getElementById('mvpLv'),
    side: [document.getElementById('mvpSide0'), document.getElementById('mvpSide1')],
    ava: [document.getElementById('mvpAva0'), document.getElementById('mvpAva1')],
    name: [document.getElementById('mvpName0'), document.getElementById('mvpName1')],
    pts: [document.getElementById('mvpPts0'), document.getElementById('mvpPts1')],
    result: document.getElementById('mvpResult'),
    who: document.getElementById('mvpWho'),
    tail: document.getElementById('mvpTail'),
    tip: document.getElementById('mvpTip')
  };
  return mvpEls;
}

function mvpFill() {
  const d = mvpDom();
  const def = LEVELS[levelIndex];
  if (d.lv) d.lv.textContent = '第 ' + (levelIndex + 1) + ' 关 · ' + shortLevelName(def ? def.name : '');
  for (let i = 0; i < 2; i++) {
    const p = i === 0 ? P1 : P2;
    const avaKey = p.pal && p.pal.type;
    if (d.ava[i] && mvpAvaKey[i] !== avaKey) {
      mvpAvaKey[i] = avaKey;
      d.ava[i].innerHTML = skinAvatar(avaKey);   // 只在皮肤变化时重建头像节点
    }
    if (d.name[i]) d.name[i].textContent = p.name || (i === 0 ? '小狐' : '小蛙');
    if (d.pts[i]) d.pts[i].textContent = String(roundScore[i]);
  }
  const a = roundScore[0], b = roundScore[1];
  const tie = a === b;
  if (d.box) {
    d.box.classList.toggle('tie', tie);
    d.box.classList.toggle('win0', a > b);
    d.box.classList.toggle('win1', b > a);
  }
  if (d.side[0]) d.side[0].classList.toggle('lead', a > b);
  if (d.side[1]) d.side[1].classList.toggle('lead', b > a);
  if (tie) {
    if (d.who) d.who.textContent = '势均力敌';
    if (d.tail) d.tail.textContent = '本局平局 · 并列 MVP';
  } else {
    if (d.who) d.who.textContent = (a > b ? (P1.name || '小狐') : (P2.name || '小蛙'));
    if (d.tail) d.tail.textContent = '本局 MVP';
  }
  if (d.tip) d.tip.textContent = '点击任意处快速跳过';
}

// 开始播 MVP 结算动画：sync=true = 本端主动点「下一关」（负责通知对方 + 负责发 LEVEL）
function startMvp(next, opts) {
  opts = opts || {};
  if (mvp.active || tr.active || state !== 'clear') return false;
  if (!(next >= 0 && next < LEVELS.length)) return false;
  const d = mvpDom();
  if (!d.box) {                     // 容错：没有结算 DOM 时退回原流程
    startLevelTransit(next, { syncNet: !!opts.sync, fromNet: !opts.sync });
    return true;
  }
  for (const t of mvp.timers) clearTimeout(t);
  mvp.timers.length = 0;
  mvp.gen++;
  mvp.active = true;
  mvp.sync = !!opts.sync;
  mvp.wait = false;
  mvp.next = next;
  mvpPending = -1;
  mvpFill();
  d.box.classList.remove('hidden', 'on', 'wait');
  void d.box.offsetWidth;           // 强制回流：每次结算动画都从头播放
  d.box.classList.add('on');
  Sfx.uiOpen();
  if (mvp.sync && mode === 'duo' && Net.connected) Net.send('mvp', { mid: nextMid(), next });
  const g = mvp.gen;
  mvp.timers.push(setTimeout(() => {
    if (!mvp.active || mvp.gen !== g) return;
    finishMvp();
  }, MVP_MS));
  return true;
}

// 收起结算层（只隐藏，不改流程）
function mvpHide() {
  for (const t of mvp.timers) clearTimeout(t);
  mvp.timers.length = 0;
  mvp.gen++;
  mvp.active = false;
  mvp.wait = false;
  const d = mvpDom();
  if (d.box) {
    d.box.classList.add('hidden');
    d.box.classList.remove('on', 'wait');
  }
}

// 立刻收起并取消（回主菜单 / 选关 / 重连 / 进关时兜底）
function mvpCancel() {
  mvpHide();
  mvpPending = -1;
}

// 结算动画播完（自动到点 / 玩家点击跳过）：
//  · 主动端：收起结算层，立刻进入加长版「下一关」过场（同时把 LEVEL 发给对方）；
//  · 被动端：保持结算画面等对方的 LEVEL（几十毫秒），到了再一起进过场；超时兜底自己走。
function finishMvp() {
  if (!mvp.active) return;
  if (mvp.sync) {
    const next = mvp.next;
    mvpHide();
    startLevelTransit(next, { syncNet: true });
    return;
  }
  if (mvp.wait) return;
  mvp.wait = true;
  const d = mvpDom();
  if (d.box) d.box.classList.add('wait');
  if (d.tip) d.tip.textContent = '即将进入下一关…';
  const g = mvp.gen;
  mvp.timers.push(setTimeout(() => {
    if (!mvp.active || !mvp.wait || mvp.gen !== g) return;
    const next = mvp.next;
    mvpHide();
    startLevelTransit(next, { fromNet: true });
  }, MVP_WAIT_MS));
}

// 点击 / 回车：快速跳过结算动画
function mvpSkip() {
  if (!mvp.active) return;
  if (mvp.wait) return;                               // 已在等对方同步信号，马上就会进过场
  if (!mvp.sync && mode === 'duo' && Net.connected) {
    // 被动端先点跳过：通知发起方一起跳过，避免两边节奏错位
    Net.send('mvp', { mid: nextMid(), next: mvp.next, skip: 1 });
  }
  finishMvp();
}

// 对方发来的 MVP 结算通知 / 跳过通知
function netMvp(m) {
  if (!(mode === 'duo' && Net.connected) || !m) return;
  const next = Number(m.next);
  if (!(next >= 0) || next >= LEVELS.length) return;
  if (m.skip) {
    if (mvp.active && mvp.sync && mvp.next === next) finishMvp();
    return;
  }
  if (mvp.active || tr.active) return;                // 双方同时点了下一关：各自已经在播，不重复
  if (state === 'clear' && next === levelIndex + 1) {
    startMvp(next, { sync: false });
  } else if (state === 'play' && next === levelIndex + 1) {
    mvpPending = next;                                // 本端还没弹出过关结算：等它弹出来立刻补播
  }
}

// 过关结算页「下一关」（按钮 / 回车 / 点空白处共用）：联机先播 MVP 结算小动画，单机直达过场
function clearContinue() {
  const next = levelIndex + 1;
  if (!(next >= 0 && next < LEVELS.length)) return;
  if (mvp.active) { mvpSkip(); return; }
  if (mode === 'duo' && Net.connected) startMvp(next, { sync: true });
  else startLevelTransit(next, { syncNet: true });
}

// 「进关 / 重开」统一入口（选关格子、从第 1 关开始、通关后再玩一次、回车 / 点空白处共用）：
// 联机房间里有队友时两端都先播入场过场（发起方同步 LEVEL，对端收到后播同一段过场并 ack/ready 握手），
// 修掉「房主直接进关没动画、只有加入方看到过场」的问题；单机 / 本地双人 / 房间里暂时没队友时仍直接进关。
function enterLevelFlow(lv) {
  lv = Math.max(0, Math.min(LEVELS.length - 1, Math.floor(Number(lv) || 0)));
  if (mode === 'duo' && Net.connected && Net.peers >= 2) {
    if (tr.active) return;                           // 过场进行中：连点忽略
    startLevelTransit(lv, { syncNet: true });
    return;
  }
  beginLevel(lv);
}

// —— 过关过场：约 3.3~3.5s 遮挡展示下一关标题 + 关卡预览 + 进度条，利用这段时间「收拾」上一关状态并等双方就绪 ——
// 时间线：斜切幕布合拢(.38s) → 卡片弹出、标题可读、进度条走完 → 幕布后初始化下一关（清理并重置全部瞬时状态）→
//        联机确认双方都已收到切关并完成初始化（最长等 TR_SYNC_TIMEOUT_MS 兜底）→ 幕布拉开(.38s)，此刻才恢复物理和同步。
const TR_EXIT_MS = 3040;           // 幕布后初始化下一关（联机此时只重建关卡，state 仍为 transit，不恢复物理/同步）
const TR_OPEN_MS = 400;            // 幕布拉开动画（.38s）+ 收尾余量
const TR_SYNC_TIMEOUT_MS = 1400;   // 联机等对端「已收到切关 + 下一关初始化完成」的最长兜底（超时照常进关，不卡死）
const tr = {
  active: false, next: 0, timers: [], world: null, def: null,
  inited: false, opened: false, needSync: false,
  peerAck: false, peerReady: false, gen: 0
};

const _trDomRefs = { box: null, title: null, no: null, sub: null, cv: null };
function trDom() {
  if (!_trDomRefs.box) {
    _trDomRefs.box = document.getElementById('transit');
    _trDomRefs.title = document.getElementById('trTitle');
    _trDomRefs.no = document.getElementById('trNo');
    _trDomRefs.sub = document.getElementById('trSub');
    _trDomRefs.cv = document.getElementById('trCv');
  }
  return _trDomRefs;
}

// 立刻收起过场（回主菜单 / 进选关 / 联机重连直接进关时兜底）
function transitCancel() {
  for (const t of tr.timers) clearTimeout(t);
  tr.timers.length = 0;
  const d = trDom();
  if (d.box) {
    d.box.classList.add('hidden');
    d.box.classList.remove('on', 'ela');
  }
  tr.active = false;
  tr.inited = false;
  tr.opened = false;
  tr.needSync = false;
  tr.peerAck = false;
  tr.peerReady = false;
  tr.gen++;
  mvpCancel();     // 兜底：取消过场时把 MVP 结算层一并收起
}

// —— 过场期间的状态「收拾」与联机就绪握手（自定义低频消息 'trsync'，服务端原样转发）——
// 进入过场时调用：清理上一关的绳子锚点/张力/弹性蓄力/临时约束、角色瞬时速度与拖拽、局部特效、
// 待发的跳跃/爬行边沿与同步节拍。state='transit' 后 update() 提前返回，高频 input/state 包自然停发。
function transitSettle() {
  Input.releaseAll();
  // 绳：完整复位（清锚点/张力/弹性蓄力 eDriver·eHold/路径/节点速度/拉扯与卡死标记），再显式清掉
  // 绕行锚点与路径缓存（上一关的临时约束不带到下一关；下一关会重新建一条新绳）
  if (rope && P1 && P2 && world) {
    rope.reset(P1, P2, world);
    rope._setAnchors([]);
    rope.path = null;
    rope.tension = 0;
    rope.tautNow = false;
    rope.pulling = false;
    rope.alarm = false;
    rope.eDriver = 0;
    rope.eHold = 0;
    rope.lastElasticF = 0;
    rope.setLead(-1, 0, 0);
    rope.netHard = false;
    rope.netLocalEnd = -1;
  }
  // 角色：瞬时速度 / 拖拽残留 / 起跳·落地标记清零（下一关会 reset 双方）
  if (P1 && P2) {
    for (const p of [P1, P2]) {
      p.vx = 0; p.vy = 0;
      p.dragged = false;
      p.dragX = 0; p.dragY = 0; p.dragForce = 700;
      p.jumped = false; p.justLanded = false; p.impact = 0;
      p.onRemoteHead = false; p.mantled = false; p.rescued = false;
      p._ropePrev = null; p._ropeFramePrev = null;
    }
  }
  // 局部特效 / 残影 / 表情 / 吃东西计时
  fxClear();
  flash = 0;
  shake = 0;
  // 高频同步：清掉待发边沿与节拍/签名（过场内不再发 INPUT/STATE，下一关就绪后从干净状态重新开始）
  netPendingJump = false;
  netPendingCrawl = false;
  netInputT = 0;
  netStateT = 0;
  netLastK = -1;
  netStateSig = '';
  netPeerWait = false;
  netPeerWaitT = 0;
  respawnHold = 0;
}

// 过场握手消息：ack=1「已收到切关，正在准备下一关」；ready=1「下一关已初始化完成，可以进关了」
function trSendSync(flags) {
  if (!(mode === 'duo' && Net.connected) || !tr.active) return;
  const m = { level: tr.next };
  if (flags && flags.ack) m.ack = 1;
  if (flags && flags.ready) m.ready = 1;
  Net.send('trsync', m);
}

// 对端在过场中掉线 / 断连：不用再等它就绪，直接按本地状态继续（避免白等超时）
function transitPeerGone() {
  if (!tr.active) return;
  tr.needSync = false;
  trTryOpen();
}

function trRoundRect(g, x, y, w, h, r) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  g.beginPath();
  g.moveTo(x + rr, y);
  g.lineTo(x + w - rr, y);
  g.quadraticCurveTo(x + w, y, x + w, y + rr);
  g.lineTo(x + w, y + h - rr);
  g.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  g.lineTo(x + rr, y + h);
  g.quadraticCurveTo(x, y + h, x, y + h - rr);
  g.lineTo(x, y + rr);
  g.quadraticCurveTo(x, y, x + rr, y);
  g.closePath();
}

// 用下一关自己的主题色 + 地形数据画一张迷你关卡预览：
// 天空渐变 / 远山剪影 / 平台与崖壁 / 闸门·机关板·触发平台 / 尖刺 / 木箱·怪兽 / 蛋糕 / 起点 / 终点旗
function drawTransitPreview() {
  const d = trDom();
  const cv = d.cv, w = tr.world, def = tr.def;
  if (!cv || !w || !def) return;
  const cw0 = cv.clientWidth || 220, ch0 = cv.clientHeight || 124;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const cw = Math.max(120, Math.round(cw0 * dpr)), ch = Math.max(70, Math.round(ch0 * dpr));
  if (cv.width !== cw || cv.height !== ch) { cv.width = cw; cv.height = ch; }
  const g = cv.getContext('2d');
  if (!g) return;
  const th = def.theme || {};
  const gr = th.ground || {};
  const sky = th.sky || ['#1b2444', '#2c3a66', '#463a6e'];
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalAlpha = 1;

  // 天空：下一关自己的主题配色，一眼看出要换场景
  const sg = g.createLinearGradient(0, 0, 0, ch);
  sg.addColorStop(0, sky[0]);
  sg.addColorStop(0.55, sky[1] || sky[0]);
  sg.addColorStop(1, sky[2] || sky[1] || sky[0]);
  g.fillStyle = sg;
  g.fillRect(0, 0, cw, ch);

  // 远山剪影（两层）
  const hills = th.hills || [];
  for (let li = 0; li < 2 && hills.length; li++) {
    g.globalAlpha = li === 0 ? 0.4 : 0.66;
    g.fillStyle = hills[Math.min(li, hills.length - 1)];
    g.beginPath();
    const base = ch * (0.62 + li * 0.13), amp = ch * (0.09 - li * 0.025), step = Math.max(4, cw / 26);
    g.moveTo(0, ch);
    for (let xx = 0; xx <= cw + step; xx += step) {
      const u = xx / cw;
      g.lineTo(xx, base - Math.abs(Math.sin(u * Math.PI * (2.3 + li * 1.2) + li * 1.5 + 0.4)) * amp);
    }
    g.lineTo(cw, ch);
    g.closePath();
    g.fill();
  }
  g.globalAlpha = 1;

  // 世界等比缩放到画布内
  const padX = cw * 0.06, padTop = ch * 0.13, padBot = ch * 0.085;
  const sc = Math.min((cw - padX * 2) / def.width, (ch - padTop - padBot) / def.height);
  const ox = (cw - def.width * sc) / 2, oy = ch - padBot - def.height * sc;
  const X = (v) => ox + v * sc, Y = (v) => oy + v * sc;
  const P = (v, m) => Math.max(m || 1, v * sc);

  // 夯实崖壁（陆地一直延伸到预览底边）
  g.fillStyle = gr.cliff || 'rgba(10,14,28,.7)';
  for (const c of w.cliffs) g.fillRect(X(c.x), Y(c.y), P(c.w), ch - Y(c.y));
  // 陆地 / 浮空平台 / 可爬墙
  for (const s of w.solids) {
    const x = X(s.x), y = Y(s.y), ww = P(s.w, 1.5), hh = P(s.h, 1.5);
    const wall = s.tag === 'wall';
    trRoundRect(g, x, y, ww, hh, Math.min(3 * dpr, hh * 0.42));
    g.fillStyle = wall ? '#6a5aa8' : (gr.body || '#2d2440');
    g.fill();
    const th2 = Math.min(hh, Math.max(2.2 * dpr, hh * 0.36));
    trRoundRect(g, x, y, ww, th2, Math.min(2.4 * dpr, th2 * 0.46));
    g.fillStyle = wall ? '#cbb9ff' : (gr.edge || gr.top || '#8ad98a');
    g.fill();
  }
  // 机关：闸门（橙框）/ 触发平台（薄荷绿虚线框）/ 机关板（青条）
  for (const gt of w.gates) {
    const gx = X(gt.x), gy = Y(gt.y), gw = P(gt.w, 2), gh = P(gt.h, 2);
    g.fillStyle = 'rgba(255,150,90,.32)';
    g.fillRect(gx, gy, gw, gh);
    g.strokeStyle = 'rgba(255,170,110,.95)';
    g.lineWidth = Math.max(1, 1.1 * dpr);
    g.strokeRect(gx, gy, gw, gh);
  }
  for (const lt of w.lifts) {
    const lx = X(lt.x), ly = Y(lt.y), lw = P(lt.w, 2), lh = P(lt.h, 2);
    g.fillStyle = 'rgba(143,227,182,.22)';
    g.fillRect(lx, ly, lw, lh);
    g.strokeStyle = 'rgba(143,227,182,.95)';
    g.lineWidth = Math.max(1, 1.1 * dpr);
    g.setLineDash([3 * dpr, 2.2 * dpr]);
    g.strokeRect(lx, ly, lw, lh);
    g.setLineDash([]);
  }
  for (const pl of w.plates) {
    g.fillStyle = '#7ee3ff';
    g.fillRect(X(pl.x), Y(pl.y) - 2 * dpr, P(pl.w, 3), 2.4 * dpr);
  }
  // 尖刺（红色小三角）
  g.fillStyle = '#ff7a7a';
  for (const sp of w.spikes) {
    const n = Math.max(2, Math.round(sp.w / 9));
    const sw = (sp.w / n) * sc;
    const bx = X(sp.x), by = Y(sp.y + sp.h), hgt = Math.max(3 * dpr, P(sp.h, 3));
    for (let k = 0; k < n; k++) {
      const x0 = bx + k * sw;
      g.beginPath();
      g.moveTo(x0, by);
      g.lineTo(x0 + sw * 0.5, by - hgt);
      g.lineTo(x0 + sw, by);
      g.closePath();
      g.fill();
    }
  }
  // 木箱 / 怪兽
  g.fillStyle = '#d08a4a';
  for (const cr of (def.crates || [])) {
    const s2 = 4.6 * dpr;
    g.fillRect(X(cr[0]) - s2 / 2, Y(cr[1]) - s2, s2, s2);
  }
  g.fillStyle = '#c496ff';
  for (const mo of (def.monsters || [])) {
    g.beginPath();
    g.arc(X(mo.x), Y(mo.y) - 3 * dpr, 2.7 * dpr, 0, Math.PI * 2);
    g.fill();
  }
  // 蛋糕（金色小圆点 + 光晕）
  g.save();
  g.shadowColor = 'rgba(255,214,120,.95)';
  g.shadowBlur = 6 * dpr;
  g.fillStyle = '#ffe28c';
  for (const c of w.cakes) {
    g.beginPath();
    g.arc(X(c.x), Y(c.y) - 4 * dpr, 2.5 * dpr, 0, Math.PI * 2);
    g.fill();
  }
  g.restore();
  // 起点：两个小圆点（小狐橙 / 小蛙绿）
  const spw = def.spawn || [];
  const spCol = ['#ffb066', '#8fe3b6'];
  g.lineWidth = 1.2 * dpr;
  g.strokeStyle = 'rgba(10,12,20,.8)';
  for (let k = 0; k < spw.length && k < 2; k++) {
    g.fillStyle = spCol[k];
    g.beginPath();
    g.arc(X(spw[k][0] + 5), Y(spw[k][1] + 12), 2.7 * dpr, 0, Math.PI * 2);
    g.fill();
    g.stroke();
  }
  // 终点：金色小旗（旗杆 + 三角旗面 + 光晕）
  const gl = w.goal;
  const gx = X(gl.x + gl.w * 0.5), gb = Y(gl.y + gl.h), gt2 = Math.max(ch * 0.05, Y(gl.y) - 2 * dpr);
  g.save();
  g.strokeStyle = '#fff3cf';
  g.lineWidth = Math.max(1.4 * dpr, 1.5);
  g.lineCap = 'round';
  g.beginPath();
  g.moveTo(gx, gb);
  g.lineTo(gx, gt2);
  g.stroke();
  g.fillStyle = '#ffd479';
  g.shadowColor = 'rgba(255,212,121,.9)';
  g.shadowBlur = 7 * dpr;
  g.beginPath();
  g.moveTo(gx, gt2);
  g.lineTo(gx + 9 * dpr, gt2 + 3.2 * dpr);
  g.lineTo(gx, gt2 + 6.4 * dpr);
  g.closePath();
  g.fill();
  g.restore();
}

// 开始过场：next = 目标关卡下标（必须真实存在；最后一关之后按结算页处理，绝不跳去不存在的下一关）；
// opts.syncNet = 本端主动点「下一关」（联机时立刻通知队友同步播过场）；
// opts.fromNet = 由队友的 LEVEL 消息触发（不再回发 LEVEL，改回 trsync ack 确认已收到切关）
function startLevelTransit(next, opts) {
  opts = opts || {};
  next = Math.floor(Number(next));
  if (!Number.isFinite(next) || next < 0 || next >= LEVELS.length) return false;   // 没有下一关（最后一关已通关）：直接忽略，按结算处理
  if (tr.active) return false;                     // 过场进行中：连点 / 联机回声一律忽略
  mvpHide();                                       // 兜底：进入过场前收起 MVP 结算层
  mvpPending = -1;
  const def = LEVELS[next];
  if (!def) return false;
  const d = trDom();
  if (!d.box) { beginLevel(next); return true; }   // 容错：没有过场 DOM 时退回直接进关
  tr.active = true;
  tr.gen++;
  tr.next = next;
  tr.def = def;
  tr.world = new World(def);
  tr.inited = false;
  tr.opened = false;
  tr.peerAck = false;
  tr.peerReady = false;
  const online = mode === 'duo' && Net.connected && Net.peers >= 2 && !netApplyingLevel;
  tr.needSync = online;
  state = 'transit';
  transitSettle();                                 // 收起上一关的绳/速度/特效/待发同步（两端各自清自己的）
  controlsEl.classList.remove('playing');
  showSysbar(false);
  hideChat();
  bannerHide();
  // 联机：点「下一关」的一刻就把 LEVEL 发出去（服务端同步记录当前关卡 ID，队友同时开始过场）；
  // 收到 LEVEL 的一方立刻回 trsync ack：告诉发起方「已收到切关状态，正在准备下一关」
  if (online) {
    if (opts.syncNet && !opts.fromNet) {
      ruleSend();
      if (Net.send(Net.MSG.LEVEL, { index: next }) === false) tr.needSync = false;   // 没发出去就不空等对端
    } else if (opts.fromNet) {
      trSendSync({ ack: true });
    } else {
      tr.needSync = false;
    }
  }
  Sfx.uiOpen();
  if (d.title) d.title.textContent = shortLevelName(def.name);
  if (d.no) d.no.textContent = '第 ' + (next + 1) + ' / ' + LEVELS.length + ' 关';
  if (d.sub) d.sub.textContent = (elasticMode ? '弹性绳模式' : '普通绳模式') + ' · ' + (mode === 'duo' ? '双人模式' : '单人模式');
  d.box.classList.remove('hidden', 'on');
  d.box.classList.toggle('ela', !!elasticMode);
  drawTransitPreview();                            // 先画好预览（卡片已参与布局，可量到画布尺寸）
  void d.box.offsetWidth;                          // 强制回流，保证每次过场动画都从头播放
  d.box.classList.add('on');
  const g = tr.gen;
  tr.timers.push(setTimeout(() => {
    if (!tr.active || tr.gen !== g) return;
    // 幕布后初始化下一关：世界/角色/绳/计分/远端缓冲全部重置；此时 state 仍是 transit，物理与高频包保持暂停
    trEnterNext();
  }, TR_EXIT_MS));
  return true;
}

// 幕布后初始化下一关（netLevelHold：beginLevel 只重建关卡，不切 state='play'，不恢复物理/同步）
function trEnterNext() {
  if (!tr.active || tr.inited || tr.opened) return;
  const g = tr.gen;
  netApplyingLevel = true;
  netLevelHold = true;
  try {
    beginLevel(tr.next);
  } finally {
    netLevelHold = false;
    netApplyingLevel = false;
  }
  if (!tr.active || tr.gen !== g) return;
  trMarkInited();
}

// 本地下一关初始化完成：联机时向对方发 ready，等对端也 ready（两端都已完成初始化）再拉开幕布；
// 对端不在 / 已掉线 / 超时兜底时照常进关，绝不卡死。
function trMarkInited() {
  if (!tr.active || tr.inited) return;
  tr.inited = true;
  const g = tr.gen;
  if (tr.needSync) {
    if (mode === 'duo' && Net.connected && Net.peers >= 2) trSendSync({ ready: true });
    else tr.needSync = false;
  }
  trTryOpen();
  if (tr.active && tr.gen === g && tr.inited && !tr.opened) {
    tr.timers.push(setTimeout(() => {
      if (!tr.active || tr.gen !== g || tr.opened) return;
      tr.needSync = false;                         // 超时兜底：不再等对方，本地照常恢复（不卡死）
      trOpenNext();
    }, TR_SYNC_TIMEOUT_MS));
  }
}

// 双方都确认完成初始化才开门：本端已在过场中 = 已收到切关；
// 对端 ready = 对端已收到切关并完成下一关初始化（ack 只作确认记录：发起方发起切关/被动方收到 LEVEL 即已确认）
function trTryOpen() {
  if (!tr.active || !tr.inited || tr.opened) return;
  if (tr.needSync && !tr.peerReady) return;
  trOpenNext();
}

// 拉开幕布并恢复物理/同步：此刻两端都已完成下一关初始化，才切回 state='play'
function trOpenNext() {
  if (!tr.active || !tr.inited || tr.opened) return;
  tr.opened = true;
  tr.needSync = false;
  const g = tr.gen;
  Input.releaseAll();                              // 过场里按住的键/摇杆不带进下一关
  activatePlayUi();                                // state='play' + HUD/计分牌/提示恢复 → 物理与高频同步恢复
  const d = trDom();
  if (d.box) d.box.classList.remove('on');         // 幕布拉开：新关卡已就位，平滑露出
  tr.timers.push(setTimeout(() => {
    if (!tr.active || tr.gen !== g) return;
    if (d.box) d.box.classList.add('hidden');
    tr.timers.length = 0;
    tr.active = false;
    tr.inited = false;
    tr.opened = false;
    tr.needSync = false;
    tr.peerAck = false;
    tr.peerReady = false;
  }, TR_OPEN_MS));
}

// 对端过场握手：ack = 已收到切关；ready = 下一关已初始化完成
function netTrSync(m) {
  if (mode !== 'duo' || !Net.connected || !m) return;
  const lv = Number(m.level);
  if (!(lv >= 0) || lv !== tr.next) return;
  if (!tr.active) return;
  if (m.ack) tr.peerAck = true;
  if (m.ready) tr.peerReady = true;
  trTryOpen();
}

// —— 局内系统按钮（返回 / 复位）与联机聊天占位 ——
// on=false 时把「局内 HUD」（工具栏 / 小地图 / 顶部关名 / 提示条）一起收起来
function showSysbar(on) {
  const bar = document.getElementById('sysbar');
  if (bar) bar.classList.toggle('hidden', !on);
  for (const id of ['topbar', 'minimap', 'tip', 'scorebox']) {
    const e2 = document.getElementById(id);
    if (e2) e2.classList.toggle('hidden', !on);
  }
  if (!on) {
    const clog = document.getElementById('chatlog');
    if (clog) clog.classList.add('hidden');
    closeMicConfirm();
  }
  scoreLayoutDirty = true;      // 计分牌显隐变化：下一次 renderScore 重测位置/高度
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

// 右上角「表情 / 文字」两个入口的激活态（两者互斥，永远不会同时亮）
function paintChatBtns() {
  if (!document.querySelector) return;
  const eb = document.getElementById('emopanel');
  const cb = document.getElementById('chatbar');
  const emoOn = !!(eb && !eb.classList.contains('hidden'));
  const txtOn = !!(cb && !cb.classList.contains('hidden'));
  const be = document.querySelector('#sysbar [data-chat="emoji"]');
  const bt = document.querySelector('#sysbar [data-chat="text"]');
  if (be) be.classList.toggle('on', emoOn);
  if (bt) bt.classList.toggle('on', txtOn);
}

function hideEmoji() {
  const p = document.getElementById('emopanel');
  if (p) p.classList.add('hidden');
  paintChatBtns();
}

function hideChat() {
  const bar = document.getElementById('chatbar');
  if (bar) bar.classList.add('hidden');
  const inp = document.getElementById('chatInput');
  if (inp) { inp.value = ''; if (inp.blur) inp.blur(); }
  hideEmoji();
  paintChatBtns();
}

// 文字聊天：只有这条路会聚焦输入框、弹出键盘；面板里只有 输入框 / 发送 / 收起
// 单人模式也能用（纯本地显示，不走服务端）
function openChat() {
  hideEmoji();                          // 文字和表情互斥，永远只出现一个
  const bar = document.getElementById('chatbar');
  const inp = document.getElementById('chatInput');
  if (!bar) return;
  bar.classList.remove('hidden');
  paintChatBtns();
  if (inp) {
    inp.value = '';
    setTimeout(() => { try { inp.focus(); } catch (_) { /* 忽略 */ } }, 30);
  }
}

// 表情面板：先收起文字条并让输入框失焦（键盘自动收起），再弹出表情，
// 点表情是即时发送并立刻自动收起，不会再唤起输入法
function openEmoji() {
  const bar = document.getElementById('chatbar');
  const inp = document.getElementById('chatInput');
  if (bar) bar.classList.add('hidden');
  if (inp) { inp.value = ''; if (inp.blur) inp.blur(); }
  const p = document.getElementById('emopanel');
  if (!p) return;
  p.classList.remove('hidden');
  paintChatBtns();
}

// —— 联机聊天区：本地回显 + 对方消息，双方都渲染到同一个列表 ——
function pushChat(from, name, text) {
  chatLog.push({ from, name, text, t: Date.now() });
  if (chatLog.length > 30) chatLog.shift();
  renderChat();
}

let _chatBoxEl = null;
let _chatLastHtml = '';
let _chatLastHidden = null;
function renderChat() {
  if (!_chatBoxEl) _chatBoxEl = document.getElementById('chatlog');
  const box = _chatBoxEl;
  if (!box) return;
  const show = state === 'play' && mode === 'duo';   // 聊天/表情只在双人联机时显示，单机保持界面清爽
  if (!show || chatLog.length === 0) {
    if (_chatLastHidden !== true) {
      box.classList.add('hidden');
      if (_chatLastHtml) { box.innerHTML = ''; _chatLastHtml = ''; }
      _chatLastHidden = true;
    }
    return;
  }
  const now = Date.now();
  // 只取 16 秒内最近 5 条（手动倒序循环，不新建 filter/slice/map 临时数组）
  let html = '';
  let n = 0;
  for (let i = chatLog.length - 1; i >= 0 && n < 5; i--) {
    const m = chatLog[i];
    if (now - m.t >= 16000) continue;
    html = '<div class="msg ' + m.from + '">' +
      (m.name ? '<b>' + m.name + '</b>' : '') +
      '<span>' + m.text + '</span></div>' + html;
    n++;
  }
  const hidden = n === 0;
  if (_chatLastHidden !== hidden) { box.classList.toggle('hidden', hidden); _chatLastHidden = hidden; }
  if (html !== _chatLastHtml) { box.innerHTML = html; _chatLastHtml = html; }
}

// 文字聊天：本机立即显示（本地预测），双人联机时同时发给服务端转发给队友；
// 单人模式纯本地，不走服务端
function sendChat() {
  const inp = document.getElementById('chatInput');
  const raw = ((inp && inp.value) || '').trim().slice(0, 40);
  if (inp) inp.value = '';
  hideChat();
  if (!raw) return;
  pushChat('me', '你', escapeHtml(raw));
  if (mode === 'duo') {
    const sent = Net.send(Net.MSG.CHAT, { mid: nextMid(), text: raw });
    if (!sent && !chatHinted) {
      chatHinted = true;
      pushChat('sys', '', '对方不在房间里，这条消息只显示在你这边');
    }
  }
  Sfx.uiTick();
}

// —— 语音开关状态：顶部大提示 + 按钮高亮 ——
function voiceToast(text, good) {
  const t = document.getElementById('voicetoast');
  if (!t) return;
  t.textContent = text;
  t.classList.remove('hidden');
  t.classList.toggle('good', !!good);
  voiceToastT = 1.8;
}

function paintVoice() {
  const v = (typeof Voice !== 'undefined') ? Voice.state : null;
  const mic = document.querySelector ? document.querySelector('[data-chat="mic"]') : null;
  if (mic) {
    mic.classList.toggle('on', micOn);
    const inCh = v && v.joined ? '已在语音频道' : '尚未接入语音';
    mic.title = micOn ? '麦克风已开启（点击关闭）· ' + inCh : '麦克风已关闭（点击开启，需确认）· ' + inCh;
  }
  const spk = document.querySelector ? document.querySelector('[data-chat="spk"]') : null;
  if (spk) {
    // 图标按钮：只切状态类，不去改文字内容（否则会把 SVG 图标覆盖掉）
    spk.classList.toggle('on', spkOn);
    spk.classList.toggle('live', !!(v && v.peers > 0));
    spk.title = spkOn ? '正在收听队友语音（点击关闭）' : '已关闭收听（点击开启）';
  }
}

function openMicConfirm() {
  const d = document.getElementById('confirm');
  if (d) d.classList.remove('hidden');
}
function closeMicConfirm() {
  const d = document.getElementById('confirm');
  if (d) d.classList.add('hidden');
}

function setMic(on) {
  micOn = !!on;
  paintVoice();
  if (!micOn) {
    Voice.setMic(false);
    voiceToast('麦克风已关闭', false);
    return;
  }
  voiceToast('正在接入语音频道…', true);
  Promise.resolve(Voice.setMic(true)).then((ok) => {
    micOn = !!ok;
    paintVoice();
    if (micOn) {
      voiceToast('麦克风已开启 · 队友能听到你', true);
    } else {
      const e = Voice.error;
      const inCh = Voice.joined ? '语音频道已接入，' : '';
      const txt = e === 'mic_blocked' ? inCh + '但麦克风不可用（需允许麦克风权限）'
        : (e === 'offline' ? '网络未连接，语音不可用'
        : inCh + '麦克风开启失败（' + (e || '未知错误') + '）');
      voiceToast(txt, false);
    }
  });
}

// 听队友：直接开关，不需要确认；只在双人局里有效
function setHear(on) {
  spkOn = !!on;
  Net.send(Net.MSG.VOICE, { from: Net.role, hear: spkOn });
  Voice.setHear(spkOn);
  paintVoice();
  voiceToast(spkOn ? '收听已开启 · 能听到队友' : '收听已关闭 · 听不到队友', spkOn);
}

// 复位：回到本关最近的复活点，清掉卡死状态（已吃蛋糕保留）
// 联机时与死亡自动复活走同一条路径：同样切新生代、清旧同步缓冲并通知队友一起复位
function softReset() {
  if (state !== 'play') return;
  manualRespawn();
  tipDir.event('respawn');
  Sfx.uiOpen();
}

// 手动复位 / KeyR 的统一入口：本地完整清理（respawn）+ 联机广播（对端收到后同样完整清理并回 ack）
function manualRespawn() {
  const online = mode === 'duo' && Net.connected;
  if (online) {
    netEpoch = (netEpoch + 1) & 3;
    netPeerEpoch = (netPeerEpochSeen + 1) & 3;   // 对端收到 RESPAWN 后也会切到这一代
  }
  respawn();
  if (online) Net.send(Net.MSG.RESPAWN, { reason: 'reset', epoch: netEpoch });
}

function centerX() { return (P1.cx + P2.cx) / 2; }
function centerY() { return (P1.cy + P2.cy) / 2; }

// 地面材质：普通地面按关卡主题，薄平台算木头（脚步音效据此变化）
let groundDefault = 'grass';
let stepT = [0, 0];
let prevCrawl = [false, false];
let climbT = [0, 0];
let prevClimb = [false, false];
let prevSquash = [false, false];   // 上一帧是否正被踩，用于「刚被踩到」时发音效
let stompCd = 0;                   // 踩踏音效全局冷却：两端/两人同时被踩也只响一声

// —— 轻量动作特效：起跳/落地小尘土、小冲击环、空中残影（克制不花哨） ——
const fxParts = [];              // 尘土粒子
const fxRings = [];              // 落地/弹跳的小冲击环
const fxPrevGround = [false, false];
const fxPrevVy = [0, 0];

function dustColor() {
  const th = world && world.def && world.def.theme;
  const g = th && th.ground;
  const base = (g && (g.edge || g.top)) || '#f2efe6';
  // 近白地面（雪地等）改用淡蓝灰尘土；其余主题把地面色往白提亮一半，落地时看得见又不突兀
  const m = /^#([0-9a-f]{6})$/i.exec(base);
  if (!m) return base;
  const n = parseInt(m[1], 16);
  const r = (n >> 16) & 255, gg = (n >> 8) & 255, b = n & 255;
  const lum = 0.299 * r + 0.587 * gg + 0.114 * b;
  if (lum > 215) return 'rgb(186,200,220)';
  const mix = (c) => Math.round(c + (255 - c) * 0.5);
  return 'rgb(' + mix(r) + ',' + mix(gg) + ',' + mix(b) + ')';
}

// 换关 / 复活时清干净残留特效、残影与表情状态
function fxClear() {
  fxParts.length = 0;
  fxRings.length = 0;
  fxPrevGround[0] = fxPrevGround[1] = false;
  fxPrevVy[0] = fxPrevVy[1] = 0;
  for (const p of [P1, P2]) {
    p._trail = [];
    p.takeoffT = 0;
    p.exprFear = 0;
    p.exprStrain = 0;
    p.eatT = 0;
    p.eatDur = 0;
  }
}

function fxDustSpawn(x, y, o) {
  const col = o.col || dustColor();
  const n = Math.max(1, Math.min(10, o.n | 0));
  const side = o.side || 0;      // > 0：粒子从身体两侧（轮廓外）冒出，不被角色挡住
  for (let i = 0; i < n && fxParts.length < 56; i++) {
    const dir = (i % 2 === 0 ? -1 : 1) * (0.55 + Math.random() * 0.45);
    const off = side > 0
      ? dir * (side + Math.random() * (o.jx || 6) * 0.6) + (Math.random() - 0.5) * 2
      : (Math.random() - 0.5) * (o.jx || 6);
    fxParts.push({
      x: x + off,
      y: y - 0.6 - Math.random() * 1.2,
      vx: dir * (o.spread || 22),
      vy: -(o.up || 12) * (0.45 + Math.random() * 0.75),
      r0: (o.r || 1) * (0.72 + Math.random() * 0.5),
      r1: (o.r || 1) * (1.55 + Math.random() * 0.7),
      life: 0,
      max: 0.24 + Math.random() * 0.15,
      col
    });
  }
}

function fxRingSpawn(x, y, big) {
  fxRings.push({
    x, y: y + 0.4, life: 0,
    max: big ? 0.28 : 0.22,
    r0: big ? 8 : 6,
    r1: big ? 24 : 17,
    col: dustColor()
  });
  if (fxRings.length > 10) fxRings.shift();
}

// 每帧驱动：粒子飘散、起跳/落地事件挂特效、残影轨迹采样
function updateFx(dt) {
  for (let i = fxParts.length - 1; i >= 0; i--) {
    const d = fxParts[i];
    d.life += dt;
    if (d.life >= d.max) { fxParts.splice(i, 1); continue; }
    d.x += d.vx * dt;
    d.y += d.vy * dt;
    const drag = Math.max(0, 1 - 4.6 * dt);
    d.vx *= drag;
    d.vy = d.vy * drag + 10 * dt;
  }
  for (let i = fxRings.length - 1; i >= 0; i--) {
    fxRings[i].life += dt;
    if (fxRings[i].life >= fxRings[i].max) fxRings.splice(i, 1);
  }

  for (let i = 0; i < 2; i++) {
    const p = i ? P2 : P1;
    const remoteByNet = netOnline() && p.remote;
    const groundNow = !!(p.onGround && !p.falling);
    const prevGround = fxPrevGround[i];
    const prevVy = fxPrevVy[i];

    // 起跳拉伸计时衰减（远端角色不跑 Player.update，landT 也在这里衰减）
    if (p.takeoffT > 0) p.takeoffT = Math.max(0, p.takeoffT - dt);
    if (remoteByNet && p.landT > 0) p.landT = Math.max(0, p.landT - dt);

    // 起跳：脚底冒几粒小尘（本地用 jumped 标记；远端用「离地 + 向上速度」边沿检测，或离散事件 evt 立即触发）
    const evtJump = remoteByNet && !!p._evtJump;
    if (evtJump) p._evtJump = false;
    const tookOff = p.jumped || evtJump || (remoteByNet && prevGround && !groundNow && !p.falling && p.vy < -140);
    if (tookOff && !p.falling) {
      // 远端的「快照边沿」与「evt」可能是同一次起跳（同帧/相邻帧各命中一次）：120ms 冷却只播一次
      const dup = remoteByNet && !p.jumped && time - (p._jumpFxAt == null ? -1 : p._jumpFxAt) <= 0.12;
      if (!dup) {
        p._jumpFxAt = time;
        if (!p.jumped) p.takeoffT = 0.14;
        fxDustSpawn(p.x + p.w / 2, p.y + p.h, { n: 4, spread: 22, up: 13, r: 1.0, jx: 7 });
        if (remoteByNet) Sfx.jump();       // 队友起跳也能立刻听到（离散事件到达即响，不等快照）
      }
    }

    // 落地：按冲击大小冒一小簇尘土 + 克制的小冲击环（远端同样按着地边沿 / evt 立即补上）
    const evtLandHit = remoteByNet && !!p._evtLand;
    if (evtLandHit) p._evtLand = false;
    const landed = p.justLanded || evtLandHit || (remoteByNet && !prevGround && groundNow && !p.falling);
    if (landed) {
      const dup = remoteByNet && !p.justLanded && time - (p._landFxAt == null ? -1 : p._landFxAt) <= 0.12;
      if (!dup) {
        p._landFxAt = time;
        const k = p.justLanded
          ? Math.max(0.18, Math.min(1, p.impact || 0.3))
          : (evtLandHit ? Math.max(0.2, Math.min(0.62, p._evtLandImp || 0.3)) : Math.max(0.2, Math.min(0.62, prevVy / 620)));
        const fy = p.y + p.h;
        fxDustSpawn(p.x + p.w / 2, fy, {
          n: 4 + Math.round(k * 4), spread: 46 + 26 * k, up: 15 + 12 * k, r: 1.15 + 0.4 * k, jx: 10, side: 2.5
        });
        if (k > 0.32) fxRingSpawn(p.x + p.w / 2, fy, k > 0.62);
        if (remoteByNet) p.landT = Math.max(p.landT || 0, 0.14 * (0.55 + 0.45 * k));
      }
    }

    // 残影：空中高速移动（起跳/踩怪弹跳/快速下落）时记录最近 ~0.12s 的轨迹
    const tr = p._trail || (p._trail = []);
    for (let j = tr.length - 1; j >= 0; j--) {
      tr[j].age += dt;
      if (tr[j].age > 0.12) tr.splice(j, 1);
    }
    const fast = !p.onGround && !p.falling &&
      (Math.abs(p.vy) > 150 || Math.abs(p.vx) > 90 || (p.bounceT || 0) > 0);
    if (fast) {
      const last = tr[tr.length - 1];
      if (!last || Math.abs(p.x - last.x) + Math.abs(p.y - last.y) > 0.9 || last.age >= dt * 0.9) {
        tr.push({ x: p.x, y: p.y, age: 0 });
        if (tr.length > 8) tr.shift();
      }
    } else if (tr.length) {
      tr.length = 0;
    }

    fxPrevGround[i] = groundNow;
    fxPrevVy[i] = p.vy || 0;
  }
}

// —— 表情导演：按处境给每只角色算「惊恐/慌张（fear）」与「用力/咬牙（strain）」强度，平滑后交给 Render.face ——
// 覆盖：坠落 / 被吊在坑里、贴崖自救、贴墙攀爬、同伴坠落时岸上被拽、弹性绳被猛拽/带动、被踩扁、站在危险线边
function updateMoods(dt) {
  if (!rope) return;
  const danger = world ? world.dangerY : 0;
  const taut = !!rope.tautNow;
  const tension = Math.max(0, Math.min(1, rope.tension || 0));
  for (let i = 0; i < 2; i++) {
    const p = i ? P2 : P1;
    const o = i ? P1 : P2;
    let fear = 0;
    let strain = 0;
    const feet = p.y + p.h;
    const ground = !!(p.onGround && !p.falling);
    const nearPit = !!world && feet > danger - 22;

    if (p.falling) {
      if (p.cling || p.climbingWall) {
        // 贴崖自救：咬牙往上爬，心里还怕着
        strain = 0.95;
        fear = 0.35 + (rope.slipped ? 0.35 : 0);
      } else {
        // 坠落 / 被绳子吊在坑里：越掉越慌
        fear = 0.82 + 0.18 * Math.min(1, (p.fallT || 0) / 0.8);
        strain = 0.15;
        if (rope.slipped) fear = 1;
      }
    } else if (p.climbingWall) {
      // 贴墙攀爬：用力
      strain = 0.62;
    } else if (!p.onGround) {
      // 腾空：贴着危险线 / 绳子绷得很紧被吊着拽着 → 紧张
      if (nearPit) fear = Math.max(fear, 0.6 + (feet > danger - 10 ? 0.22 : 0));
      if (taut && tension > 0.5 && p.vy > -120) {
        fear = Math.max(fear, 0.42 + 0.4 * tension);
      }
    } else {
      // 站在地上：同伴坠落、绳子绷紧拽着自己 → 咬牙发力
      if (o.falling && taut) strain = Math.max(strain, 0.85);
      if (nearPit) fear = Math.max(fear, 0.3);
    }

    // 弹性绳强弹性段：带动者咬牙发力（腾空时也慌），被带动者被猛拽 → 慌张
    if (rope.elastic && rope.lastElasticF > 0) {
      const fk = Math.max(0, Math.min(1, rope.lastElasticF / (rope.eFmax || 1)));
      if (fk > 0.08) {
        const kk = Math.min(1, (fk - 0.08) / 0.8);
        if (rope.eDriver === i + 1) {
          strain = Math.max(strain, 0.25 + 0.75 * kk);
          if (!ground) fear = Math.max(fear, 0.15 + 0.35 * kk);
        } else {
          fear = Math.max(fear, 0.25 + 0.75 * kk);
          strain = Math.max(strain, 0.12 + 0.3 * kk);
        }
      }
    }

    // 被踩扁：挤眼咬牙
    if ((p.squashVis || 0) > 0.45) strain = Math.max(strain, 0.9);

    // 快速上来、慢慢回落（糟糕状态立刻有反应，脱离危险后自然放松）
    const curF = p.exprFear || 0;
    const curS = p.exprStrain || 0;
    p.exprFear = curF + (fear - curF) * Math.min(1, (fear > curF ? 14 : 4.5) * dt);
    p.exprStrain = curS + (strain - curS) * Math.min(1, (strain > curS ? 14 : 4.5) * dt);
    if (p.exprFear < 0.02) p.exprFear = 0;
    if (p.exprStrain < 0.02) p.exprStrain = 0;
  }
}

function groundMaterialOf(level) {
  const th = level && level.theme;
  if (th === THEMES.snow) return 'snow';
  if (th === THEMES.cave || th === THEMES.night) return 'stone';
  return 'grass';
}

function groundKind(p) {
  const feet = p.y + p.h;
  for (const s of world.solids) {
    if (Math.abs(feet - s.y) > 2.5) continue;
    if (p.cx < s.x || p.cx > s.x + s.w) continue;
    return s.h <= 16 ? 'wood' : groundDefault;
  }
  return groundDefault;
}

// 镜头纵向焦点：用「最近站立的地面高度」，跳跃/下落时镜头不会跟着上下抽动
function camFocusY() {
  const a = P1.falling ? P1.cy : (P1.groundY || P1.y + P1.h);
  const b = P2.falling ? P2.cy : (P2.groundY || P2.y + P2.h);
  return (a + b) / 2 - 8;
}

function clampCam() {
  if (!world) return;
  cam.x = Math.max(0, Math.min(Math.max(0, world.width - view.w), cam.x));
  const extra = 120;
  cam.y = Math.max(0, Math.min(Math.max(0, world.height - view.h) + extra, cam.y));
}

function respawn() {
  // 复活时收起小地图查看态，镜头马上回到角色身上
  mmPan = null;
  mmFree = false;
  mmReturnT = 0;
  const nowT = Date.now();
  recentDeaths = recentDeaths.filter((t) => nowT - t < 6000);
  const loop = recentDeaths.length >= 2;     // 6 秒内连死：判定为死循环风险
  // 兜底：出生点整体轻微偏移到安全位置，避免一复活就再被同一个尖刺判死
  const offsets = loop ? (Math.random() < 0.5 ? -18 : 18) : 0;
  const spawn = offsets
    ? respawnPts.map((p) => safeSpawnPoint(p[0] + offsets, p[1]))
    : respawnPts;
  P1.reset(spawn[0][0], spawn[0][1]);
  P2.reset(spawn[1][0], spawn[1][1]);
  // 复活无敌：免疫尖刺/陷阱/怪兽与死亡判定，只做半透明闪烁
  P1.invuln = INVULN_T + (loop ? 0.6 : 0);
  P2.invuln = INVULN_T + (loop ? 0.6 : 0);
  P1.squashVis = 0;
  P2.squashVis = 0;
  fxClear();
  // 复活后重新判定终点，避免残留的通关标记
  P1.arrived = false;
  P2.arrived = false;
  // 木箱全部回到原位（手里拿着的也放回，机关板随之复位），避免把关键箱子弄丢卡关
  for (const cr of crates) cr.reset();
  scoreTransientReset();     // 计分：复位只清「坠落时刻/拖拽记录/木箱经手人」，本局累计分数不清
  // 怪兽回到巡逻起点、眩晕清零，避免复活瞬间又被晕着的怪兽卡住
  for (const m of monsters) m.reset();
  if (world && world.syncGates) {
    world.syncGates(crates, PLAYERS_PAIR);
    // 复位时机关/平台直接被重置：同步缓存，避免下一帧误判为「刚变化」而补播声音/计分
    for (const g of world.gates) g._wasOpen = g.open;
    for (const l of world.lifts) l._wasActive = l.active;
  }
  // —— 死亡自动复活 / 手动复位 / 重连 共用这一套完整清理（问题 2）——
  // 绳：清空张力/弹性蓄力/伸长量/eDriver/eHold/节点速度/旧锚点/拉扯约束，按复活点重新落链
  rope.reset(P1, P2, world);
  // 角色/输入残留的瞬时状态：输入边沿、爬行/攀爬/脚步/踩踏计时、动画相位，与「刚进关」完全一致
  netPendingJump = false;
  netPendingCrawl = false;
  netStateT = 0;
  netStateSig = '';
  netLastK = -1;
  resetNetEvt();
  prevCrawl[0] = prevCrawl[1] = false;
  climbT[0] = climbT[1] = 0;
  prevClimb[0] = prevClimb[1] = false;
  prevSquash[0] = prevSquash[1] = false;
  stompCd = 0;
  stepT[0] = stepT[1] = 0;
  // 复活冻结一小帧：等双方都回到复活点（联机等对端新生代快照 / ack，带超时兜底）后再启用绳物理，
  // 禁止把死亡瞬间的绳张力/冲量加到新角色身上
  respawnHold = RESPAWN_HOLD_T;
  netPeerWait = false;
  netPeerWaitT = 0;
  // 联机：清掉远端状态缓冲与对齐标记，下一包快照直接对准复活点，不会被旧位置拉回去；
  // 并且只接受对端「新生代」的状态包（旧代在途包全部作废）
  const online = mode === 'duo' && Net.connected;
  Net.clearState();
  Net.setExpectEpoch(1 - (Net.role & 1), online ? netPeerEpoch : -1);
  P1.__netReady = false;
  P2.__netReady = false;
  if (online && netPeerEpoch >= 0) { netPeerWait = true; netPeerWaitT = NET_PEER_WAIT_T; }
  flash = 0.22;
  shake = 1.6;
  updateHud();
}

function fail(reason) {
  deaths++;
  recentDeaths.push(Date.now());
  const online = mode === 'duo' && Net.connected;
  // 失败的是谁：联机时就是自己操控的那只；本地看谁正在坠落，否则随机
  const who = online ? (Net.role & 1)
    : (P1.falling && !P2.falling ? 0 : (P2.falling && !P1.falling ? 1 : (Math.random() < 0.5 ? 0 : 1)));
  // 联机计分：死亡扣分（可重复扣；复活不归零）。先结算再 respawn（要用坠落起始时刻 / 拖拽记录）
  if (online) {
    const pen = failPenaltyFor(reason, netLocalPlayer(), netRemotePlayer());
    if (pen) scorePenaltyEvent(pen.kind, pen.d, who);
  }
  Sfx.die();
  if (online) {
    // 进入新生代：对端收到 RESPAWN 后切到「看到的这代」，本端等对端的新代快照
    netEpoch = (netEpoch + 1) & 3;
    netPeerEpoch = netPeerEpochSeen >= 0 ? ((netPeerEpochSeen + 1) & 3) : -1;
  }
  respawn();
  // 联机时由「失败的一方」广播复位，避免两边各算各的、画面错位
  if (online) Net.send(Net.MSG.RESPAWN, { reason, epoch: netEpoch });
  tipDir.fail(reason);
  // 复活后嘀咕一句（联机由失败方广播，两端都能看到）
  mutterOnAction(who, 'respawn', 0.85);
  return true;
}

function refreshTip() {
  const t = tipDir.current();
  const html = t ? t.html : '';
  const cls = t ? (t.tone || '') : '';
  const sig = cls + '|' + html;
  if (sig === tipCache) return;
  tipCache = sig;
  el.tip.innerHTML = html;
  el.tip.classList.toggle('warn', cls === 'warn');
  el.tip.classList.toggle('bad', cls === 'bad');
  el.tip.classList.toggle('fun', cls === 'fun');
  el.tip.classList.toggle('good', cls === 'good');
  el.tip.classList.remove('swap');
  if (html) {
    void el.tip.offsetWidth;        // 强制回流，让换句时的淡入动画能重新触发
    el.tip.classList.add('swap');
  }
}

// 联机踩头：对方身体由快照驱动，不能走 separatePlayers（两人会互相顶），
// 但「站在对方头顶」必须保留 —— 这里只做单向判定：本地角色踩到对方头上
function standOnRemote(local, remote, dt, carry) {
  const miss = () => { if (carry && local && local.onRemoteHead) local.onRemoteHead = false; return false; };
  if (!local || !remote || remote.falling) return miss();
  if (local.vy < -1) return miss();                // 正在往上跳离头顶：放开，不再吸附
  const ox = Math.min(local.x + local.w, remote.x + remote.w) - Math.max(local.x, remote.x);
  if (ox < 0.8) return miss();                     // 横向重叠：踩头判定略放宽（原 3 → 0.8），更好配合
  const feet = local.y + local.h;
  const head = remote.y;
  if (feet < head - 11 || feet > head + 10) return miss();   // 头顶带略加宽（原 -9~+8）
  // 只有「刚从空中踩上头顶」那一帧才算落地（播一次落地音）；
  // 之后一直站着不能每帧都 justLanded，否则 Sfx.land 连成一片会变成电流声
  const firstLand = carry && !local.onRemoteHead && !local.onGround && !local.falling;
  local.y = head - local.h;
  if (local.vy > 0) local.vy = 0;
  local.onGround = true;
  local.groundY = local.y + local.h;
  remote.squashWant = true;                                 // 被踩的人会被压扁
  if (carry && dt > 0) local.x += (remote.vx || 0) * dt * 0.9;   // 跟着垫脚的人走
  if (carry) local.onRemoteHead = true;
  if (firstLand) { local.justLanded = true; local.impact = 0.25; }
  return true;
}

// 反向判定：对方（快照位置）正踩在自己头上 —— 让「被踩」的一方也能看到自己压扁
function stompedBy(remote, local) {
  if (!remote || !local || remote.falling) return false;
  const ox = Math.min(local.x + local.w, remote.x + remote.w) - Math.max(local.x, remote.x);
  if (ox < 0.8) return false;
  const feet = remote.y + remote.h;
  return feet >= local.y - 6 && feet <= local.y + 12;
}

function separatePlayers(a, b, dt) {
  const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  if (ox <= 0 || oy <= 0) return;

  if (ox < oy) {
    const dir = a.cx < b.cx ? -1 : 1;
    a.x += dir * ox * 0.5;
    b.x -= dir * ox * 0.5;
    a.vx += dir * 8;
    b.vx -= dir * 8;
  } else if (a.y < b.y) {
    // a 踩在 b 头上：跟着垫脚的人一起走，踩头才稳；被踩的 b 压扁
    // 音效不在这里播（这里每帧都会进），改由「压扁开始」的那一帧统一触发一次
    const carry = Math.abs(a.y + a.h - b.y) < 6;
    b.squashWant = true;
    a.y = b.y - a.h;
    if (a.vy > 0) a.vy = 0;
    a.onGround = true;
    if (carry) a.x += b.vx * dt * 0.92;
  } else {
    const carry = Math.abs(b.y + b.h - a.y) < 6;
    a.squashWant = true;
    b.y = a.y - b.h;
    if (b.vy > 0) b.vy = 0;
    b.onGround = true;
    if (carry) b.x += a.vx * dt * 0.92;
  }
}

// 联机软分离：远端身体不可推动，只在本地角色与对方包围盒明显重叠时把本地轻轻横向推出（≤1.6px/帧，
// 平滑不抖），避免两人完全重叠成一团；站在对方头顶时交给 standOnRemote 吸附，不做横向推挤
function separateLocal(local, remote, world) {
  if (!local || !remote || !world || remote.falling) return;
  if (local.onRemoteHead) return;
  const ox = Math.min(local.x + local.w, remote.x + remote.w) - Math.max(local.x, remote.x);
  const oy = Math.min(local.y + local.h, remote.y + remote.h) - Math.max(local.y, remote.y);
  if (ox <= 0 || oy <= 0) return;
  if (Math.abs((local.y + local.h) - remote.y) < 11) return;   // 踩在对方头顶带内：不推
  if (ox > oy) return;                                         // 上下重叠：交给踩头/落地判定
  const dir = local.cx < remote.cx ? -1 : (local.cx > remote.cx ? 1 : (local.facing < 0 ? 1 : -1));
  const push = Math.min(ox * 0.5, 1.6);
  const nx = local.x + dir * push;
  if (world.rectFree(nx, local.y, local.w, local.h)) local.x = nx;
}

// —— 木箱：拾取 / 投掷 / 叠高 / 当垫脚平台；怪兽：巡逻 + 被踩/被砸后眩晕闪烁几秒 ——
function activePlayer() {
  if (mode === 'duo') return Net.connected ? netLocalPlayer() : P1;
  return activeIndex === 0 ? P1 : P2;
}

function nearestCrate(p) {
  let best = null;
  let bd = 1e9;
  for (const cr of crates) {
    if (cr.heldBy) continue;
    const dx = Math.abs(cr.cx - p.cx);
    const dy = Math.abs(cr.cy - (p.y + p.h / 2));
    if (dx > 30 || dy > 26) continue;
    const d = dx + dy * 0.6;
    if (d < bd) { bd = d; best = cr; }
  }
  return best;
}

function grabCrate(p, cr) {
  if (!cr || cr.heldBy) return;
  cr.heldBy = p;
  p.holdCrate = cr;
  cr.vx = 0;
  cr.vy = 0;
  cr.thrownT = 0;
  cr.lastBy = (p === P2) ? 1 : 0;    // 计分：记录木箱最后经手人（砸中怪兽的归属）
  Sfx.pickup();
  netSendCrate(cr);
}

function throwCrate(p) {
  const cr = p.holdCrate;
  if (!cr) return;
  // 站在地上不动、面前紧挨着另一只停稳的木箱 → 把手里的箱子叠到它上面
  const base = (typeof crateStackTarget === 'function') ? crateStackTarget(p, crates, world) : null;
  p.holdCrate = null;
  cr.heldBy = null;
  cr.thrownT = 0;
  if (base) {
    cr.x = base.x;
    cr.y = base.y - cr.h;
    cr.vx = 0;
    cr.vy = 0;
    cr.landT = 0.12;
    Sfx.crateStack();
    tipDir.event('stack');
    netSendCrate(cr);
    return;
  }
  let rx = p.cx + p.facing * 10 - cr.w / 2;
  const ry = p.y - 2;
  // 贴墙时脱手点会卡进墙里：改从头顶正上方脱手，让它在身侧落下
  if (world.pointInSolid(rx, ry, 0) || world.pointInSolid(rx + cr.w - 0.1, ry, 0) ||
      world.pointInSolid(rx, ry + cr.h - 0.1, 0) || world.pointInSolid(rx + cr.w - 0.1, ry + cr.h - 0.1, 0)) {
    rx = p.cx - cr.w / 2;
  }
  cr.x = rx;
  cr.y = ry;
  cr.vx = p.facing * 200 + p.vx * 0.35;
  cr.vy = -150;
  cr.thrownT = 0.9;
  Sfx.throwCrate();
  netSendCrate(cr);
}

function actionKind(p) {
  if (p.holdCrate) return 'throw';
  if (nearestCrate(p)) return 'grab';
  return 'crawl';
}

function doAction() {
  if (state !== 'play') return false;
  const p = activePlayer();
  const k = actionKind(p);
  if (k === 'throw') { throwCrate(p); return true; }
  if (k === 'grab') { grabCrate(p, nearestCrate(p)); return true; }
  return false;
}

function updateProps(h) {
  for (const cr of crates) {
    if (cr.heldBy) {
      const p = cr.heldBy;
      cr.x = p.cx - cr.w / 2;
      cr.y = p.y - cr.h - 1;
      cr.vx = 0;
      cr.vy = 0;
      continue;
    }
    const landWas = cr.landT;
    const vyBefore = cr.vy;
    cr.update(h, world, crates);
    // 木箱刚落地（landT 0 → 0.1，且不是叠放/网络同步直接设的值）：一声轻软的木头「咚」
    if (landWas === 0 && cr.landT > 0) {
      if (levelT > 0.4) Sfx.crateLand(vyBefore > 0 ? vyBefore / 420 : 0.35);
    }
  }

  // 机关：木箱压住机关板 → 对应闸门升起（打开）/ 触发平台浮现；箱子拿开 → 闸门落下 / 平台收起
  if (world.syncGates && (world.gates.length || (world.lifts && world.lifts.length))) {
    // 同步机关：物理部分仍每子步更新；音效只在状态真的发生变化的事件帧处理，
    // 不再每子步新建 beforeG/beforeL/beforeP 数组或遍历机关板。
    world.syncGates(crates, PLAYERS_PAIR);
    let gateChanged = false;
    for (let i = 0; i < world.gates.length; i++) {
      const g = world.gates[i];
      if (g.open === g._wasOpen) continue;
      gateChanged = true;
      g._wasOpen = g.open;
      Sfx.gateMove();
      shake = Math.max(shake, 1.2);
      tipDir.event(g.open ? 'gateOpen' : 'gateClose');
    }
    for (let i = 0; i < (world.lifts || []).length; i++) {
      const l = world.lifts[i];
      if (l.active === l._wasActive) continue;
      l._wasActive = l.active;
      if (!gateChanged) {
        Sfx.gateMove();
        shake = Math.max(shake, 1.2);
        tipDir.event(l.active ? 'liftOn' : 'liftOff');
      }
    }
  }

  // 角色与箱子：可以站上去当垫脚（含叠起来的第二层），侧面会被挡住
  for (let pi = 0; pi < 2; pi++) {
    const p = pi ? P2 : P1;
    if (p.falling) continue;
    for (const cr of crates) {
      if (cr.heldBy) continue;
      const ox = Math.min(p.x + p.w, cr.x + cr.w) - Math.max(p.x, cr.x);
      const oy = Math.min(p.y + p.h, cr.y + cr.h) - Math.max(p.y, cr.y);
      if (ox <= 0 || oy <= 0) continue;
      const feetGap = (p.y + p.h) - cr.y;
      if (p.vy >= -4 && feetGap >= -3 && feetGap <= 10) {
        p.y = cr.y - p.h;
        if (p.vy > 0) p.vy = 0;
        p.onGround = true;
        p.groundY = p.y + p.h;
        p.x += cr.vx * h;
      } else if (ox < oy) {
        p.x += p.cx < cr.cx ? -ox : ox;
      } else {
        p.y += (p.y < cr.y ? -1 : 1) * oy;
        p.vy = 0;
      }
    }
  }

  for (let mi = 0; mi < monsters.length; mi++) monsters[mi].update(h, world, crates);
  stompMonsters(h);

  // 飞行中的木箱砸中怪兽：进入闪烁眩晕状态（几秒后恢复）+ 弹开
  for (const cr of crates) {
    if (cr.heldBy || cr.thrownT <= 0) continue;
    for (let mi = 0; mi < monsters.length; mi++) {
      const m = monsters[mi];
      if (m.stunT > 0) continue;
      if (cr.x + cr.w > m.x && cr.x < m.x + m.w && cr.y + cr.h > m.y && cr.y < m.y + m.h) {
        if (typeof m.stun === 'function') m.stun(Monster.STUN_T);
        else m.stunT = Monster.STUN_T;
        m.vx = 0;
        // 计分：木箱砸晕/击败怪兽 +2（同一只单局只计一次）——由扔箱子的那一端认领
        if (cr.lastBy === 0 || cr.lastBy === 1) {
          if ((cr.lastBy & 1) === (Net.role & 1)) scoreGrantEvent('mon', mi, 2, cr.lastBy);
        }
        netSendMonster(mi, m);
        cr.vx *= -0.32;
        cr.vy = -150;
        cr.thrownT = 0;
        Sfx.stun();
        shake = Math.max(shake, 2.2);
        tipDir.event('stun');
      }
    }
  }
}

// 踩怪兽头顶：不伤玩家、不判死；所有怪兽头顶都能踩。
// 踩中后怪兽进入「闪烁的击败/眩晕状态」，持续 STUN_T 秒后恢复巡逻（不是永久杀死）。
// 踩中瞬间借力弹跳（STOMP_BOUNCE 弹得比普通跳更高，可以够到普通跳不到的高台）；
// 站着不动可以踩在它头上，但只要踩到就刷新眩晕。
const STOMP_BOUNCE = 460;
function stompMonsters(dt) {
  const online = mode === 'duo' && Net.connected;
  const mine = online ? netLocalPlayer() : null;
  for (let pi = 0; pi < 2; pi++) {
    const p = pi ? P2 : P1;
    if (!p || p.falling) continue;
    if (online && p !== mine) continue;   // 联机只判本地角色
    for (let mi = 0; mi < monsters.length; mi++) {
      const m = monsters[mi];
      const ox = Math.min(p.x + p.w, m.x + m.w) - Math.max(p.x, m.x);
      if (ox < 4) continue;                          // 横向没踩到
      const feet = p.y + p.h;
      if (p.vy < -30) continue;                      // 正往上弹离/跳离头顶：不吸附，借力跳才不会被按回去
      if (feet < m.y - 7 || feet > m.y + 9) continue; // 不在头顶那一条上
      const landing = p.vy > 60;                     // 正在往下砸
      const wasStunned = m.stunT > 0;
      p.y = m.y - p.h;
      p.groundY = m.y;
      if (typeof m.stun === 'function') m.stun(Monster.STUN_T);
      else { m.stunT = Monster.STUN_T; m.stunMax = Monster.STUN_T; }
      m.vx = 0;
      if (landing) {
        p.vy = -STOMP_BOUNCE;                        // 借力弹起
        p.bounceT = 0.32;                            // 弹跳上升阶段不吃「松开跳跃键截断」
        p.onGround = false;
        p.takeoffT = 0.16;                           // 轻微纵向拉伸（比普通起跳再明显一点点）
        // 借力弹跳的小特效：脚下一小簇尘土 + 小冲击环（克制、不花哨）
        fxDustSpawn(p.x + p.w / 2, p.y + p.h, { n: 6, spread: 50, up: 20, r: 1.35, jx: 10, side: 3 });
        fxRingSpawn(p.x + p.w / 2, p.y + p.h, true);
        Sfx.monsterStomp();
        shake = Math.max(shake, 1.6);
        netSendMonster(mi, m);
        mutterOnAction(p === P1 ? 0 : 1, 'stomp', 0.6);   // 踩头借力，偶尔嘀咕一句
        if (!wasStunned) tipDir.event('stomp');
      } else {
        if (!wasStunned) netSendMonster(mi, m);
        p.vy = 0;                                    // 站稳在它头顶
        p.onGround = true;
      }
      // 计分：踩头击败怪兽 +2（同一只单局只计一次；恢复后再次击败不再加分）
      if (!wasStunned) scoreGrantEvent('mon', mi, 2, p === P1 ? 0 : 1);
      void dt;
    }
  }
}

function enterFalling() {
  for (let i = 0; i < 2; i++) {
    const p = i === 0 ? P1 : P2;
    if (p.invuln > 0) continue;     // 复活无敌期间不进入坠落判定（免疫伤害/死亡，不会一复活就悬空判死）
    if (!p.falling && p.y + p.h > world.dangerY) {
      p.falling = true;
      p.fallT = 0;
      p._fallAt = time;             // 计分：进入坠落的事件瞬间记一次起始时刻（掉崖扣分区分先后）
      Sfx.fall();
      shake = Math.max(shake, 0.5);
      mutterOnAction(i, 'fall', 0.8);      // 掉崖惊呼
    }
  }
  // 坠落状态只能由「真正踩到地面 / 翻上平台」解除（见 Player.updateFalling）。
  // 贴崖往上爬时脚会高过危险线，但人还挂在墙上；这里若按高度提前判定获救，
  // 就会出现「爬一下掉一下」。
}

// 无敌兜底：无敌即将结束的那一两帧，若角色位置危险（悬空/已在危险线以下/卡进方块/踩刺），
// 先挪回自己的复活点并补一小段无敌，保证无敌结束那一刻站在安全落脚点上（禁止弹射出图后直接判死）
function invulnGuard(dt) {
  if (!world) return;
  const online = mode === 'duo' && Net.connected;
  for (let i = 0; i < 2; i++) {
    const p = i === 0 ? P1 : P2;
    if (online && p !== netLocalPlayer()) continue;   // 联机只兜底自己操控的角色
    if (!(p.invuln > 0)) continue;
    if (respawnHold > 0) continue;
    if (p.invuln > dt * 1.5 + 0.02) continue;         // 还在无敌中段，不急着挪
    const grounded = !p.falling && p.onGround && world.rectFree(p.x, p.y, p.w, p.h) && !world.touchesSpike(p);
    if (grounded) continue;
    const feet = p.y + p.h;
    const bad = p.falling || feet > world.dangerY || p.y > world.height - p.h ||
      world.touchesSpike(p) || !world.rectFree(p.x, p.y, p.w, p.h);
    if (!bad) continue;
    const base = respawnPts[i] || respawnPts[0] || [p.x, p.y];
    const sp = safeSpawnPoint(base[0], base[1]);
    p.reset(sp[0], sp[1]);
    p._fallAt = null;                                 // reset 会清掉坠落状态：计分起始时刻一并清空
    p.invuln = 0.15;                                  // 补一点点无敌，落地站定
    rope._pendingDt = 0;
    netStateT = 999;                                  // 联机：下一帧立刻把新位置发出去
  }
}

function checkFail(dt) {
  // 联机判定规则：每个人只判自己的角色（对方的位置来自快照，可能滞后几百毫秒），
  // 免得用过期坐标把两个人都判死；全局性的事件（谁死了）由 RESPAWN 消息同步。
  // 全部用显式循环，不再每帧新建 judges 数组 / hitAny / vuln 闭包（减少 GC 抖动）。
  const online = mode === 'duo' && Net.connected;
  const mine = online ? netLocalPlayer() : null;
  for (let i = 0; i < 2; i++) {
    const p = i ? P2 : P1;
    if (online && p !== mine) continue;
    if (p.invuln > 0) continue;                     // 复活无敌：只免疫伤害与死亡判定
    if (world.touchesSpike(p)) return fail('踩到尖刺了');
  }
  for (let mi = 0; mi < monsters.length; mi++) {
    const m = monsters[mi];
    if (m.stunT > 0) continue;
    for (let i = 0; i < 2; i++) {
      const p = i ? P2 : P1;
      if (online && p !== mine) continue;
      if (p.invuln > 0) continue;
      if (m.hitTest(p)) return fail('被巡逻的怪兽撞到了');
    }
  }
  if (!online && P1.falling && P2.falling && P1.invuln <= 0 && P2.invuln <= 0) return fail('被同伴拖下去了');
  for (let i = 0; i < 2; i++) {
    const p = i ? P2 : P1;
    if (online && p !== mine) continue;
    if (p.invuln > 0) continue;
    if (p.falling && p.y + p.h > world.abyssY) return fail('彻底坠入深渊');
  }
  const watch = online ? mine : (P1.falling ? P1 : P2);
  if (watch.falling && rope.slipped && !(watch.invuln > 0)) {
    rope.overT += dt;
    if (rope.overT > 0.3) return fail('掉得太远，绳子到了极限');
  } else {
    rope.overT = 0;
  }
  return false;
}

// —— 吃蛋糕小表情：吃到后角色做 1.35 秒的专属开心表情（联机时两端同步触发） ——
const CAKE_EAT_T = 1.35;
function triggerEat(slot) {
  const p = slot === 1 ? P2 : P1;
  p.eatT = CAKE_EAT_T;
  p.eatDur = CAKE_EAT_T;
}

function collectCakes() {
  const online = mode === 'duo' && Net.connected;
  const local = online ? netLocalPlayer() : null;
  for (let pi = 0; pi < 2; pi++) {
    const p = pi ? P2 : P1;
    if (online && p !== local) continue;   // 联机只判本地角色
    const idx = world.inCake(p);
    if (idx >= 0 && !cakes[idx].got) {
      const slot = p === P1 ? 0 : 1;
      cakes[idx].got = true;
      world.cakes[idx].got = true;
      Sfx.cake();
      triggerEat(slot);
      updateHud();
      if (online) {
        Net.send(Net.MSG.CAKE, { index: idx, got: true, eat: slot });
        scoreGrantEvent('cake', idx, 5, slot);       // 计分：吃蛋糕 +5（每个蛋糕单局只计一次）
      }
      tipDir.event('cake');
      mutterOnAction(slot, 'cake', 0.75);       // 吃到蛋糕，偶尔嘀咕一句
    }
  }
}

// 对方吃了蛋糕：本地只打勾，不重复播声音；同时同步对方的吃蛋糕小表情
function netCake(e) {
  const idx = Number(e.index);
  const eatSlot = Number(e.eat);
  if (eatSlot === 0 || eatSlot === 1) triggerEat(eatSlot);
  if (!world || !(idx >= 0) || !cakes[idx] || cakes[idx].got) return;
  cakes[idx].got = true;
  if (world.cakes[idx]) world.cakes[idx].got = true;
  updateHud();
}

function checkCheckpoint() {
  const online = mode === 'duo' && Net.connected;
  // 联机只判自己操控的角色：谁踩到复活点，+3 就记在谁头上（另一端由 'score' 消息入账）
  const local = online ? netLocalPlayer() : null;
  for (let ci = 0; ci < world.cps.length; ci++) {
    const cp = world.cps[ci];
    if (cp.on) continue;
    let hit = null;
    for (let pi = 0; pi < 2; pi++) {
      const p = pi ? P2 : P1;
      if (online && p !== local) continue;
      if (world.atCheckpoint(p, cp)) { hit = p; break; }
    }
    if (!hit) continue;
    cp.on = true;
    respawnPts = [[cp.x - 12, cp.y - 14], [cp.x + 10, cp.y - 14]];
    Sfx.checkpoint();
    tipDir.event('checkpoint');
    if (online) {
      Net.send(Net.MSG.CHECKPOINT, { x: cp.x, y: cp.y });
      scoreGrantEvent('cp', ci, 3, hit === P1 ? 0 : 1);   // 计分：激活复活点 +3（同一复活点单局只计一次）
    }
  }
}

// 对方踩到复活点：本地也点亮旗子，重生坐标跟着同步
function netCheckpoint(e) {
  if (!world) return;
  const cp = world.cps.find((c) => Math.abs(c.x - e.x) < 1 && Math.abs(c.y - e.y) < 1);
  if (!cp || cp.on) return;
  cp.on = true;
  respawnPts = [[cp.x - 12, cp.y - 14], [cp.x + 10, cp.y - 14]];
}

// —— 联机同步：木箱位置/持有状态、怪兽眩晕状态 ——
// 复用 Net 现有通道（自定义消息类型由服务端原样转发给队友），不需要改 net.js / server.js
function netSendCrate(cr) {
  if (mode !== 'duo' || !Net.connected || !crates) return;
  const i = crates.indexOf(cr);
  if (i < 0) return;
  Net.send('crate', {
    i, x: cr.x, y: cr.y, vx: cr.vx, vy: cr.vy,
    held: cr.heldBy ? 1 : 0, tt: cr.thrownT,
    by: (cr.lastBy === 0 || cr.lastBy === 1) ? cr.lastBy : -1   // 计分：木箱最后经手人（砸怪兽的归属）
  });
}

function netCrate(m) {
  if (!netOnline() || !m) return;
  const cr = crates[m.i | 0];
  if (!cr) return;
  cr.lastBy = (m.by === 0 || m.by === 1) ? m.by : -1;
  if (m.held) {
    // 队友正拿着这只箱子：跟随队友快照位置（由 updateProps 里 heldBy 分支摆到手上）
    cr.heldBy = netRemotePlayer();
    cr.vx = 0; cr.vy = 0; cr.thrownT = 0;
  } else {
    cr.heldBy = null;
    cr.x = Number(m.x) || 0;
    cr.y = Number(m.y) || 0;
    cr.vx = Number(m.vx) || 0;
    cr.vy = Number(m.vy) || 0;
    cr.thrownT = Number(m.tt) || 0;
    cr.landT = 0;
  }
}

function netSendMonster(i, m) {
  if (mode !== 'duo' || !Net.connected || !m) return;
  Net.send('monster', { i, stun: m.stunT, x: m.x, dir: m.dir });
}

function netMonster(m) {
  if (!netOnline() || !m) return;
  const mon = monsters[m.i | 0];
  if (!mon) return;
  const stun = Math.max(0, Number(m.stun) || 0);
  if (stun > 0) mon.stun(stun);
  if (Number.isFinite(Number(m.x))) { mon.x = Number(m.x); mon.vx = 0; }
  if (m.dir === 1 || m.dir === -1) mon.dir = m.dir;
}

// —— 联机：把本地输入发出去、把对方状态拉回来 ——
// 设计要点（对应需求 3）：
//  · 本地角色是唯一权威：本地预测直接跑物理，不等服务器；
//  · 输入一变立即发（位掩码 k），按住期间按 Net.inputHz() 补发（好网 12Hz / 弱网 5Hz）；
//  · 状态带 seq + 发送端时间戳 ts，按 Net.stateHz() 持续发（好网 60Hz / 一般 40 / 弱网 30），
//    站定也保持同一节拍（不再降到 4Hz：起跳/落地前后不能有采样空档，否则对方插值会把空档摊成闪现），
//    离散状态（朝向/下落/爬行/攀爬）变化最多等 1/33s 立即补发一帧；
//  · 远端角色只被快照驱动（Net.sampleState 插值 + 外层平滑），本地物理绝不改动对方位置，
//    两端各自只算自己的角色，位置不会互相打架。
let netInputT = 0;
let netStateT = 0;
let netStateSeq = 0;
let netInputSeq = 0;
let netLastK = -1;            // 上一次发出的输入位掩码
let netStateSig = '';         // 上一次发出的离散状态签名（f|朝向）
let netPendingJump = false;
let netPendingCrawl = false;
let netEvtSeq = 0;            // 离散动作事件（evt：起跳/落地）本端序号（单调递增，对端用来去重）
let netEvtPeerSeq = -1;       // 已接受的对端 evt 序号
let netPrevGround = false;    // 上一帧本地是否着地（起跳/落地边沿检测）
let netPrevGroundInit = false;
let netApplyingLevel = false;
let netLevelHold = false;     // 过场幕后初始化下一关：true 时 loadLevel 只重建关卡不切回 play（等双方就绪后再激活物理/同步）
let netEverOnline = false;   // 本局是否真连过服务器（断线后不要再让键盘接管 P2）
let lastNetResetAt = 0;
// —— 复活同步代（问题 2）——
// 每次复活/复位/重连，本端进入新生代（2 bit，随 STATE 的 f 位 32/64 发送）；RESPAWN 携带发送方的新代，
// 收到的一方跟着切代并回 ack；接收端只认「期望的新代」状态包，死亡瞬间在途的旧代包全部作废，
// 杜绝「复活 → 被旧快照拉回坑里 → 再死」的循环。
let netEpoch = 0;             // 本端当前代（0..3）
let netPeerEpoch = -1;        // 期望收到的对端代（-1 = 未锁定，接受任意代）
let netPeerEpochSeen = -1;    // 最近一次实际采用的对端代
let netPeerWait = false;      // 复活后等待对端也回到复活点（收到新生代快照 / ack 超时兜底）
let netPeerWaitT = 0;
let netLeadLagMs = -1;        // 对端画面滞后估计（ms，EWMA 平滑）：绳长预测 lead 用，避免单帧锯齿让硬上限忽紧忽松
let respawnHold = 0;          // 复活冻结剩余时间（秒）：期间暂停绳物理，双方归位后再启用
const RESPAWN_HOLD_T = 0.12;  // 复活后的绳物理冻结窗口
const NET_PEER_WAIT_T = 0.6;  // 等对端同步的最长时间（超时后不冻结，照常恢复）

function netOnline() {
  return mode === 'duo' && Net.connected && state === 'play';
}

// 房间里真有两个人才值得发高频数据，单人空房间不空转
function netHasPeer() {
  return Net.connected && Net.peers >= 2;
}

// 自己操控的角色（房主是 P1，客人是 P2）
function netLocalPlayer() { return Net.role === 0 ? P1 : P2; }
function netRemotePlayer() { return Net.role === 0 ? P2 : P1; }

// 离散动作事件 / 起跳预演相关的瞬时状态清零（换关、复活、重连/换座位时调用）
function resetNetEvt() {
  netEvtPeerSeq = -1;
  netPrevGround = false;
  netPrevGroundInit = false;
  for (let i = 0; i < 2; i++) {
    const p = i ? P2 : P1;
    p._jumpPred = null;
    p._evtJump = false;
    p._evtLand = false;
    p._evtLandImp = 0;
    p._jumpFxAt = -1;
    p._landFxAt = -1;
  }
}

// 换关 / 重连接管角色 / 清远程输入时：重置同步计时与远端对齐标记，第一包快照直接对准
function resetNetSync() {
  netInputT = 0;
  netStateT = 0;
  netStateSig = '';
  netLastK = -1;
  netPendingJump = false;
  netPendingCrawl = false;
  netPeerWait = false;
  netPeerWaitT = 0;
  P1.__netReady = false;
  P2.__netReady = false;
  P1._ropeFramePrev = null;
  P2._ropeFramePrev = null;
  netLeadLagMs = -1;
  resetNetEvt();
}

// 输入位掩码：1 左 2 右 4 跳按住 8 跳按下 16 爬按住 32 爬按下（与 net.js / 服务端一致）
function keysDown(a) {
  if (!a) return false;
  for (let i = 0; i < a.length; i++) if (Input.down(a[i])) return true;
  return false;
}
function keysPressed(a) {
  if (!a) return false;
  for (let i = 0; i < a.length; i++) if (Input.pressed(a[i])) return true;
  return false;
}
function sendNetInput(dt) {
  if (!netHasPeer()) return false;
  const k = netLocalPlayer().keys;
  const jumpPressed = netPendingJump || keysPressed(k.jump);
  const crawlPressed = netPendingCrawl || keysPressed(k.crawl);
  const mask = (keysDown(k.left) ? 1 : 0) | (keysDown(k.right) ? 2 : 0) |
    (keysDown(k.jump) ? 4 : 0) | (jumpPressed ? 8 : 0) |
    (keysDown(k.crawl) ? 16 : 0) | (crawlPressed ? 32 : 0);
  const changed = mask !== netLastK;
  netInputT += dt;
  // 变化立即发（不等节拍）；没变化时：按住输入按弱网自适应频率补发防丢包，完全空闲只 4Hz 心跳（不空转刷包）
  if (!changed && netInputT < 1 / (mask === 0 ? 4 : Net.inputHz())) return false;
  if (!Net.send(Net.MSG.INPUT, { seq: netInputSeq + 1, k: mask })) return false;   // 弱网积压：不排队，下一帧再试
  netInputSeq++;
  netInputT = 0;
  netLastK = mask;
  netPendingJump = false;
  netPendingCrawl = false;
  return true;
}

// 状态包：只发必要字段（位置 / 速度 / 身高 / 状态位 / 朝向 / 无敌），1 位小数；
// 与默认值相同的可选字段直接省略（解析端缺省 vx/vy=0、h=14、fc=1、iv=0）→ 站定包最小
// f 位掩码：1 下落 2 爬行 4 着地 8 攀爬 16 贴墙朝左 | 32/64 复活代（2 bit）| 128 正被绳子绷紧/拖拽
// fc 朝向 ±1；iv 无敌剩余秒数
const NET_STATE_MIN_GAP = 1 / 33;   // 离散状态变化「立即补发」的最小间隔（约 30Hz）：同一帧最多一包，绝不连发
function sendNetState(dt) {
  if (!netHasPeer()) return;
  const p = netLocalPlayer();
  const climbOn = !!(p.climbingWall || p.cling);
  // 位 128：弹性绳 = 本地正被绳子拽着走（follower，不是主动驱动）；非弹性绳保持原有「绷紧/拖拽」含义
  const pulled = rope && rope.elastic
    ? (!!p._elasticPulled || rope._yankedT > 0)
    : !!(rope && (rope.tautNow || rope.tension > 0.02 || rope.pulling));
  const f = (p.falling ? 1 : 0) | (p.crawling ? 2 : 0) | (p.onGround ? 4 : 0) |
    (climbOn ? 8 : 0) | (p.wallDir < 0 ? 16 : 0) | ((netEpoch & 3) << 5) | (pulled ? 128 : 0);
  const facing = p.facing < 0 ? -1 : 1;
  const sig = f + '|' + facing;
  const sigChanged = sig !== netStateSig;
  // 不论移动还是站定，都按自适应频率持续同步（好网 60Hz，一般 40Hz，弱网 30Hz）。
  // 旧版站定降到 4Hz（250ms 一包）：最后一条「站着」的快照和第一条「已起跳」的快照之间会隔两百多毫秒，
  // 对方插值只能把这段空档摊成「先贴地慢慢蹭几像素、再突然弹到全速」——看起来就是跳起来闪现。
  const period = 1 / Net.stateHz();
  netStateT += dt;
  // 起跳/落地边沿（着地↔离地）：跳跃是离散动作，不等状态节拍、也不被最小间隔压住——
  // 只要相对上一帧「起跳（向上离地）」或「落地（离地→着地）」发生了，就当帧立即发一包（每帧最多一包，不会连发）。
  // 旧逻辑要等到最近一个状态节拍（一般/弱网 25~33ms，高刷屏还可能被最小间隔拖住），起跳第一帧就晚一截。
  const groundNow = !!(p.onGround && !p.falling);
  let edge = false;
  if (netPrevGroundInit) edge = netPrevGround !== groundNow && ((netPrevGround && p.vy < -100) || groundNow);
  else netPrevGroundInit = true;
  netPrevGround = groundNow;
  // 节拍：到点（1/周期）才发，发完只扣掉一个周期（保留余数，长期平均正好等于目标频率，不会因帧长取整掉档）；
  // 离散状态变化（朝向/爬行/起跳/落地/牵引）到点前最多等一个最小间隔立即补发；起跳/落地边沿当帧立即发。
  const due = netStateT >= period;
  const sigDue = sigChanged && netStateT >= NET_STATE_MIN_GAP;
  if (!due && !sigDue && !edge) return;
  const pkt = {
    seq: netStateSeq + 1,
    ts: Math.round(nowMs() * 10) / 10,
    x: Math.round(p.x * 10) / 10,
    y: Math.round(p.y * 10) / 10,
    f
  };
  const vx = Math.round(p.vx * 10) / 10;
  const vy = Math.round(p.vy * 10) / 10;
  if (vx !== 0) pkt.vx = vx;
  if (vy !== 0) pkt.vy = vy;
  const hh = Math.round((p.h || 14) * 10) / 10;
  if (hh !== 14) pkt.h = hh;
  if (facing !== 1) pkt.fc = -1;
  const iv = Math.round(Math.max(0, p.invuln || 0) * 10) / 10;
  if (iv > 0) pkt.iv = iv;
  if (!Net.send(Net.MSG.STATE, pkt)) return;    // 弱网积压：这帧直接丢，下一帧带新位置重发
  netStateSeq++;
  // 到点发包：扣掉一个周期、保留余数（封顶半个周期，避免长帧后攒出补发包）；离散变化补发：清零重计
  netStateT = due ? Math.min(netStateT - period, period * 0.5) : 0;
  if (netStateT < 0) netStateT = 0;
  netStateSig = sig;
}

// 离散动作事件（evt）：起跳 / 落地是一次性动作，不等状态包节拍——发生当帧立即走低频事件通道发给队友
// （服务端 / 局域网中转对未知低频类型原样转发，无需改服务端）。字段：
//   k = 'j' 起跳 / 'l' 落地；seq 递增去重；ep 复活代、lv 关卡号 防在途旧消息串局；
//   x / y / vx / vy = 发生当帧的本地角色状态（对端在快照还没跟上时用它做短暂抛物线预演）；落地另带 im 冲击强度。
function sendNetEvt(kind, p, impact) {
  if (!netHasPeer()) return;
  netEvtSeq++;
  const msg = {
    seq: netEvtSeq, k: kind, ep: netEpoch & 3, lv: levelIndex,
    x: Math.round(p.x * 10) / 10, y: Math.round(p.y * 10) / 10
  };
  const vx = Math.round(p.vx), vy = Math.round(p.vy);
  if (vx) msg.vx = vx;
  if (vy) msg.vy = vy;
  if (kind === 'l') {
    const im = Math.round(Math.max(0, Math.min(1, impact || 0)) * 100) / 100;
    if (im) msg.im = im;
  }
  Net.send(Net.MSG.EVT, msg);
}

const nowMs = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());

// 把对方角色按发送端时间轴播放出来（Net.sampleState 内部已完成线性插值 / 最多外推 / 速率追赶）：
//  · 远端位置只被快照驱动，本地物理不碰对方，绝不互相覆盖；
//  · 外层再做一次轻量平滑 + 速度自适应上限（横向按对端速度放大），
//    即使时间轴重对齐或弱网突发后恢复，角色也是滑过去而不是瞬移；
//  · 只有第一帧快照（进关/复活/重连）或距离大到不可能是正常移动（>400px，对端会话重置）才直接对齐；
//    正常联机哪怕外推/重对齐造成几十像素偏差，也一律连续滑过去 —— 旧版 >170px/>130px 直接对齐，
//    一次网络卡顿后下落/大跳就会瞬间闪到新位置。
const NET_SMOOTH_TAU = 0.010;     // 平滑时间常数（秒）：约 10ms 跟上目标（播放头已向前预测，外层只负责抹平外推/重对齐的小折线，不再额外加延迟）
function applyNetState(dt) {
  const slot = 1 - Net.role;
  const cur = Net.sampleState(slot);
  if (!cur) { rope.setLead(-1, 0, 0); return; }
  const p = netRemotePlayer();
  const step = Math.max(0.001, dt || 0.016);
  const f = cur.f | 0;
  // 前向预测修正：播放头领先 owd 毫秒，用「最后速度」线性外推时，对端落地/撞墙的那一瞬间
  // 会把远端预测进平台内部（例如下落 vy=+560 × 90ms ≈ 50px），出现短暂的「沉进地板再弹回」。
  // 这里用世界碰撞把预测点推回平台表面：只修正「上一位置在平台外、预测点穿进平台」的越界，不干涉正常移动。
  let cx = cur.x, cy = cur.y;
  if (world && world.blocks && world.blocks.length) {
    const hh = Number(cur.h) > 0 ? Number(cur.h) : (p.h || 14);
    const pw = p.w || 10;
    const ph = p.h || 14;
    for (let pass = 0; pass < 2; pass++) {
      for (let bi = 0; bi < world.blocks.length; bi++) {
        const s = world.blocks[bi];
        // 用「上一位置 → 预测点」扫掠范围判重叠：预测一帧可跨过整块薄平台（如 vy=560 × 90ms ≈ 50px > 平台厚 12px），
        // 只看终点会因终点已在平台下方而漏判，远端就会穿进平台里（绳子端点跟着乱甩）
        const sx0 = Math.min(p.x, cx), sx1 = Math.max(p.x, cx) + pw;
        const sy0 = Math.min(p.y, cy), sy1 = Math.max(p.y, cy) + hh;
        if (sx1 <= s.x || sx0 >= s.x + s.w || sy1 <= s.y || sy0 >= s.y + s.h) continue;
        if (p.y + ph <= s.y + 4 && cy + hh > s.y) cy = s.y - hh;
        else if (p.y >= s.y + s.h - 4 && cy < s.y + s.h) cy = s.y + s.h;
        else if (p.x + pw <= s.x + 4 && cx + pw > s.x) cx = s.x - pw;
        else if (p.x >= s.x + s.w - 4 && cx < s.x + s.w) cx = s.x + s.w;
      }
    }
  }
  // —— 起跳事件预演（离散动作事件先行，不走插值）——
  // 对端按了跳、evt 已经到达，但此刻采样出来的快照还停留在地面（状态包节拍/突发抖动）：用事件里的起跳速度
  // 按与 Player.update 相同的重力(1350)/松键截断(-150)/下落封顶(560) 逐帧积分一小段抛物线，让对端当帧就起跳；
  // 一旦快照采样出现上升速度/坠落，立即交还快照驱动（evt 与起跳快照同帧到达时这里根本不会启用，只是保险）。
  let pred = null;
  if (p._jumpPred) {
    const jp = p._jumpPred;
    const snapAir = (f & 1) || ((f & 4) === 0 && (Number(cur.vy) || 0) <= -140);
    if (snapAir || jp.t > 0.30) {
      p._jumpPred = null;
    } else {
      jp.t += step;
      if (!p.ctrl.jumpHeld && jp.vy < -150) jp.vy = -150;   // 松开跳跃键截断上升（与 Player 一致）
      jp.vy += 1350 * step;
      if (jp.vy > 560) jp.vy = 560;
      jp.y += jp.vy * step;
      pred = jp;
      cy = jp.y;
    }
  }
  // 记下实际采用的对端代；采用到「期望的新代」快照 = 对端也已回到复活点，解除「等对端归位」冻结
  const epNow = (f >> 5) & 3;
  netPeerEpochSeen = epNow;
  if (netPeerWait && netPeerEpoch >= 0 && epNow === netPeerEpoch) netPeerWait = false;
  const climbing = !!(f & 8);
  const stateDir = climbing ? ((f & 16) ? -1 : 1) : 0;
  const first = !p.__netReady;
  const dx = cx - p.x;
  const dy = cy - p.y;
  if (first || Math.abs(dx) > 400 || Math.abs(dy) > 400) {
    p.x = cx;
    p.y = cy;
    p.__netReady = true;
  } else {
    // 指数平滑追向插值目标 + 速度自适应上限：平时平滑，被拽/冲刺时上限随对端速度放大，不掉队；
    // 距离越远追赶越快（每像素 +3px/s），保证卡顿后能尽快跟上，但仍然是连续移动而不是一帧闪现
    const k = 1 - Math.exp(-step / NET_SMOOTH_TAU);
    let sx = dx * k;
    let sy = dy * k;
    const cvx = Number(cur.vx) || 0;
    const cvy = pred ? pred.vy : (Number(cur.vy) || 0);
    const maxX = Math.max(420 + Math.abs(dx) * 3, Math.abs(cvx) * 1.8 + 220) * step;
    const maxY = Math.max(460 + Math.abs(dy) * 3, Math.abs(cvy) * 1.25 + 120) * step;
    if (sx > maxX) sx = maxX; else if (sx < -maxX) sx = -maxX;
    if (sy > maxY) sy = maxY; else if (sy < -maxY) sy = -maxY;
    p.x += sx;
    p.y += sy;
  }
  // 速度跟得更快（帧率无关）：远端一加速，本地绳的拉伸速度/拖拽判定马上能感知到
  const kv = 1 - Math.exp(-step / 0.030);
  p.vx += ((Number(cur.vx) || 0) - p.vx) * kv;
  p.vy += ((Number(cur.vy) || 0) - p.vy) * kv;
  if (pred) p.vy = pred.vy;       // 预演期间直接用抛物线速度（动画拉伸/残影/绳端速度都立刻反映起跳）
  if (Number(cur.h) > 0) p.h = cur.h;
  // 坠落起始时刻：只在快照状态 false→true 的事件边沿记一次（替代每帧遍历双方清理）
  const wasFalling = p.falling;
  p.falling = !!(f & 1);
  if (p.falling) {
    if (!wasFalling || p._fallAt == null) p._fallAt = time;
  } else {
    p._fallAt = null;
  }
  p.crawling = !!(f & 2) && !pred;   // 起跳会先站起（Player.jump 时起立），预演期间不沿用旧的爬行姿态
  p.onGround = pred ? false : !!(f & 4);
  if (cur.fc) p.facing = cur.fc < 0 ? -1 : 1;
  // 贴墙攀爬同步：对方爬墙 / 贴崖自救时同样显示攀爬姿态（身体朝墙、手脚交替），
  // climbVis 用和本地一样的平滑速度过渡，两端看到的爬行动画一致
  p.climbingWall = climbing && !p.falling;
  p.cling = climbing && p.falling;
  if (stateDir) p.wallDir = stateDir;
  if (climbing && p.wallDir) p.facing = p.wallDir;
  p.climbVis = (p.climbVis || 0) + ((climbing ? 1 : 0) - (p.climbVis || 0)) * Math.min(1, 14 * step);
  // 复活无敌同步：队友也按同样的半透明闪烁显示
  p.invuln = Math.max(0, Number(cur.iv) || 0);
  // 弹性绳：对端「正被绳子拽着走」（不是自己在驱动）的标记 —— 驱动者判定用，防止被拽飞的位移反拽回来形成来回振荡
  p._ropePulled = !!(f & 128) && !!rope && !!rope.elastic;
  // 远端角色只由快照驱动：本地绳物理可能给它留下的拖拽/受力残留每帧清零（不把本地拖拽状态带到远端）
  p.dragged = false;
  p.dragForce = 0;
  // 远端角色不跑物理，这里补上视觉动画状态，队友的走步/爬行才不会僵住
  p.crawlVis += ((p.crawling ? 1 : 0) - p.crawlVis) * Math.min(1, 16 * step);
  if (p.onGround && Math.abs(p.vx) > 12) p.walkPhase += step * (4 + Math.abs(p.vx) * 0.045);
  else p.walkPhase *= 0.9;
  // 联机绳长预判（lead，问题 3）：对端画面比其真实位置滞后「播放缓冲 + 单程网络延迟 + 外层平滑(约18ms) + 快照帧节拍」，
  // 这段时间里对端按当前速度还会再走一段。把这段位移（上限 34px）交给绳子的硬上限/张力/拖拽判定，
  // 避免本地拽人一方被滞后的对端画面提前卡在最大绳长上（拖拽一停一走），也避免双方同时外走时硬上限被拖长。
  // 只影响物理判定，显示/渲染仍用真实插值位置与真实锚点。
  // lagMs 已包含单程网络延迟估计（net.js 计算），这里只补上快照帧节拍/外层平滑的余量，不再重复加 RTT/2
  const lagRawMs = Math.max(0, Math.min(220, (Number(cur.lag) || 0) + 28));
  // 滞后估计做约 0.12s 的轻度平滑：包到达间隔的锯齿/抖动不直接放大成预测距离的跳变
  if (netLeadLagMs < 0) netLeadLagMs = lagRawMs;
  else netLeadLagMs += (lagRawMs - netLeadLagMs) * (1 - Math.exp(-step / 0.12));
  const lagSec = netLeadLagMs / 1000;
  let ldx = (Number(cur.vx) || 0) * lagSec;
  let ldy = (Number(cur.vy) || 0) * lagSec;
  const ldm = Math.hypot(ldx, ldy);
  const LEAD_MAX = 34;
  if (ldm > LEAD_MAX) { ldx *= LEAD_MAX / ldm; ldy *= LEAD_MAX / ldm; }
  rope.setLead(1 - Net.role, ldx, ldy);
}

// 每帧物理子步动作汇总（复用数组/函数，避免每帧新建闭包与数组）
const fJumped = [false, false];
const fMantled = [false, false];
const fLanded = [false, false];
const fImpact = [0, 0];
function noteP(p) {
  const i = p === P2 ? 1 : 0;
  if (p.jumped) fJumped[i] = true;
  if (p.mantled) fMantled[i] = true;
  if (p.justLanded) {
    fLanded[i] = true;
    if ((p.impact || 0) > fImpact[i]) fImpact[i] = p.impact || 0;
  }
}

function update(dt) {
  time += dt;
  levelT += dt;
  if (Input.pressed('KeyM')) toggleMute();
  flash = Math.max(0, flash - dt * 2.2);
  shake = Math.max(0, shake - dt * 24);
  if (voiceToastT > 0) {
    voiceToastT = Math.max(0, voiceToastT - dt);
    if (voiceToastT === 0) {
      const vt = document.getElementById('voicetoast');
      if (vt) vt.classList.add('hidden');
    }
  }
  chatTimer += dt;
  for (let i = 0; i < 2; i++) {
    const b = bubble[i];
    if (!b) continue;
    b.t -= dt;
    if (b.t <= 0) bubble[i] = null;
  }
  for (let i = 0; i < 2; i++) {
    const p = i ? P2 : P1;
    if (p.eatT > 0) {
      p.eatT = Math.max(0, p.eatT - dt);
      if (p.eatT === 0) p.eatDur = 0;
    }
  }
  if (chatTimer > 0.4) { chatTimer = 0; renderChat(); }

  if (state === 'splash') {
    // 启动页：互动沙盒（拖拽小动物 / 点传送门进主菜单，见 initBanner 的指针处理）；不再按任意键直接进菜单
    splashUpdate(dt);
    Input.endFrame();
    return;
  }

  if (state === 'menu' || state === 'lobby') {
    if (state === 'menu') {
      if (Input.pressed('Digit1')) startSolo();
      else if (Input.pressed('Digit2')) showLobby();
      else if (Input.pressed('Enter') || Input.pressed('Space')) startSolo();
      else if (Input.pressed('KeyE')) toggleElastic();
      else if (Input.pressed('ArrowLeft') || Input.pressed('KeyA')) { skinIndex = (skinIndex + SKINS.length - 1) % SKINS.length; saveSkin(); paintSkins(); }
      else if (Input.pressed('ArrowRight') || Input.pressed('KeyD')) { skinIndex = (skinIndex + 1) % SKINS.length; saveSkin(); paintSkins(); }
    } else if (Input.pressed('Enter') || Input.pressed('Space')) {
      startDuoOnline();          // 联机菜单只走真实房间，不再有本地测试入口
    } else if (Input.pressed('Escape')) {
      showMenu();
    }
    Input.endFrame();
    return;
  }

  if (state === 'select') {
    if (Input.pressed('Enter') || Input.pressed('Space')) {
      enterLevelFlow(0);
    } else if (Input.pressed('Escape')) {
      showMenu();
    }
    Input.endFrame();
    return;
  }

  if (state === 'clear' || state === 'win') {
    if (Input.pressed('Enter') || Input.pressed('Space')) {
      if (state === 'clear') {
        if (mvp.active) mvpSkip();          // 结算动画播放中：回车 / 空格 = 快速跳过
        else clearContinue();               // 联机先播 MVP 结算小动画，单机直达过场
      } else enterLevelFlow(0);
    }
    Input.endFrame();
    return;
  }

  // 过场进行中：世界/输入全部暂停（只有过场自己的定时器推进），避免幕布后面误触或提前通关
  if (state === 'transit') {
    Input.endFrame();
    return;
  }

  if (Input.pressed('KeyR')) { manualRespawn(); tipDir.event('respawn'); }
  if (Input.pressed('KeyQ') && mode === 'solo') switchActive();
  // 键盘：S 键在木箱旁/持箱时是「拿取 / 投掷」，否则才是爬行
  if (Input.pressed('KeyS') && doAction()) Input.release('KeyS');
  P1.crawlLock = !!P1.holdCrate;
  P2.crawlLock = !!P2.holdCrate;
  // 趁按下当帧把跳跃/爬行的「按下边沿」记下来，网络发包节拍再慢也不会漏输入
  if (netOnline()) {
    const k = netLocalPlayer().keys;
    if (keysPressed(k.jump)) netPendingJump = true;
    if (keysPressed(k.crawl)) netPendingCrawl = true;
    // 远端输入（input 包变化立即发）：弹性绳驱动者判定要看对方是不是「主动」在跳/往外走，
    // 而不是被绳子拽出来的速度；同时每帧清掉本地「正被弹性绳拽动」标记（由 rope 在本帧物理里重新置位）
    const rpIn = netRemotePlayer();
    const ri = Net.getRemoteInput(1 - Net.role);
    rpIn.ctrl.left = ri.left; rpIn.ctrl.right = ri.right;
    rpIn.ctrl.jumpHeld = ri.jumpHeld; rpIn.ctrl.jumpPressed = ri.jumpPressed;
    rpIn.ctrl.crawlHeld = ri.crawlHeld; rpIn.ctrl.crawlPressed = ri.crawlPressed;
    if (ri.jumpPressed) rpIn._jumpIntentT = 0.25;
    else if (rpIn._jumpIntentT > 0) rpIn._jumpIntentT = Math.max(0, rpIn._jumpIntentT - dt);
    netLocalPlayer()._elasticPulled = false;
  }

  // 每帧按固定物理子步（1/240s，最多 8 步）推进：绳链用 Verlet/PBD 子步积分；
  // 绳内 enforceLimit 还会按「单微步位移 < 最小平台厚度」做扫掠/连续碰撞，高速/瞬移也不会穿平台。
  // 复活冻结窗口 / 联机等对端归位期间：只跑角色自身，绳物理（外力/回拉/质点链）暂停，归位后再启用。
  if (respawnHold > 0) respawnHold = Math.max(0, respawnHold - dt);
  if (netPeerWait) {
    netPeerWaitT -= dt;
    if (!netOnline() || netPeerWaitT <= 0) netPeerWait = false;
  }
  const ropeFrozen = respawnHold > 0 || (netOnline() && netPeerWait);
  // 绳子规则分流（问题 2）：联机普通绳只保留最大长度硬限制，不施加弹簧/阻尼/地面拖拽等主动拉人外力；
  // 单机 / 本地双人 / 弹性绳（elastic）保持原有手感（弹性绳联机照常保留弹性拽动）
  rope.netHard = netOnline() && !rope.elastic;
  rope.netLocalEnd = netOnline() ? (netLocalPlayer() === P1 ? 0 : 1) : -1;
  // 联机普通绳（非弹性）= 轻量链模式：绳子外力/道具每帧只算一次（不再每物理子步重复），
  // 角色自身仍是每帧固定子步 1/240 全量物理，移动/跳跃/落地保持每帧顺滑。
  const lightNet = rope.netHard;
  if (netOnline()) {
    // 整帧硬上限扫掠起点：enforceLimitLocal 用它区分「本地自己这一帧往外走」与「远端快照前移」
    const lp0 = netLocalPlayer();
    lp0._ropeFramePrev = { x: lp0.x, y: lp0.y, h: lp0.h };
  }
  const maxV = Math.max(Math.hypot(P1.vx, P1.vy), Math.hypot(P2.vx, P2.vy));
  // 物理固定时间步：目标子步 1/240s（60fps = 4 步、30fps = 8 步，步长恒定，不再随帧率变化抖动）；
  // 每帧最多 8 步 = 单帧计算量上限：低于 30fps 时 8 步均分本帧 dt（保持实时、不追帧堆积），高速时再按位移上限加步。
  const PHYS_FIX = 1 / 240;
  const steps = Math.max(1, Math.min(8,
    Math.max(Math.ceil(dt / PHYS_FIX - 0.01), Math.ceil(Math.min(maxV, 4000) * dt / 4))));
  const h = dt / steps;
  P1.squashWant = false;          // 每帧重新判定谁被踩，离开头顶就回弹
  P2.squashWant = false;
  // 物理子步每步开头都会把 jumped / mantled / justLanded 清零：这里按帧汇总（复用模块级数组），
  // 保证起跳、落地、翻上平台的音效与特效每次都能拿到（否则只有最后一个子步碰巧触发才生效）
  fJumped[0] = fJumped[1] = false;
  fMantled[0] = fMantled[1] = false;
  fLanded[0] = fLanded[1] = false;
  fImpact[0] = fImpact[1] = 0;
  if (!ropeFrozen && lightNet) {
    // 联机普通绳：外力/张力/脱手判定按整帧 dt 只算一次（逐子步重复调用只会反复路由+分配，拖慢主循环）
    rope.applyForces(dt, P1, P2, world);
    if (P1.dragged) P1._ropeDragT = time;
    if (P2.dragged) P2._ropeDragT = time;
  }
  for (let s = 0; s < steps; s++) {
    if (mode === 'duo' && !Net.connected && !netEverOnline) {
      // 本地双人测试：P2 的键位直接塞进 Net 的远程输入槽，
      // 这样 P2 走的就是「远程输入」通路，之后换成真 socket 不用改逻辑。
      Net.setRemoteInput(1, {
        left: Input.down('ArrowLeft'), right: Input.down('ArrowRight'),
        jumpHeld: Input.down('ArrowUp'), jumpPressed: Input.pressed('ArrowUp'),
        crawlHeld: Input.down('ArrowDown'), crawlPressed: Input.pressed('ArrowDown')
      });
    }
    if (!ropeFrozen && !lightNet) {
      rope.applyForces(h, P1, P2, world);
      // 计分：记录「正被绳子拖拽」的时刻（掉崖扣分时用来区分被队友带下去）
      if (P1.dragged) P1._ropeDragT = time;
      if (P2.dragged) P2._ropeDragT = time;
    }
    if (netOnline()) {
      // 联机：只本地模拟自己操控的角色，对方的身体位置由快照驱动（applyNetState）
      const lp = netLocalPlayer();
      const rp = netRemotePlayer();
      standOnRemote(lp, rp, 0, false);         // 先让「站在对方头上」生效，跳跃/土狼时间才对
      lp.update(h, world);
      noteP(lp);
    } else {
      P1.update(h, world);
      noteP(P1);
      P2.update(h, world);
      noteP(P2);
      separatePlayers(P1, P2, h);
    }
    // 联机普通绳：道具/机关/怪兽按整帧 dt 更新一次（见循环后）；单机/弹性绳保持每子步
    if (!lightNet) updateProps(h);
    // 联机时不能用「两人一起回拉」的版本：对方身体下一帧会被快照覆盖，
    // 等于只回拉了一半，绳子看起来就能被无限拉长。这里只约束本地角色（见下）。
    if (!netOnline() && !ropeFrozen) rope.enforceLimit(P1, P2, world);
  }
  if (lightNet) {
    // 道具/机关/怪兽：每帧 1 次（dt 过大时拆成 2 次半步，保证木箱/怪兽落点与机关判定精度）
    if (dt > 1 / 40) { updateProps(dt * 0.5); updateProps(dt * 0.5); }
    else updateProps(dt);
  }
  Net.endFrame();
  if (netOnline()) {
    applyNetState(dt);
    if (!ropeFrozen) {
      const lp = netLocalPlayer();
      const rp = netRemotePlayer();
      standOnRemote(lp, rp, dt, true);     // 快照到位后再踩一次，带位移跟随
      noteP(lp);
      separateLocal(lp, rp, world);        // 软分离：两人重叠时把本地轻轻推开（不推远端快照）
      // 反过来：对方正踩在我头上时，我也要被压扁（双方都看得到同一效果）
      if (stompedBy(rp, lp)) lp.squashWant = true;
      // 用「同步后的双方位置」算绳长，只回拉自己 → 两端看到的长度一致，也拉不长
      rope.enforceLimitLocal(lp, rp, world);
    }
    // 离散动作事件（evt）：起跳/落地当帧立即发（不等状态节拍）；对端收到立刻播动作，快照没跟上时做短暂抛物线预演。
    // 顺序：先发输入（起跳按下边沿 → 对端先知道 jumpHeld/_jumpIntentT），再发 evt，最后才是状态包。
    sendNetInput(dt);
    {
      const li = netLocalPlayer() === P2 ? 1 : 0;
      if (fJumped[li]) sendNetEvt('j', netLocalPlayer(), 0);
      if (fLanded[li] && levelT > 0.25) sendNetEvt('l', netLocalPlayer(), fImpact[li]);
    }
    // 输入变化立即发；状态包按自己的节拍（30~60Hz，离散状态变了最多等 1/33s 补发；起跳/落地边沿当帧发）— 输入/状态分开计费，不重复广播
    sendNetState(dt);
  } else {
    // 本地双人 / 单机：没有联机滞后，关闭绳长预判
    rope.setLead(-1, 0, 0);
    // 本地双人：踩稳之后两人的包围盒刚好贴合、不再重叠，
    // 这里用「头顶带」近距判定维持压扁状态，直到对方离开头顶
    if (stompedBy(P2, P1)) P1.squashWant = true;
    if (stompedBy(P1, P2)) P2.squashWant = true;
  }
  rope.updateVisual(dt, P1, P2, world);

  // 把本帧汇总到的动作事件写回（给下面的音效与 updateFx 用）
  P1.jumped = fJumped[0]; P2.jumped = fJumped[1];
  P1.mantled = fMantled[0]; P2.mantled = fMantled[1];
  P1.justLanded = fLanded[0]; P2.justLanded = fLanded[1];
  P1.impact = fImpact[0]; P2.impact = fImpact[1];

  updateFx(dt);       // 起跳/落地小尘土、小冲击环、空中残影
  updateMoods(dt);    // 危险/用力表情强度（交给 Render.face 画）

  if (P1.jumped) { Sfx.jump(); P1.jumped = false; mutterOnAction(0, 'jump', 0.4); }
  if (P2.jumped) { Sfx.jump(); P2.jumped = false; mutterOnAction(1, 'jump', 0.4); }
  if (P1.mantled || P2.mantled) { Sfx.mantle(); }

  // —— 动作音效：落地 / 起身 / 脚步（含不同地面材质）/ 贴墙爬行 / 被绳子拖拽 ——
  for (let i = 0; i < 2; i++) {
    const p = i ? P2 : P1;
    // 联机中被快照驱动的对方：爬行/落地/脚步状态会随网络抖动高频翻转，
    // 这些「动作细节音」只在本地操控的角色身上发声，否则会连成一片电流声
    const remoteByNet = netOnline() && p.remote;
    if (p.justLanded) {
      p.justLanded = false;
      if (!remoteByNet) Sfx.land(p.impact, groundKind(p));
    }
    if (remoteByNet) {
      prevCrawl[i] = p.crawling;
      prevClimb[i] = false;
      climbT[i] = 0;
      stepT[i] = 0;
      continue;
    }
    const onWall = !!(p.climbingWall || (p.falling && p.cling));
    if (prevCrawl[i] && !p.crawling) Sfx.standUp();
    if (!prevCrawl[i] && p.crawling && !onWall) Sfx.crawl();
    prevCrawl[i] = p.crawling;

    // 贴墙爬行：刚抓上墙「啪嗒」一下；持续攀爬 / 贴墙下滑每 0.25s 一声轻「沙」
    if (onWall) {
      if (!prevClimb[i]) { Sfx.climbGrab(); climbT[i] = 0; }
      climbT[i] += dt;
      if (climbT[i] >= 0.25) {
        climbT[i] = 0;
        Sfx.climb(groundKind(p));
      }
    } else {
      climbT[i] = 0;
    }
    prevClimb[i] = onWall;

    const moving = p.onGround && !p.falling && Math.abs(p.vx) > 22;
    if (!moving) { stepT[i] = 0; continue; }
    stepT[i] += dt;
    // 步频放慢：走路 0.26~0.32s 一步、爬行 0.3s 一步，音量轻，避免吵
    const gap = p.crawling ? 0.3 : Math.max(0.26, 0.34 - Math.abs(p.vx) / 1400);
    if (stepT[i] >= gap) {
      stepT[i] = 0;
      Sfx.step(groundKind(p), p.crawling);
    }
  }

  // —— 被踩压扁：平滑贴近目标，只在「从没踩到踩上」的边沿放一次滑稽音效 ——
  // 联机时对方位置来自快照，「踩/没踩」会高频抖动，所以这里做三重保护：
  //  ① 连续踩稳 90ms 才判定为一次踩踏（边沿触发，不接受抖动）
  //  ② 解除后要真正离开才重新武装（prevSquash 记录上一帧状态）
  //  ③ 全局 450ms 冷却，两台角色同时被踩也只响一声
  invulnGuard(dt);   // 无敌结束前的安全兜底（在无敌计时递减之前判定）
  for (let i = 0; i < 2; i++) {
    const p = i ? P2 : P1;
    const want = !!p.squashWant;
    if (want) {
      p.squashOnT = (p.squashOnT || 0) + dt;
      p.squashHold = 0.16;                       // 视觉迟滞：短暂丢失判定也不立刻弹回
    } else {
      p.squashOnT = 0;
      p.squashHold = Math.max(0, (p.squashHold || 0) - dt);
    }
    const on = want || p.squashHold > 0;
    p.squashVis += ((on ? 1 : 0) - p.squashVis) * Math.min(1, 9 * dt);
    if (p.squashVis < 0.01) p.squashVis = 0;
    if (!want) {
      prevSquash[i] = false;                     // 真正离开才算解除，下一轮踩踏才重新武装
    } else if (p.squashOnT >= 0.09 && !prevSquash[i]) {
      prevSquash[i] = true;                      // 踩稳了：本次踩踏只记一次
      if (stompCd <= 0) {
        Sfx.stomp();
        stompCd = 0.45;
      }
      mutterOnAction(i, 'squash', 0.65);         // 被踩扁了，偶尔嘀咕一句
    }
    // 无敌计时：两边都走本地时间，闪烁与免疫到点结束
    if (p.invuln > 0) p.invuln = Math.max(0, p.invuln - dt);
  }
  stompCd = Math.max(0, stompCd - dt);
  // 普通绳：被绳子拖拽时保留原有音效；弹性绳模式不播绷紧/震动类音效，只用绳子的颜色变化表现拉力
  if (rope.pulling && !rope.elastic) Sfx.drag();

  enterFalling();
  // 计分：坠落起始时刻在 enterFalling / applyNetState 的状态变化事件里记录，这里不再每帧遍历双方
  if (P1.rescued || P2.rescued) {
    if (P1.rescued) P1._fallAt = null;
    if (P2.rescued) P2._fallAt = null;
    P1.rescued = false;
    P2.rescued = false;
    Sfx.rescue();
    tipDir.event('rescue');
  }
  if (checkFail(dt)) {
    refreshTip();
    Input.endFrame();
    return;
  }

  collectCakes();
  checkCheckpoint();
  updateMutters(dt);

  // 刚进关的 0.4 秒内不判定到达，避免出生点附近的判定误差导致「一进去就通关」
  if (levelT > 0.4) {
    if (world.inGoal(P1) && !P1.arrived) Sfx.goal();
    if (world.inGoal(P2) && !P2.arrived) Sfx.goal();
    if (world.inGoal(P1)) P1.arrived = true;
    if (world.inGoal(P2)) P2.arrived = true;
  }
  if (P1.arrived && P2.arrived) {
    Sfx.clear();
    controlsEl.classList.remove('playing');
    showSysbar(false);
    hideChat();
    const got = cakes.filter((c) => c.got).length;
    recordClear(levelIndex, got);
    if (levelIndex + 1 >= LEVELS.length) {
      state = 'win';
      bannerShow(`
        <h1>全部通关！</h1>
        <p>${elasticMode ? '弹性绳模式' : '普通绳模式'} · ${LEVELS.length} 关走完 · 蛋糕 <b>★${totalStars()}</b>/${LEVELS.length * CAKES_PER_LEVEL}</p>
        <div class="modes">
          <button class="mode solo" data-act="again">再玩一次</button>
          <button class="mode duo" data-act="select">选关</button>
        </div>`);
    } else {
      state = 'clear';
      bannerShow(`
        <h1>过关！</h1>
        <p>${LEVELS[levelIndex].name} · 蛋糕 ${got}/${CAKES_PER_LEVEL} ${starText(got)} · 失败 ${deaths} 次</p>
        <p class="keys">${elasticMode ? '弹性绳模式' : '普通绳模式'} · 已解锁第 ${Math.min(LEVELS.length, levelIndex + 2)} 关</p>
        <div class="modes">
          <button class="mode solo" data-act="next">下一关</button>
          <button class="mode duo" data-act="select">选关</button>
        </div>`);
      // 计分：本端刚过关时已收到对方的结算通知 → 立刻补播 MVP 结算小动画
      if (mvpPending === levelIndex + 1) {
        const pn = mvpPending;
        mvpPending = -1;
        startMvp(pn, { sync: false });
      }
    }
    Input.endFrame();
    return;
  }

  // 相机：拖动小地图看关卡时直接停在拖动位置；否则跟随角色（有人坠落时偏向坠落者）
  if (mmPan) {
    cam.x = mmPan.x - view.w / 2;
    cam.y = mmPan.y - view.h / 2;
    clampCam();
    // 镜头被关卡边界钳制后回填，免得小地图上的框和手指脱节
    mmPan.x = cam.x + view.w / 2;
    mmPan.y = cam.y + view.h / 2;
  } else {
    let focusX = centerX();
    let focusY = camFocusY();
    if (P1.falling || P2.falling) {
      const f = P1.falling ? P1 : P2;
      const o = P1.falling ? P2 : P1;
      focusX = o.cx * 0.34 + f.cx * 0.66;
      focusY = o.cy * 0.3 + f.cy * 0.7;
    }
    const tx = focusX - view.w / 2;
    const ty = focusY - view.h / 2 - 10;
    // 查看结束回正时慢一点，像镜头自己滑回角色身上
    const back = mmReturnT > 0;
    const kx = 1 - Math.exp(-(back ? 3.6 : 9) * dt);
    const ky = 1 - Math.exp(-(back ? 2.8 : 5) * dt);
    cam.x += (tx - cam.x) * kx;
    cam.y += (ty - cam.y) * ky;
    clampCam();
    if (back) {
      mmReturnT = Math.max(0, mmReturnT - dt);
      if (mmReturnT === 0) mmFree = false;   // 回正结束，小地图恢复跟随取景
    }
  }

  tipDir.tick(dt, {
    world,
    rope,
    players: PLAYERS_PAIR,
    monsters,
    crates,
    mode,
    levelDef: LEVELS[levelIndex]
  });
  refreshTip();

  Input.endFrame();
}

function render() {
  // 背板 → 屏幕的缩放：世界单位固定映射，屏幕更宽只会多显示，不会拉伸
  const s = cvs.width / view.w;
  ctx.setTransform(s, 0, 0, s, 0, 0);
  ctx.imageSmoothingEnabled = true;
  ctx.fillStyle = '#0b0e18';
  ctx.fillRect(0, 0, view.w, view.h);

  // 背景用「高度恒为 270 单位」的屏幕空间，屏幕变宽时只是多画一点
  const sb = cvs.height / 270;
  const bw = cvs.width / sb;

  // 启动页 / 主菜单 / 联机大厅 / 选关：画各自的专属背景，不再把上一局的世界残留在后面
  if (state === 'splash') {
    ctx.setTransform(sb, 0, 0, sb, 0, 0);
    Render.splash(ctx, time, bw, 270);
    splashRender(ctx, time);              // 传送门 + 绳子 + 可拖拽小动物 + 吐槽气泡
    return;
  }
  if (state === 'select') {
    ctx.setTransform(sb, 0, 0, sb, 0, 0);
    Render.selectBackdrop(ctx, time, bw, 270, elasticMode);   // 普通绳暖金夜色 / 弹性绳青蓝主题
    return;
  }
  if (state === 'menu' || state === 'lobby') {
    // 主菜单 / 联机大厅：动画夜空背景（极光 / 星星 / 流星 / 萤火虫 / 小狐小兔），不再是静态纯色
    ctx.setTransform(sb, 0, 0, sb, 0, 0);
    Render.menuBackdrop(ctx, time, bw, 270);
    return;
  }
  if (!world) return;

  ctx.setTransform(sb, 0, 0, sb, 0, 0);
  Render.background(ctx, LEVELS[levelIndex], cam, time, bw, 270);

  // 世界层（世界坐标）
  ctx.setTransform(s, 0, 0, s, 0, 0);
  const shx = shake > 0 ? (Math.random() - 0.5) * shake : 0;
  const shy = shake > 0 ? (Math.random() - 0.5) * shake : 0;

  ctx.save();
  // 不做取整：取整会让镜头在亚像素位置上「跳格」，看起来就是画面抖
  ctx.translate(-cam.x + shx, -cam.y + shy);

  Render.abyss(ctx, world, cam, view);
  Render.blocks(ctx, world, cam, time);
  arrivedPair[0] = !!P1.arrived;
  arrivedPair[1] = !!P2.arrived;
  Render.goal(ctx, world, time, arrivedPair);
  for (const cp of world.cps) Render.checkpoint(ctx, cp, cp.on, time);
  for (const c of cakes) Render.cake(ctx, c, time);
  for (const cr of crates) Render.crate(ctx, cr, time);
  for (const m of monsters) Render.monster(ctx, m, time);
  Render.fx(ctx, fxParts, fxRings);
  Render.ghosts(ctx, P1, time);
  Render.ghosts(ctx, P2, time);
  Render.player(ctx, P1, time);
  Render.player(ctx, P2, time);
  Render.eatFx(ctx, P1, time);
  Render.eatFx(ctx, P2, time);
  if (bubble[0]) drawBubble(ctx, P1, bubble[0]);
  if (bubble[1]) drawBubble(ctx, P2, bubble[1]);
  if (P1.falling) Render.fallMarker(ctx, P1, time);
  if (P2.falling) Render.fallMarker(ctx, P2, time);
  if (rope) rope.draw(ctx);

  ctx.restore();

  // 覆盖层回到屏幕空间
  ctx.setTransform(sb, 0, 0, sb, 0, 0);
  if (P1.falling || P2.falling) {
    if (fallGradBw !== bw || !fallGrad) {
      fallGradBw = bw;
      fallGrad = ctx.createRadialGradient(bw / 2, 135, 130, bw / 2, 135, 380);
      fallGrad.addColorStop(0, 'rgba(255,120,80,0)');
      fallGrad.addColorStop(1, 'rgba(80,20,16,.13)');
    }
    ctx.fillStyle = fallGrad;
    ctx.fillRect(0, 0, bw, 270);
  }

  if (flash > 0) {
    ctx.fillStyle = 'rgba(255,90,90,' + (flash * 0.4) + ')';
    ctx.fillRect(0, 0, bw, 270);
  }

  const prog = Math.max(0, Math.min(1, centerX() / world.width));
  ctx.fillStyle = 'rgba(255,255,255,.10)';
  ctx.fillRect(0, 267, bw, 3);
  ctx.fillStyle = 'rgba(255,212,121,.55)';
  ctx.fillRect(0, 267, bw * prog, 3);

  drawMinimap();
}

function viewportSize() {
  const de = document.documentElement;
  const iw = window.innerWidth || (de && de.clientWidth) || 0;
  const ih = window.innerHeight || (de && de.clientHeight) || 0;
  const vv = window.visualViewport;
  if (vv && vv.width > 0 && vv.height > 0) {
    // 双指放大（正常锁定 1:1 不会发生）时按真实可视区域，避免画面溢出屏幕
    if ((vv.scale || 1) > 1.01) return { w: vv.width, h: vv.height };
    if (!(iw > 0 && ih > 0)) return { w: vv.width, h: vv.height };
    // 方向一致且可视视口更大时采用它（地址栏收起/展开动画里 inner 可能慢半拍）；
    // 方向不一致说明旋转尚未同步，仍以布局视口为准，避免把横竖两个方向的宽高拼错
    const ar = iw / ih;
    const vr = vv.width / vv.height;
    const sameDir = Math.abs(ar - vr) <= Math.max(ar, vr) * 0.25;
    if (sameDir && vv.width * vv.height > iw * ih) return { w: vv.width, h: vv.height };
  }
  return { w: iw, h: ih };
}

// 键盘（输入法）弹出时，可视视口会骤减：这时绝不能重排游戏，
// 否则整块画面会被「压扁」。这里记住键盘弹出前的尺寸，键盘期间一律沿用。
let viewLockW = 0;
let viewLockH = 0;

// 判断「这次 resize 是不是键盘引起的」：宽度没变、高度突然少了一大截
function keyboardShrunk(w, h) {
  if (!viewLockW || !viewLockH) return false;
  if (Math.abs(w - viewLockW) > 10) return false;             // 宽度变了 = 真的窗口/旋转变化
  return h < viewLockH - 120 || h < viewLockH * 0.75;
}

function resize(force) {
  const vp = viewportSize();
  let w = vp.w;
  let h = vp.h;
  if (!force && keyboardShrunk(w, h)) {
    // 键盘弹出：锁住键盘前的尺寸，画面保持原比例，键盘直接盖在下方
    w = viewLockW;
    h = viewLockH;
  } else {
    viewLockW = w;
    viewLockH = h;
  }
  // 向上取整到整数 CSS 像素：避免 844.4 这类小数视口在右侧/底部漏出 1px 背景缝
  w = Math.max(1, Math.ceil(w - 0.01));
  h = Math.max(1, Math.ceil(h - 0.01));
  const stage = document.getElementById('stage');
  const appEl = document.getElementById('app');
  if (appEl) {
    // 键盘期间也要锁住外层，避免它被浏览器压小后裁掉舞台；始终锚定左上角，不做居中/右对齐
    appEl.style.left = '0px';
    appEl.style.top = '0px';
    appEl.style.width = w + 'px';
    appEl.style.height = h + 'px';
  }

  // 画布铺满整个屏幕（不留黑边），世界按「至少看到 MIN 区域」换算缩放
  stage.style.left = '0px';
  stage.style.top = '0px';
  stage.style.width = w + 'px';
  stage.style.height = h + 'px';
  const worldScale = Math.min(w / MIN_WW, h / MIN_WH);
  view.w = w / worldScale;
  view.h = h / worldScale;
  stage.style.fontSize = (Math.max(11, Math.min(24, h * 0.036))) + 'px';

  // 高清：画布实际像素跟随屏幕密度（最多 3 倍），配合平滑矢量绘制消除马赛克
  const dpr = Math.min(3, window.devicePixelRatio || 1);
  const pw = Math.max(1, Math.round(w * dpr));
  const ph = Math.max(1, Math.round(h * dpr));
  if (cvs.width !== pw || cvs.height !== ph) { cvs.width = pw; cvs.height = ph; }

  // 右下三键整体放大 1.5 倍（原 max(44, min(64, h×0.185)) → 线性系数 ×1.5、上限 96px、下限 64px），手指更好按
  const act = Math.round(Math.max(64, Math.min(96, h * 0.2775)));
  const dial = Math.round(Math.max(74, Math.min(108, h * 0.29)));
  const knob = Math.round(dial * 0.44);
  // 三键的圆面 / 热区尺寸都在 CSS 里从 --act 派生（--act-j / --act-c / --act-s、--hit-j / --hit-c / --hit-s）

  const setVar = (k, v) => document.documentElement.style.setProperty(k, v + 'px');
  setVar('--dial', dial);
  setVar('--knob', knob);
  setVar('--act', act);

  // 控件层铺满整个屏幕（按钮本身用安全区避让刘海与手势条）
  controlsEl.style.left = '0px';
  controlsEl.style.top = '0px';
  controlsEl.style.width = w + 'px';
  controlsEl.style.height = h + 'px';

  clampCam();
  sizeMinimap();
  renderScore(true);                     // 视口变化后字号/小地图尺寸都变了：同步计分牌尺寸（--sc-h），聊天区跟着避让
  updateRotate();
  if (tr.active) drawTransitPreview();   // 过场中旋转/缩放：按新尺寸重画关卡预览
}

// —— 竖屏提示 + 横屏锁定 ——
let forcePortrait = false;
const rotateEl = document.getElementById('rotate');

function isTouchDevice() {
  return (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) || navigator.maxTouchPoints > 0;
}
function updateRotate() {
  const { w, h } = viewportSize();
  const need = isTouchDevice() && !forcePortrait && h > w + 40;
  rotateEl.classList.toggle('on', need);
}
async function lockLandscape() {
  try {
    const root = document.documentElement;
    if (!document.fullscreenElement && root.requestFullscreen) {
      await root.requestFullscreen({ navigationUI: 'hide' });
    }
  } catch (_) { /* 不支持全屏就跳过 */ }
  try {
    if (screen.orientation && screen.orientation.lock) await screen.orientation.lock('landscape');
  } catch (_) { /* iOS 等不支持锁定，只能手动旋转 */ }
}

// 屏幕旋转（现代 API）：旋转是按新尺寸重排，必须强制
function refreshAfterOrientation() {
  resize(true);
  setTimeout(() => resize(true), 90);
  setTimeout(() => resize(true), 260);
  setTimeout(() => resize(true), 650);
}
window.addEventListener('resize', () => resize());
if (window.visualViewport) {
  window.visualViewport.addEventListener('resize', () => resize());
  // 浏览器地址栏/状态栏显隐、软键盘弹出会让 visualViewport 位移：缩放锁 1:1 时重新贴合真实视口
  window.visualViewport.addEventListener('scroll', () => {
    if ((window.visualViewport.scale || 1) <= 1.01) resize();
  });
}
window.addEventListener('orientationchange', refreshAfterOrientation);
if (screen.orientation && screen.orientation.addEventListener) {
  screen.orientation.addEventListener('change', refreshAfterOrientation);
}
// 切回前台 / 退出全屏 / 输入法收起后，浏览器可能已经把视口改过一轮，这里再对齐一次
window.addEventListener('pageshow', () => resize(true));
window.addEventListener('focus', () => resize());
window.addEventListener('fullscreenchange', () => {
  resize(true);
  setTimeout(() => resize(true), 160);
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) resize(true);
});
resize();

// —— 动态摇杆：左半屏任意位置按下即在指尖生成，只生效左右 ——
function initStick() {
  const zone = document.getElementById('stickZone');
  const stick = document.getElementById('stick');
  const knob = document.getElementById('knob');
  const stageEl = document.getElementById('stage');
  let pid = null;
  let ox = 0;
  let oy = 0;
  let radius = 40;
  let rect = { left: 0, top: 0 };

  const setKnob = (dx, dy) => {
    knob.style.transform = `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px))`;
  };
  const move = (e) => {
    let dx = (e.clientX - rect.left) - ox;
    let dy = (e.clientY - rect.top) - oy;
    const len = Math.hypot(dx, dy);
    if (len > radius) { dx = (dx / len) * radius; dy = (dy / len) * radius; }
    setKnob(dx, dy);
    // 上下只做视觉缓冲：推得越靠上下，横向略作阻尼，手感更顺
    const damp = 1 - 0.22 * Math.min(1, Math.abs(dy) / radius);
    const eff = dx * damp;
    const th = Math.max(4, radius * 0.22);
    if (eff < -th) { Input.press('KeyA'); Input.release('KeyD'); }
    else if (eff > th) { Input.press('KeyD'); Input.release('KeyA'); }
    else { Input.release('KeyA'); Input.release('KeyD'); }
  };
  const dialValue = () => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--dial')) || 96;
  const place = (x, y) => {
    const w = stick.offsetWidth || 120;
    const h = stick.offsetHeight || 120;
    radius = (dialValue() + 26) / 2 - 12;
    // 底座整体留在屏幕内：贴着屏幕最左/最下按下去也完整显示，
    // 滑块推到最大左移也不会被屏幕边界裁掉
    const knobR = (knob.offsetWidth || 42) / 2;
    const padX = Math.max(w / 2, radius + knobR) + 3;
    const padY = Math.max(h / 2, radius + knobR) + 3;
    const vw = rect.width || window.innerWidth || 0;
    const vh = rect.height || window.innerHeight || 0;
    x = Math.min(Math.max(x, padX), Math.max(padX, vw - padX));
    y = Math.min(Math.max(y, padY), Math.max(padY, vh - padY));
    ox = x; oy = y;
    stick.style.left = (x - w / 2) + 'px';
    stick.style.top = (y - h / 2) + 'px';
    stick.classList.add('on', 'active');
    setKnob(0, 0);
  };
  const end = () => {
    pid = null;
    stick.classList.remove('on', 'active');
    setKnob(0, 0);
    Input.release('KeyA');
    Input.release('KeyD');
  };

  zone.addEventListener('pointerdown', (e) => {
    if (state !== 'play' || pid !== null) return;
    // 小地图方框自己处理按住拖动：落点在小地图方框内就别生成摇杆，免得抢走触摸
    // 方框外（包括方框所在容器的其余部分）一律照常生成摇杆
    const mmEl = document.getElementById('mm') || document.getElementById('minimap');
    const mr = mmEl && mmEl.getBoundingClientRect ? mmEl.getBoundingClientRect() : null;
    if (mr && mr.width > 0 &&
        e.clientX >= mr.left && e.clientX <= mr.right &&
        e.clientY >= mr.top && e.clientY <= mr.bottom) return;
    const t = e.target;
    if (t && t.closest && t.closest('#sysbar,#chatbar,#chatlog,#emopanel')) return;
    e.preventDefault();
    Sfx.unlock();
    pid = e.pointerId;
    try { zone.setPointerCapture(pid); } catch (_) { /* 忽略 */ }
    rect = stageEl.getBoundingClientRect();
    place(e.clientX - rect.left, e.clientY - rect.top);
    move(e);
  });
  zone.addEventListener('pointermove', (e) => {
    if (pid === null || e.pointerId !== pid) return;
    e.preventDefault();
    move(e);
  });
  for (const t of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    zone.addEventListener(t, (e) => { if (pid === e.pointerId) end(); });
  }
  window.addEventListener('blur', end);
  window.addEventListener('contextmenu', (e) => { if (state === 'play') e.preventDefault(); });
}

// —— 两个功能按钮：跳 / 爬行（+ 单人模式的切换角色） ——
function initButtons() {
  const bind = (elm, code, onPress) => {
    if (!elm) return;
    let pid = null;
    const press = (e) => {
      if (state !== 'play') return;
      e.preventDefault();
      pid = e.pointerId;
      try { elm.setPointerCapture(pid); } catch (_) { /* 忽略 */ }
      Sfx.unlock();
      if (!onPress || !onPress()) Input.press(code);
      elm.classList.add('on');
    };
    const release = (e) => {
      if (pid !== null && e.pointerId !== pid) return;
      pid = null;
      Input.release(code);
      elm.classList.remove('on');
    };
    elm.addEventListener('pointerdown', press);
    elm.addEventListener('pointerup', release);
    elm.addEventListener('pointercancel', release);
    elm.addEventListener('lostpointercapture', release);
    elm.addEventListener('contextmenu', (e) => e.preventDefault());
    elm.addEventListener('dragstart', (e) => e.preventDefault());
  };
  bind(document.getElementById('btnJump'), 'KeyW');
  // 爬行按钮带上下文：木箱旁边先「拿取」，抱着箱子时是「投掷」
  bind(document.getElementById('btnCrawl'), 'KeyS', doAction);

  const sw = document.getElementById('btnSwitch');
  sw.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (state === 'play') switchActive();
  });
}

const _btnRefs = { jump: null, crawl: null, label: null, onJ: null, onC: null, ctx: null, kindAt: -1, kindVal: '' };
function syncButtons() {
  const R = _btnRefs;
  if (!R.jump) {
    R.jump = document.getElementById('btnJump');
    R.crawl = document.getElementById('btnCrawl');
    if (R.crawl) R.label = R.crawl.querySelector('span');
  }
  const bj = R.jump, bc = R.crawl;
  if (!bj || !bc) return;
  const onJ = Input.down('KeyW') || (mode === 'duo' && Input.down('ArrowUp'));
  const onC = Input.down('KeyS') || (mode === 'duo' && Input.down('ArrowDown'));
  if (onJ !== R.onJ) { bj.classList.toggle('on', onJ); R.onJ = onJ; }
  if (onC !== R.onC) { bc.classList.toggle('on', onC); R.onC = onC; }
  if (state === 'play') {
    // 默认是「爬行剪影」图标；靠近木箱/抱着木箱时才切成「拿取 / 投掷」文字
    // actionKind 需要扫描附近木箱：节流到 0.1 秒一次（抱箱状态变化时立即重算），不再每帧遍历
    const me = activePlayer();
    const hold = !!me.holdCrate;
    if (R.kindAt < 0 || hold !== R.hold || time - R.kindAt >= 0.1) {
      R.kindAt = time;
      R.hold = hold;
      R.kindVal = actionKind(me);
    }
    const kind = R.kindVal;
    const text = kind === 'grab' ? '拿取' : (kind === 'throw' ? '投掷' : '');
    if (R.label && R.label.textContent !== text) R.label.textContent = text;
    const ctx = kind !== 'crawl';
    if (ctx !== R.ctx) { bc.classList.toggle('ctx', ctx); R.ctx = ctx; }
  }
}

// —— 局内按钮：返回选关 / 复位 / 麦克风 / 听筒 / 文字聊天 ——
function initSysbar() {
  const bar = document.getElementById('sysbar');
  if (!bar) return;
  bar.addEventListener('pointerdown', (e) => {
    const t = e.target.closest && e.target.closest('[data-sys],[data-chat]');
    if (!t) return;
    e.preventDefault();
    e.stopPropagation();
    const sys = t.dataset.sys;
    const chat = t.dataset.chat;
    if (sys === 'back') {
      if (state === 'play' || state === 'clear' || state === 'win') {
        Sfx.uiOpen();
        hideChat();
        showSelect(mode);
      }
    } else if (sys === 'reset') {
      softReset();
    } else if (sys === 'mute') {
      toggleMute();
    } else if (sys === 'bgm') {
      toggleBgm();
    } else if (chat === 'mic') {
      if (micOn) setMic(false);              // 关闭：直接生效，不再确认
      else if (mode === 'duo') openMicConfirm();   // 开启：必须先确认
    } else if (chat === 'spk') {
      setHear(!spkOn);
    } else if (chat === 'text') {
      openChat();
    } else if (chat === 'emoji') {
      // 再点一次已打开的表情按钮 = 收起（灯灭）
      const ep = document.getElementById('emopanel');
      if (ep && !ep.classList.contains('hidden')) hideEmoji();
      else openEmoji();
    }
  });

  const cbar = document.getElementById('chatbar');
  if (cbar) {
    cbar.addEventListener('pointerdown', (e) => {
      const t = e.target.closest && e.target.closest('[data-chat]');
      e.stopPropagation();
      if (!t) return;
      e.preventDefault();
      if (t.dataset.chat === 'send') sendChat();
      else if (t.dataset.chat === 'close') hideChat();
    });
  }
  // 表情面板：和文字条完全独立，点任意表情立即发送并自动收起
  const eb = document.getElementById('emopanel');
  if (eb) {
    eb.addEventListener('pointerdown', (e) => {
      const t = e.target.closest && e.target.closest('[data-emoji],[data-chat]');
      e.stopPropagation();
      if (!t) return;
      e.preventDefault();
      if (t.dataset.chat === 'close') hideEmoji();
      else if (t.dataset.emoji != null) sendEmoji(Number(t.dataset.emoji));
    });
  }
  const inp = document.getElementById('chatInput');
  if (inp) {
    inp.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); sendChat(); }
      else if (e.key === 'Escape') hideChat();
    });
    // 键盘收起后重新量一次尺寸，画面立即回到键盘前的比例
    inp.addEventListener('blur', () => setTimeout(() => resize(), 150));
  }
}

// 对端离散动作事件（evt）：起跳 / 落地是一次性动作，不走插值也不等状态包——
// 收到立刻打标记（updateFx 当帧就播起跳拉伸+尘土、落地压扁+冲击环与起跳音效）；
// 若此刻画面里对端还在地上（起跳快照还没到/状态包节拍间隔），用事件里的速度做短暂抛物线预演，
// 等快照采样出现上升速度/坠落即无缝交还（见 applyNetState 的起跳预演）。
function netEvt(m) {
  if (!m || !netOnline()) return;
  if (Number(m.lv) !== levelIndex) return;                                   // 上一关/下一关的在途事件：不串局
  const ep = (m.ep != null) ? (Number(m.ep) & 3) : -1;
  if (ep >= 0 && netPeerEpoch >= 0 && ep !== (netPeerEpoch & 3)) return;     // 复活前的旧代事件：作废
  const seq = Number(m.seq) | 0;
  if (seq > 0) {
    if (seq <= netEvtPeerSeq) return;                                        // 重复/乱序事件
    netEvtPeerSeq = seq;
  }
  const p = netRemotePlayer();
  if (!p || !p.remote) return;
  if (m.k === 'j') {
    p._evtJump = true;
    const vy = Number(m.vy);
    const ex = Number(m.x), ey = Number(m.y);
    // 只有「事件位置离当前画面上的对端不远」才预演，避免过期在途事件把角色拉飞
    if (Number.isFinite(vy) && vy < -120 && Number.isFinite(ex) && Number.isFinite(ey) &&
        Math.abs(ex - p.x) < 120 && Math.abs(ey - p.y) < 80) {
      p._jumpPred = { t: 0, y: p.y, vy };
    }
  } else if (m.k === 'l') {
    p._evtLand = true;
    const im = Number(m.im);
    p._evtLandImp = Number.isFinite(im) ? Math.max(0.2, Math.min(0.62, im)) : 0.3;
    p._jumpPred = null;
  }
}

// —— 麦克风确认弹窗 + 联机聊天消息接收 ——
function initConfirm() {
  const d = document.getElementById('confirm');
  if (!d) return;
  d.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
    const t = e.target.closest && e.target.closest('[data-confirm]');
    if (!t) { e.preventDefault(); return; }   // 点空白处不误关
    e.preventDefault();
    if (t.dataset.confirm === 'yes') {
      closeMicConfirm();
      setMic(true);
    } else {
      closeMicConfirm();
      voiceToast('麦克风没有开启', false);
    }
  });
}

function initNetChat() {
  // 对方发来的文字：直接进聊天区
  Net.on(Net.MSG.CHAT, (p) => {
    if (!p || !p.text) return;
    pushChat('them', '队友', escapeHtml(String(p.text).slice(0, 40)));
    Sfx.uiTick();
  });
}

// —— 联机事件：房间状态 / 关卡同步 / 蛋糕 / 复活点 / 表情 ——
// 表情是一套「带名字的小图标」，发送后会在角色头顶冒泡，对方也看得到
const EMOJIS = [
  { ch: '😂', n: '笑哭' },
  { ch: '😍', n: '好耶' },
  { ch: '👍', n: '点赞' },
  { ch: '🙏', n: '求助' },
  { ch: '😭', n: '救命' },
  { ch: '❤️', n: '爱你' }
];
// 头顶气泡：0 = 小狐（房主），1 = 小蛙（客人）
//  · 表情气泡 { ch, t }          —— 点表情面板发送
//  · 嘀咕文字气泡 { text, t, dur } —— 角色按场景/动作自己冒出来
const bubble = [null, null];

function showBubble(slot, ch) {
  const i = slot === 1 ? 1 : 0;
  bubble[i] = { ch, t: 2.4 };
}

function showSay(i, text, dur) {
  const s = String(text || '').slice(0, 18);
  if (!s) return;
  const d = dur || 3.2;
  bubble[i & 1] = { text: s, t: d, dur: d };
}

// 气泡画在世界坐标里（渲染时已平移到摄像机），跟着角色走
function drawBubble(ctx, p, b) {
  ctx.save();
  // —— 嘀咕文字气泡：圆角小白框 + 指向头顶的小尾巴，贴在头顶上方（爬行/攀爬时跟着压低）——
  if (b.text) {
    const dur = b.dur || 3.2;
    const fade = Math.min(0.5, dur * 0.35);
    const life = Math.max(0, Math.min(1, b.t / fade));
    ctx.globalAlpha = life;
    const cv = Math.max(p.crawlVis || 0, p.climbVis || 0);
    const fs = 7.4;
    ctx.font = '700 ' + fs + 'px "PingFang SC","Microsoft YaHei","Noto Sans SC",system-ui,sans-serif';
    let tw = 40;
    try { tw = ctx.measureText(b.text).width || 40; } catch (_) { /* 测量失败用默认宽度 */ }
    const maxW = 118;
    const bw = Math.min(maxW, tw) + 9;
    const bh = fs + 6.2;
    const headTop = p.y + p.h - (30.1 - 11.8 * cv);     // 角色视觉头顶（身体缩放 S=1.62 后的真实高度）
    const rise = Math.min(2.4, (dur - b.t) * 3.2);
    let bx = p.cx - bw / 2;
    if (cam && view) bx = Math.max(cam.x + 5, Math.min(cam.x + view.w - 5 - bw, bx));
    const by = headTop - bh - 6.4 - rise;
    const r = 4.2;
    const rr = () => {
      ctx.beginPath();
      if (ctx.roundRect) { ctx.roundRect(bx, by, bw, bh, r); return; }
      ctx.moveTo(bx + r, by);
      ctx.lineTo(bx + bw - r, by); ctx.quadraticCurveTo(bx + bw, by, bx + bw, by + r);
      ctx.lineTo(bx + bw, by + bh - r); ctx.quadraticCurveTo(bx + bw, by + bh, bx + bw - r, by + bh);
      ctx.lineTo(bx + r, by + bh); ctx.quadraticCurveTo(bx, by + bh, bx, by + bh - r);
      ctx.lineTo(bx, by + r); ctx.quadraticCurveTo(bx, by, bx + r, by);
      ctx.closePath();
    };
    // 尾巴（先画，让框体盖住接缝）
    const tx = Math.max(bx + r + 2.4, Math.min(bx + bw - r - 2.4, p.cx));
    ctx.beginPath();
    ctx.moveTo(tx - 2.3, by + bh - 0.2);
    ctx.lineTo(tx + 2.3, by + bh - 0.2);
    ctx.lineTo(tx, by + bh + 3.8);
    ctx.closePath();
    ctx.fillStyle = 'rgba(250,252,255,.96)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(28,38,62,.6)';
    ctx.lineWidth = 0.65;
    ctx.stroke();
    rr();
    ctx.fillStyle = 'rgba(250,252,255,.96)';
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#1c2740';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(b.text, bx + bw / 2, by + bh / 2 + 0.4, maxW);
    ctx.restore();
    return;
  }
  // —— 表情气泡（保持原样）——
  const life = Math.max(0, Math.min(1, b.t / 0.5));       // 最后 0.5s 淡出
  const rise = Math.min(4, (2.4 - b.t) * 3);
  ctx.globalAlpha = life;
  const cx = p.cx;
  const cy = p.y - 7 - rise;
  ctx.fillStyle = 'rgba(20,24,38,.72)';
  ctx.beginPath();
  ctx.arc(cx, cy, 8.6, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,.55)';
  ctx.lineWidth = 0.9;
  ctx.stroke();
  // 小尾巴，指向头顶
  ctx.fillStyle = 'rgba(20,24,38,.72)';
  ctx.beginPath();
  ctx.moveTo(cx - 2.4, cy + 7.4);
  ctx.lineTo(cx + 2.4, cy + 7.4);
  ctx.lineTo(cx, cy + 11.4);
  ctx.closePath();
  ctx.fill();
  ctx.font = '12px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",system-ui,sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(b.ch, cx, cy + 0.5);
  ctx.restore();
}

// 表情：本机立即冒泡 + 进聊天区；双人联机时同时发给服务端；单人模式纯本地不发
function sendEmoji(id) {
  hideEmoji();                                 // 点任意表情发送后，面板立即自动收起
  const e = EMOJIS[id] || EMOJIS[0];
  // 自己的气泡：联机冒在自己座位上；单人冒在当前操控的角色头上
  showBubble((mode === 'duo' && Net.connected) ? Net.role : activeIndex, e.ch);
  pushChat('emoji', '你', e.ch + ' ' + e.n);   // 本地先显示
  if (mode === 'duo') {
    if (!Net.send(Net.MSG.EMOJI, { mid: nextMid(), id })) {
      if (!chatHinted) { chatHinted = true; pushChat('sys', '', '对方不在房间里，表情只显示在你这边'); }
    }
  }
  Sfx.uiTick();
}

// —— 角色「嘀咕」：按场景/动作冒出的短台词气泡 ——
// 每个角色一套语气和口头禅；有全局冷却 + 随机间隔（8~20 秒）+ 关键动作触发，不刷屏。
// 联机：说话的一方用 Net.send('mutter', ...) 广播，服务端原样转发并带上 from（座位号），
// 对方收到后只在对应角色头顶显示，不改任何游戏状态。
const MUTTERS = {
  fox: {
    walk: ['小狐开路，跟上！', '尾巴都不是白长的～'],
    idle: ['歇会儿，尾巴都要打结了', '这关看着有点绕…'],
    jump: ['看我一跃！', '狐跃！'],
    crawl: ['狐也要钻洞的嘛', '贴地前进，别笑'],
    climb: ['爪爪抓牢啦', '往上爬，别松手！'],
    stomp: ['抱歉啦小怪兽～', '借你脑袋一用！'],
    squash: ['别、别踩我尾巴！', '扁了扁了…'],
    fall: ['啊啊啊——狐要飞了！', '绳子救命啊！'],
    cake: ['这蛋糕归我！', '甜！尾巴都翘了～'],
    respawn: ['没事没事，再来！', '狐没输，只是重来'],
    wait: ['喂，还活着吗？', '快点呀，尾巴都等直了'],
    crate: ['这箱子能搬能踩，万能！', '让我看看箱子里有没有吃的'],
    monster: ['前面有怪兽，小心点！', '怪兽来了，跳它头上！']
  },
  frog: {
    walk: ['呱呱，出门啦', '一蹦一跳，稳得很'],
    idle: ['呱…现状一切正常', '荷叶上歇一会儿'],
    jump: ['呱！起飞！', '一跳两丈高'],
    crawl: ['呱呱，贴地蛙泳', '前进前进，别管姿势'],
    climb: ['蛙式攀岩，懂？', '呱！爪到墙啦'],
    stomp: ['呱！借个力～', '对不住了，呱'],
    squash: ['呱…压成蛙饼了', '别踩！会扁的呱'],
    fall: ['呱啊啊——！', '绳子！绳子！呱！'],
    cake: ['呱！蛋糕到嘴！', '甜得呱呱叫'],
    respawn: ['呱，重来就重来', '没事，蛙最会弹'],
    wait: ['队友呢？呱？', '快跟上，再等就成老蛙了'],
    crate: ['有箱子，呱？搬它！', '箱子能砸怪兽，呱'],
    monster: ['呱！前面有怪兽', '别怕，跳上去跺它']
  },
  bunny: {
    walk: ['蹦蹦跳跳～', '耳朵先探路～'],
    idle: ['胡萝卜时间到了吗？', '长耳朵在听风～'],
    jump: ['蹦！', '耳朵都飞起来啦！'],
    crawl: ['耳朵收好，匍匐前进', '兔兔钻洞，别挤'],
    climb: ['长耳朵别卡住呀', '慢慢爬，别踩空～'],
    stomp: ['蹦到啦！用小脚丫', '对不起啦，小怪兽'],
    squash: ['耳朵压弯了啦！', '别踩我小脑袋！'],
    fall: ['啊啊啊耳朵朝下了！', '救命呀～蹦过头了'],
    cake: ['蛋糕比胡萝卜还甜！', '蹦！吃到啦～'],
    respawn: ['没事，兔兔最会蹦回来', '再来一次蹦蹦！'],
    wait: ['快一点呀～', '兔兔等得耳朵都耷拉了'],
    crate: ['咦，有个箱子～', '会不会藏在箱子里？'],
    monster: ['那边有怪兽！跳它头！', '兔兔有点怕，但可以跺它']
  },
  panda: {
    walk: ['慢慢走，不急', '团子滚起来～'],
    idle: ['要不要来根竹子…', '先坐扁一会儿'],
    jump: ['团子起飞！', '嘿咻，跳！'],
    crawl: ['熊猫团子，贴地滚', '匍匐前进，慢工出细活'],
    climb: ['一步一步慢慢爬', '团子也能上墙！'],
    stomp: ['踩到了，抱歉哦', '借力一下，谢谢'],
    squash: ['团子被压扁了…', '呼…扁团子一只'],
    fall: ['哎——掉下去了！', '绳子，麻烦拉一下…'],
    cake: ['哦？蛋糕！好耶', '团子快乐了'],
    respawn: ['没关系，慢慢再来', '团子重新出发'],
    wait: ['队友，慢慢来～', '团子等你哦'],
    crate: ['这里有个箱子', '箱子搬得动吗…嗯，搬得动'],
    monster: ['前面怪兽在打盹呢', '小声点，跳过它']
  },
  chick: {
    walk: ['叽叽！冲呀！', '小鸡腿跑得快！'],
    idle: ['叽？在等什么呀', '理理毛毛先'],
    jump: ['叽！扑腾扑腾！', '小小翅膀也能飞一点！'],
    crawl: ['叽，匍匐前进！', '毛毛别蹭脏呀'],
    climb: ['叽！爪爪抓住啦', '一步一步爬上去！'],
    stomp: ['叽！弹起来啦！', '小怪兽你醒醒呀'],
    squash: ['叽！压成小鸡饼了', '别踩毛毛呀！'],
    fall: ['叽啊啊——救命！', '翅膀不够用啦！'],
    cake: ['叽！蛋糕！好香！', '叽叽叽，吃掉啦'],
    respawn: ['叽！再来一次！', '小鸡不怕，冲！'],
    wait: ['队友队友，快跟上！', '叽，等得好饿呀'],
    crate: ['叽！有箱子！', '箱子箱子，搬它！'],
    monster: ['叽！怪、怪兽！', '跳上它头顶，叽！']
  },
  dog: {
    walk: ['汪汪！摇着尾巴出发～', '嗅嗅，前面有好玩的！'],
    idle: ['尾巴都摇酸啦，走不走？', '汪汪？在等你呢'],
    jump: ['汪！飞扑！', '摇尾巴助跑，跳！'],
    crawl: ['小狗钻洞，尾巴收好', '匍匐前进，嗅嗅嗅'],
    climb: ['爪子抓稳，往上爬！', '汪汪，快够到啦'],
    stomp: ['汪！借你头顶踩一下', '摇摇尾巴，对不住～'],
    squash: ['呜汪…压成小狗饼了', '别踩尾巴呀！'],
    fall: ['汪汪汪——救命！', '尾巴都吓直了！'],
    cake: ['汪汪！蛋糕好香！', '舔舔嘴，摇尾巴～'],
    respawn: ['汪！小狗又回来啦', '摇摇尾巴，再来一次'],
    wait: ['汪汪，快跟上呀！', '尾巴都等得垂下啦'],
    crate: ['嗅嗅，这箱子里有吃的？', '汪汪，搬箱子我在行'],
    monster: ['汪！前面有怪兽', '小狗不怕，跳它头！']
  }
};

const mutterCtl = [
  { next: 0, coolUntil: 0, last: '', prevCrawl: false, idleT: 0, crateAt: 0, monsterAt: 0 },
  { next: 0, coolUntil: 0, last: '', prevCrawl: false, idleT: 0, crateAt: 0, monsterAt: 0 }
];
let mutterGlobalCd = 0;

function mutterTypeOf(p) {
  return (p && p.pal && p.pal.type && MUTTERS[p.pal.type]) ? p.pal.type : 'fox';
}

// 触发一次嘀咕：统一冷却 + 文字气泡不叠话（表情气泡正显示时让位）
function tryMutter(i, cat, force) {
  const idx = i & 1;
  if (state !== 'play') return false;
  const p = idx ? P2 : P1;
  if (netOnline() && p.remote) return false;          // 联机时对方的嘀咕由对方的 mutter 消息驱动
  if (mutterGlobalCd > 0) return false;
  const cur = bubble[idx];
  if (cur && cur.text && cur.t > 0.9) return false;   // 正在说话，别叠
  if (cur && cur.ch && cur.t > 0.6) return false;     // 先把表情气泡显示完
  const ctl = mutterCtl[idx];
  if (!force && time < ctl.coolUntil) return false;
  const bank = MUTTERS[mutterTypeOf(p)][cat] || MUTTERS[mutterTypeOf(p)].walk;
  let line = bank[(Math.random() * bank.length) | 0];
  if (bank.length > 1 && line === ctl.last) line = bank[(bank.indexOf(line) + 1) % bank.length];
  ctl.last = line;
  ctl.coolUntil = time + (force ? 4.2 : 3.2);
  mutterGlobalCd = 1.4;
  showSay(idx, line, 3.2);
  if (netOnline() && Net.connected) Net.send('mutter', { mid: nextMid(), cat: cat || 'walk', text: line });
  return true;
}

// 关键动作触发（带概率，避免每次跳/每次吃都说话）
function mutterOnAction(i, cat, prob) {
  if (Math.random() > (prob == null ? 1 : prob)) return false;
  return tryMutter(i, cat, true);
}

function nearestAwakeMonster(p, range) {
  if (!monsters || !monsters.length) return null;
  let best = null;
  let bd = range || 64;
  for (const m of monsters) {
    if (m.stunT > 0) continue;
    const dx = Math.abs((m.x + m.w / 2) - p.cx);
    const dy = Math.abs(m.y - (p.y + p.h));
    if (dx + Math.max(0, dy - 16) * 0.7 > bd) continue;
    const d = dx + dy * 0.5;
    if (d < bd) { bd = d; best = m; }
  }
  return best;
}

// 每帧驱动：场景感知（木箱/怪兽）+ 进入爬行/攀爬 + 随机间隔嘀咕（8~20 秒）
function updateMutters(dt) {
  if (mutterGlobalCd > 0) mutterGlobalCd = Math.max(0, mutterGlobalCd - dt);
  if (state !== 'play' || !world) return;
  const online = netOnline();
  for (let i = 0; i < 2; i++) {
    const p = i ? P2 : P1;
    const ctl = mutterCtl[i];
    if (online && p.remote) { ctl.prevCrawl = p.crawling; continue; }
    // 场景感知：靠近木箱 / 怪兽时偶尔提一句（先判计时器，未到点就不扫描木箱/怪兽）
    if (!p.falling) {
      if (time >= ctl.crateAt && nearestCrate(p)) {
        ctl.crateAt = time + 13 + Math.random() * 4;
        if (!tryMutter(i, 'crate')) ctl.crateAt = time + 2.5 + Math.random() * 2;
      }
      if (time >= ctl.monsterAt && nearestAwakeMonster(p, 64)) {
        ctl.monsterAt = time + 13 + Math.random() * 4;
        if (!tryMutter(i, 'monster')) ctl.monsterAt = time + 2.5 + Math.random() * 2;
      }
    }
    // 动作切换：刚进入爬行 / 贴墙攀爬
    const isClimb = !!(p.climbingWall || p.cling);
    if (p.crawling && !ctl.prevCrawl) mutterOnAction(i, isClimb ? 'climb' : 'crawl', 0.55);
    ctl.prevCrawl = p.crawling;
    // 空闲计时
    if (p.onGround && !p.falling && Math.abs(p.vx) < 8) ctl.idleT += dt;
    else ctl.idleT = 0;
    // 随机间隔嘀咕：8~20 秒一次，按当前状态挑话题
    if (time < ctl.next || p.falling) continue;
    const partner = i ? P1 : P2;
    const partnerFar = Math.abs(partner.cx - p.cx) > 72 || partner.falling ||
      (online && Net.peers < 2);
    let cat = 'walk';
    if (isClimb) cat = 'climb';
    else if (p.crawling) cat = 'crawl';
    else if (!p.onGround) cat = 'jump';
    else if (ctl.idleT > 3 && partnerFar) cat = 'wait';
    else if (Math.abs(p.vx) > 25) cat = 'walk';
    else if (ctl.idleT > 4) cat = 'idle';
    if (tryMutter(i, cat)) ctl.next = time + 8 + Math.random() * 12;
    else ctl.next = time + 1.2 + Math.random() * 1.6;
  }
}

// 进新关 / 复位时清空气泡和嘀咕计时
function resetMutters() {
  for (let i = 0; i < 2; i++) {
    const c = mutterCtl[i];
    c.next = time + 5 + Math.random() * 6;
    c.coolUntil = 0;
    c.last = '';
    c.prevCrawl = false;
    c.idleT = 0;
    c.crateAt = time + 4 + Math.random() * 3;
    c.monsterAt = time + 4 + Math.random() * 3;
  }
  mutterGlobalCd = 0;
  bubble[0] = null;
  bubble[1] = null;
}

// 把队友选的形象套到「远端角色」上，保证两端看到的是同一只
function applyRemoteSkin(skin, name) {
  const idx = Math.max(0, Math.min(SKINS.length - 1, Number(skin) || 0));
  remoteProfile.skin = idx;
  remoteProfile.name = name ? String(name).slice(0, 8) : '';
  const p = Net.role === 0 ? P2 : P1;
  p.pal = SKINS[idx].pal;
  p.name = remoteProfile.name || SKINS[idx].name;
  renderScore();               // 队友昵称/形象变化后按需刷新计分牌名字（不再靠 0.4s 定时轮询）
}

// 服务端下发的整间房形象表：[{slot,name,skin}, ...]，按座位号套用，跳过自己
function applyPeerProfiles(list) {
  if (!Array.isArray(list)) return;
  for (let i = 0; i < list.length; i++) {
    const it = list[i];
    if (!it) continue;
    const slot = typeof it.slot === 'number' ? it.slot : i;
    if (slot === Net.role) continue;
    applyRemoteSkin(it.skin, it.name);
  }
}

// 把自己这边的房间进度补发给对方：形象 / 关卡 / 复活点 / 已吃蛋糕
// 只有房主负责进度，客人只报形象，避免两边互相覆盖
function resendRoomState(sendProgress) {
  if (!Net.connected) return;
  Net.send(Net.MSG.PROFILE, { skin: skinIndex, name: SKINS[skinIndex].name });
  ruleSend();                    // 房主把当前绳子规则一并补发给对方（新加入 / 重连）
  // 只要我这边正在关卡里，就把关卡 / 复活点 / 已吃蛋糕补发给对方。
  // 不限定房主：老版服务端没有房主字段时，靠这条也能让重连的人直接回到同一关
  if (sendProgress === false) return;
  if (state !== 'play' || !world) return;
  Net.send(Net.MSG.LEVEL, { index: levelIndex });
  const cps = world && world.cps ? world.cps.filter((c) => c.on) : [];
  const cp = cps[cps.length - 1];
  if (cp) Net.send(Net.MSG.CHECKPOINT, { x: cp.x, y: cp.y });
  for (const c of cakes) if (c.got) Net.send(Net.MSG.CAKE, { index: c.i, got: true });
  scoreSendFull();               // 联机计分：把本局双方分数与加分授权记录一并补发（重连 / 中途加入）
}

function initNet() {
  Net.on('welcome', (m) => {
    netEverOnline = true;
    peerAway = false;
    const inp = document.getElementById('roomCode');
    if (inp) inp.value = Net.roomCode;
    applyPeerProfiles(m && (m.profiles || m.others));

    // 房间里已经有进行中的关卡（掉线重连 / 中途加入）：
    // 直接回到这一关继续打，不再走「等待房主确认」
    const lv = m && typeof m.level === 'number' ? m.level : -1;
    const inRoomFlow = state === 'play' || state === 'select' || state === 'lobby' ||
      state === 'clear' || state === 'win' || state === 'transit';
    if (Net.connected && (Net.peers >= 2 || m.resumed) && lv >= 0 && inRoomFlow &&
        (m.resumed || m.reconnected || state !== 'play')) {
      mode = 'duo';
      Net.mode = 'duo';
      const sameLevel = (state === 'play' && levelIndex === lv) || (state === 'transit' && tr.next === lv);
      if (!sameLevel) {
        transitCancel();               // 重连要直接回到房间所在关卡：先把未走完的过场收起
        netApplyingLevel = true;
        beginLevel(Math.max(0, Math.min(LEVELS.length - 1, lv)));
        netApplyingLevel = false;
      } else if (state !== 'transit') {
        // 重连回到原来正在打的这一关：不重建关卡/角色，只接管控制权并清空同步缓冲
        applyControls();
        applySkins();
        // 掉线重连：清掉旧同步缓冲/旧锚点，双方一起回到复活点重新同步（需求 2-6）
        netEpoch = (netEpoch + 1) & 3;
        netPeerEpoch = -1;              // 对端代未知：等它的 ack 锁定
        netPeerEpochSeen = -1;
        respawn();
        if (mode === 'duo' && Net.connected) {
          netPeerWait = true;
          netPeerWaitT = 0.8;           // 等对端 ack / 新生代快照，超时兜底
          Net.send(Net.MSG.RESPAWN, { reason: 'reconnect', epoch: netEpoch });
        }
      }
      voiceToast(m.resumed || m.reconnected ? '已重新连接 · 继续对局' : '已加入进行中的对局', true);
      sysSay('已恢复对局：第 ' + (lv + 1) + ' 关');
      resendRoomState(false);          // 只报到形象，进度由还留在局里的那位补发
      if (state === 'play' && (m.resumed || m.reconnected)) tipDir.event('netBack');
      if (!sameLevel) Sfx.uiOpen();    // 原地重连不重复播界面音效
      return;
    }

    if (m && m.reconnected) {
      voiceToast('已重新连接服务器', true);
      if (state === 'play') {
        sysSay('已重新连接');
        resendRoomState();
        tipDir.event('netBack');
      }
      Sfx.uiOpen();
      return;
    }
    lobbyMsg((Net.peers > 1
      ? `已连接 · 房间 ${Net.roomCode} · 对手已就位，点「开始联机」`
      : `房间 ${Net.roomCode} 已创建 · 等待对方加入…`) + netLinkTag());
    paintElastic();              // 连上后按房主/客人身份刷新弹性绳开关的锁定状态
    Sfx.uiOpen();
  });
  // 断线自动重连（无限重试，退避封顶 12 秒；切后台回前台/网络恢复会立刻重连）
  Net.on('reconnecting', (m) => {
    if (m && m.offline) voiceToast('网络已断开 · 恢复后自动重连', false);
    else voiceToast('与服务器断开 · 正在重连（第 ' + ((m && m.attempt) || 1) + ' 次）', false);
    if (state === 'play') {
      sysSay('与服务器断开，正在自动重连…');
      tipDir.event('netLost', { offline: !!(m && m.offline) });
    }
  });
  Net.on('reconnect_failed', () => {
    voiceToast('网络好像断了 · 仍在后台自动重连', false);
    if (state === 'play') {
      sysSay('已多次重连未成功，继续自动重试中');
      tipDir.event('netLost');
    }
  });
  // 同一玩家在别的页面/设备重新连接：旧连接让位并停止重连，避免两个页面互相抢座
  Net.on('replaced', () => {
    voiceToast('这个房间已在其他页面重新连接', false);
    lobbyMsg('已在其他页面重新连接 · 本页已断开联机');
    if (state === 'play') sysSay('已在其他页面重新连接 · 本页不再联机');
  });
  Net.on('error', (m) => {
    const map = {
      room_full: '这个房间已经满员了',
      bad_code: '房间码是 4 位数字',
      network: '连不上服务器，检查网络后重试',
      need_peer: '队友还没进房间，等对方加入后再开始',
      not_in_room: '你还没进房间',
      server_error: '服务器处理异常，请重试'
    };
    const txt = map[m.error] || ('连接异常：' + m.error);
    lobbyMsg(txt);
    if (state !== 'lobby') voiceToast(txt, false);
    if (m.error === 'network') Net.close();
  });
  Net.on('peer_join', (m) => {
    const back = peerAway;            // 之前真的掉线离开过 → 这次是「回来了」
    peerAway = false;
    netEvtPeerSeq = -1;               // 对方进程/页面重进：evt 序号从头计
    applyPeerProfiles(m && m.profiles);
    if (m && m.skin != null) applyRemoteSkin(m.skin, m.name);
    lobbyMsg(`已连接 · 「${m.name || '对手'}」已就位，点「开始联机」` + netLinkTag());
    resendRoomState();                   // 双方互报形象，新进来的人不会看到默认颜色
    if (!back) Sfx.uiTick();             // 对方重连回来不重复播音效
    if (state === 'play') {
      sysSay(back ? '队友已重新连接' : '队友已加入');
      tipDir.event('peerBack');
    }
  });
  // 队友掉线后又回到房间：把我这边的最新进度补给他
  Net.on('peer_resume', (m) => {
    const back = peerAway;
    peerAway = false;
    netEvtPeerSeq = -1;               // 对方重连回来：evt 序号从头计
    applyPeerProfiles(m && m.profiles);
    if (m && m.skin != null) applyRemoteSkin(m.skin, m.name);
    resendRoomState();
    // 同一玩家重连顶掉旧连接时服务端也会发 peer_resume，但对方其实一直在线：
    // 只有之前确实见过 peer_leave 才提示「重新连接」，避免重复提示/重复音效
    if (back) {
      Sfx.uiTick();
      if (state === 'play') {
        sysSay('队友已重新连接');
        voiceToast('队友已回到房间', true);
        tipDir.event('peerBack');
      }
    }
  });
  // 开局通知：发送者本机已立即进入，队友收到后同样立即进入选关
  Net.on(Net.MSG.START, () => {
    if (state === 'play' || state === 'select') return;      // 已经在局内/选关页，不重复进入
    startDuoOnline(true);
  });
  // 房主掉线：服务端把房主移交给留在房里的人，这里同步 UI
  Net.on('role', (m) => {
    voiceToast(m.host ? '队友掉线 · 你已成为房主' : '房主已变更', !!m.host);
    if (mode !== 'duo') return;
    applyControls();
    applySkins();
    if (m.host && state === 'select') showSelect('duo');
    if (state === 'lobby' || state === 'select') paintElastic();
    if (state === 'play') {
      sysSay(m.host ? '队友掉线，你现在是房主' : '房主已变更');
      if (m.host) tipDir.event('roleHost');
    }
  });
  // 对方掉线：房间不清空，留在房里的人继续玩，等他重连回来
  Net.on('peer_leave', () => {
    peerAway = true;
    if (tr.active) transitPeerGone();   // 过场等就绪时队友掉线：不再等它，本地按就绪状态继续
    lobbyMsg('对手离开了房间 · 房间保留，同一房间码可直接重连');
    if (state === 'play') {
      sysSay('队友掉线了 · 房间保留，等待对方重连…');
      voiceToast('队友掉线 · 房间保留', false);
      tipDir.event('peerLeave');
    } else if (state === 'select') {
      showSelect('duo');               // 别把人卡在旧文字上
    }
  });
  Net.on('close', (m) => {
    if (m && m.replaced) return;       // 被新页面顶替：replaced 事件已经提示过了
    if (tr.active) transitPeerGone();   // 过场中断线：不再等对端，本地按就绪状态继续
    lobbyMsg('连接已断开');
    if (state === 'play') {
      voiceToast('与服务器断开', false);
      tipDir.event('netLost');
    }
  });
  Net.on(Net.MSG.LEVEL, (m) => {
    if (mode !== 'duo' || !Net.connected) return;
    const i = Number(m.index);
    if (!(i >= 0) || i >= LEVELS.length) return;
    if (state === 'play' && i === levelIndex) return;
    // 本端过场进行中：若是同一目标关，对方的 LEVEL 等价于「已收到切关」的确认（双方同时点了下一关时互相确认），
    // 并回一个 ack；其它情况忽略回环消息，避免重复触发
    if (tr.active) {
      if (i === tr.next) {
        tr.peerAck = true;
        trSendSync({ ack: true });
        trTryOpen();
      }
      return;
    }
    // 队友选关 / 点下一关：本端也播一遍同样的过场再落地，两端节奏一致（fromNet：不再回发 LEVEL，改回 ack）
    startLevelTransit(i, { fromNet: true });
  });
  Net.on(Net.MSG.CAKE, netCake);
  Net.on(Net.MSG.CHECKPOINT, netCheckpoint);
  // 木箱与怪兽（踩头/砸中后的眩晕）状态同步：两端看到同一只箱子、同一段眩晕时间
  Net.on('crate', netCrate);
  Net.on('monster', netMonster);
  // 弹性绳规则：房主切换后同步给客人（自定义低频消息，服务端原样转发）
  Net.on('rule', netRule);
  // 联机计分（低频，只在计分事件发生时发一条）：加分 / 扣分事件、重连快照；
  // mvp = 过关前 MVP 结算小动画的同步通知（发起方开播 / 被动方跳过 / 兜底收尾）
  Net.on('score', netScore);
  Net.on('mvp', netMvp);
  // 过场握手（自定义低频消息，服务端原样转发）：确认双方都已收到切关并完成下一关初始化后再恢复物理/同步
  Net.on('trsync', netTrSync);
  // 离散动作事件（起跳/落地，低频原样转发）：不等插值立刻播动作 + 必要时抛物线预演
  Net.on(Net.MSG.EVT, netEvt);
  // 对方失败重生 / 手动复位 / 重连：
  //  · 收到非 ack 的 RESPAWN：对端已进入新代（m.epoch），本端跟着完整复位并切到新生代，再回 ack；
  //  · 收到 ack：对端确认已切到新代，更新期望代并清掉缓冲里可能残留的旧代样本；
  //  · 对端代号已经等于我们期望的代（同时死亡/同时复位）时不再重复复位。
  Net.on(Net.MSG.RESPAWN, (m) => {
    if (!netOnline()) return;
    const rawEp = (m && m.epoch != null) ? Number(m.epoch) : -1;
    const ep = (Number.isFinite(rawEp) && rawEp >= 0) ? (rawEp & 3) : -1;
    if (m && m.ack) {
      if (ep >= 0) {
        netPeerEpoch = ep;
        Net.setExpectEpoch(1 - (Net.role & 1), ep);
        Net.clearState();              // 只从对端新代快照继续（重连时旧代样本可能还在缓冲里）
        P1.__netReady = false;
        P2.__netReady = false;
      }
      return;
    }
    if (ep >= 0 && ep === netPeerEpoch) return;
    if (ep < 0 && Date.now() - lastNetResetAt < 300) return;   // 旧协议没有代号才需要时间去重
    lastNetResetAt = Date.now();
    netPeerEpoch = ep >= 0 ? ep : -1;
    netEpoch = (netEpoch + 1) & 3;   // 本端进入新生代：旧位置在途包作废，对端只认这个新代
    respawn();
    Net.send(Net.MSG.RESPAWN, { reason: 'ack', ack: true, epoch: netEpoch });
    tipDir.fail('同伴失误，一起回到复活点', { noFirst: true });
  });
  Net.on(Net.MSG.EMOJI, (m) => {
    const e = EMOJIS[m.id] || EMOJIS[0];
    pushChat('emoji', '队友', e.ch + ' ' + e.n);
    showBubble(1 - Net.role, e.ch);
    Sfx.uiTick();
  });
  // 队友角色的嘀咕：服务端原样转发并带上 from（发送方座位号），只在对应角色头顶冒文字气泡
  Net.on('mutter', (m) => {
    if (!netOnline() || !m) return;
    const i = (Number(m.from) | 0) & 1;
    if (i === (Net.role & 1)) return;            // 自己发的回声不接受
    const text = String(m.text || '').slice(0, 18);
    if (!text) return;
    const cur = bubble[i];
    if (cur && cur.text && cur.t > 0.9) return;
    if (cur && cur.ch && cur.t > 0.5) return;
    bubble[i] = { text, t: 3.3, dur: 3.3 };
  });
  Net.on(Net.MSG.PROFILE, (m) => applyRemoteSkin(m.skin, m.name));
}

// —— 语音：队友上下线时给一个明确的顶部提示 ——
function initVoice() {
  let prevPeers = 0;
  Voice.onChange((s) => {
    if (s.peers > 0 && prevPeers === 0) voiceToast('队友的语音已接入', true);
    if (s.peers === 0 && prevPeers > 0) voiceToast('队友语音已断开', false);
    prevPeers = s.peers;
    if (!s.mic && micOn && s.joined === false) { micOn = false; paintVoice(); }
  });
}

function initBanner() {
  el.banner.addEventListener('pointerdown', (e) => {
    // 启动页：只做沙盒交互（拖拽小动物 / 点击传送门进主菜单），点其它地方不进入菜单
    if (state === 'splash') {
      splashPointerDown(e);
      return;
    }
    const t = e.target.closest && e.target.closest('[data-act]');
    if (!t) return;
    e.preventDefault();
    e.stopPropagation();
    const act = t.dataset.act;
    if (act === 'skin') {
      skinIndex = Number(t.dataset.skin);
      saveSkin();
      paintSkins();
      applySkins();
      el.lvl.textContent = '已选 ' + SKINS[skinIndex].name;
      // 已经连着房间时，立刻把新形象告诉队友，两边外观实时一致
      if (Net.connected) Net.send(Net.MSG.PROFILE, { skin: skinIndex, name: SKINS[skinIndex].name });
    } else if (act === 'solo') startSolo();
    else if (act === 'duo') showLobby();
    else if (act === 'back') showMenu();
    else if (act === 'splash') showSplash();     // 主菜单「返回」：回到启动页互动场景
    else if (act === 'create') {
      lobbyMsg('正在连接服务器…');
      Net.connect({ create: true, name: SKINS[skinIndex].name, skin: skinIndex });
    } else if (act === 'join') {
      const input = document.getElementById('roomCode');
      const code = String((input && input.value) || '').trim();
      if (!/^\d{4}$/.test(code)) { lobbyMsg('房间码是 4 位数字'); return; }
      lobbyMsg('正在加入房间 ' + code + ' …');
      Net.connect({ roomCode: code, name: SKINS[skinIndex].name, skin: skinIndex });
    } else if (act === 'duoOnline') startDuoOnline();
    else if (act === 'next') { if (levelIndex + 1 < curProg().unlocked) clearContinue(); }
    else if (act === 'again') enterLevelFlow(0);
    else if (act === 'select') { hideChat(); showSelect(mode); }
    else if (act === 'menu') showMenu();
    else if (act === 'pick') {
      const lv = Number(t.dataset.lv) || 0;
      // 只能进已解锁的关：锁着的格子点了也不动（逐关解锁）
      if (lv < curProg().unlocked) enterLevelFlow(lv);
    }
    else if (act === 'continue') enterLevelFlow(0);
    else if (act === 'mute') toggleMute();
    else if (act === 'elastic') {
      if (mode === 'duo' && Net.connected && state === 'lobby' && !isRoomHost()) lobbyMsg('弹性绳由房主决定');
      else toggleElastic();
    }
  });

  // 结算页空白处也能点（过关 → 播 MVP 结算 / 过场进下一关；通关 → 再玩一次）
  document.getElementById('stage').addEventListener('pointerdown', () => {
    if (state === 'clear') { if (mvp.active) mvpSkip(); else clearContinue(); }
    else if (state === 'win') enterLevelFlow(0);
  });
  // MVP 结算小动画：点击任意处快速跳过（已播完在等对方时点了不做事）
  const mvpBox = document.getElementById('mvp');
  if (mvpBox) {
    mvpBox.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      mvpSkip();
    });
  }

  rotateEl.addEventListener('pointerdown', (e) => {
    if (e.target && e.target.closest && e.target.closest('#stillPlay')) return;
    lockLandscape();
  });
  document.getElementById('stillPlay').addEventListener('pointerdown', (e) => {
    e.preventDefault();
    forcePortrait = true;
    updateRotate();
  });

  // 启动页沙盒：拖动 / 松手 / 悬停（挂在 window 上，指针拖出 banner 也能继续跟手）
  window.addEventListener('pointermove', (e) => { if (state === 'splash') splashPointerMove(e); });
  window.addEventListener('pointerup', (e) => { if (state === 'splash') splashPointerUp(e); });
  window.addEventListener('pointercancel', (e) => { if (state === 'splash') splashPointerUp(e); });
  el.banner.addEventListener('pointerleave', () => {
    if (state !== 'splash') return;
    splash.ptr.on = false;
    if (!splash.drag) splash.hover = -1;
  });

  document.addEventListener('gesturestart', (e) => e.preventDefault());
  document.addEventListener('dblclick', (e) => e.preventDefault());
  document.addEventListener('touchmove', (e) => { if (e.touches.length > 1) e.preventDefault(); }, { passive: false });
  window.addEventListener('blur', () => {
    Input.releaseAll();
    // 切后台 / 失焦时松开拖拽，避免回来后小动物还粘在指针上
    if (state === 'splash') { splash.drag = null; splash.ptr.on = false; splash.hover = -1; }
  });
}

initStick();
initButtons();
initSysbar();
initConfirm();
initNetChat();
initNet();
initVoice();
initBanner();
initMinimapDrag();
// 通用按压反馈：所有可点击按钮按下时挂上 .press（松手/取消立刻移除），CSS 负责缩小/下沉/高亮/外发光与回弹。
// 各按钮的 pointerdown 里会 preventDefault/stopPropagation，单靠 :active 不一定能亮起来，所以用捕获阶段的全局委托统一加类；
// 只是加/删一个 class，纯本地轻量，不参与游戏主循环，不影响联机帧率。
function initPressFeedback() {
  const SEL = 'button, .btn, [data-act], [data-sys], [data-chat], [data-confirm], [data-emoji]';
  // 按 pointerId 记账：多指同时按住（比如左手跳 + 右手爬）时各自独立亮起、各自松手各自回弹
  const held = new Map();
  const drop = (id) => {
    const el = held.get(id);
    if (!el) return;
    held.delete(id);
    el.classList.remove('press');
  };
  window.addEventListener('pointerdown', (e) => {
    if (e.button > 0) return;                       // 只响应左键 / 触摸 / 触控笔
    const t = e.target && e.target.closest ? e.target.closest(SEL) : null;
    if (!t || t.disabled || t.getAttribute('aria-disabled') === 'true') return;
    if (t.classList.contains('lock') || t.classList.contains('locked')) return;   // 未解锁关卡 / 被房主锁定的规则开关不抖
    const prev = held.get(e.pointerId);
    if (prev && prev !== t) prev.classList.remove('press');
    held.set(e.pointerId, t);
    t.classList.add('press');
  }, true);
  window.addEventListener('pointerup', (e) => drop(e.pointerId), true);
  window.addEventListener('pointercancel', (e) => drop(e.pointerId), true);
  // 只认窗口本身失焦；输入框这类子元素的 blur 也会被捕获阶段截到，不能让它误清按压态（聊天栏点「发送 / ✕」时输入框会顺带失焦）
  window.addEventListener('blur', (e) => {
    if (e.target !== window) return;
    for (const id of [...held.keys()]) drop(id);
  }, true);
}
initPressFeedback();
paintBgm();

// 切后台 / 锁屏时暂停 BGM，回到前台按当前场景恢复（主菜单曲 / 局内曲；局内音乐关闭时不恢复）
document.addEventListener('visibilitychange', () => {
  if (document.hidden) Sfx.stopBgm();
  else Sfx.startBgm();
});
window.addEventListener('blur', () => Sfx.stopBgm());
window.addEventListener('focus', () => Sfx.startBgm());

let last = performance.now();

// 稳定帧更新：每帧只跑一次仿真，dt 就是真实帧间隔（内部按 1/180 做物理子步）。
// 不再用累积器「有时 1 步、有时 2 步」，避免画面一顿一顿地抖。
function frame(now) {
  let dt = (now - last) / 1000;
  last = now;
  if (!(dt > 0)) dt = 1 / 60;
  dt = Math.min(0.05, Math.max(0.004, dt));
  update(dt);
  syncButtons();
  render();
  requestAnimationFrame(frame);
}

showSplash();
requestAnimationFrame(frame);
