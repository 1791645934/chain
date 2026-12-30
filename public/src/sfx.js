// 程序合成音效（Web Audio）：不依赖任何外部素材，全部现算
// 风格：魔性、搞怪、轻快；音量克制，同类音效自动节流，不会吵
const Sfx = (() => {
  let ac = null;
  let master = null;      // 音效总线：受「音效」开关（muted）控制
  let bgmMaster = null;   // 背景音乐总线：固定音量，不受「音效」开关影响（两者互不锁死）
  let noiseBuf = null;
  let muted = false;      // 只看本次会话（不再从 localStorage 恢复旧的静音状态，避免手机端被旧设置永久静音）
  let ready = false;
  const lastAt = {};      // 同类音效节流时间戳
  let voice = 0;          // 同时发声数（硬限流）
  let stompBusyUntil = 0; // 踩踏音效单实例保护：上一声没放完不再叠加，避免爆音
  const MAX_VOICE = 20;   // 同时最多 20 个发声节点
  const LOW_VOICE = 12;   // 低优先级（脚步/爬行/贴墙）只在并发 ≤12 时才发声，忙时主动让路给关键动作
  const SFX_GAIN = 0.85;  // 音效总线增益：关键动作清晰，脚步仍压得很轻
  let stepFlip = false;   // 左右脚交替（音高微微不同）

  function ensure() {
    if (ac) return ac;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      ac = new AC();
      master = ac.createGain();
      master.gain.value = muted ? 0 : SFX_GAIN;
      // 总线上挂一个压缩器（软限幅）：多个音效叠加时不会削波，
      // 也就不会出现「电流声 / 电音」这种爆音
      // BGM 走独立的 bgmMaster（固定 0.6，和原来经 master 时同响度），在压缩器前与音效汇合：
      // 主菜单关掉「音效」只静音 master，BGM 仍可独立开关、正常出声
      let outNode = ac.destination;
      try {
        const comp = ac.createDynamicsCompressor();
        comp.threshold.value = -18;
        comp.knee.value = 20;
        comp.ratio.value = 6;
        comp.attack.value = 0.004;
        comp.release.value = 0.2;
        comp.connect(ac.destination);
        outNode = comp;
      } catch (_) { /* 没有压缩器就直连输出 */ }
      master.connect(outNode);
      bgmMaster = ac.createGain();
      bgmMaster.gain.value = 0.6;
      bgmMaster.connect(outNode);
      // 噪声源：预生成一段带低通的白噪声，脚步/风噪/摩擦都复用它
      const len = Math.floor(ac.sampleRate * 0.5);
      noiseBuf = ac.createBuffer(1, len, ac.sampleRate);
      const d = noiseBuf.getChannelData(0);
      let v = 0;
      for (let i = 0; i < len; i++) {
        v = v * 0.42 + (Math.random() * 2 - 1) * 0.58;
        d[i] = v * 0.9;
      }
      ready = true;
    } catch (_) {
      ac = null;
      ready = false;
    }
    return ac;
  }

  // 必须在用户手势里调用一次，移动端才允许出声
  function unlock() {
    const a = ensure();
    if (!a) return;
    if (a.state === 'suspended') { try { a.resume(); } catch (_) { /* 忽略 */ } }
    // 首次交互后开始放当前场景的 BGM（浏览器策略要求手势之后才允许）
    startBgm();
  }

  if (typeof window !== 'undefined' && window.addEventListener) {
    const kick = () => { unlock(); };
    window.addEventListener('pointerdown', kick, { passive: true });
    window.addEventListener('touchstart', kick, { passive: true });
    window.addEventListener('keydown', kick);
  }

  function gate(key, ms) {
    const t = (typeof performance !== 'undefined' ? performance.now() : Date.now());
    if (lastAt[key] && t - lastAt[key] < ms) return false;
    lastAt[key] = t;
    return true;
  }

  // 还能容纳 n 个新发声节点（组合音效先整体检查，避免只响半声）
  function room(n) {
    return voice + n <= MAX_VOICE;
  }

  // 单音：可滑音、可延迟、带包络
  function tone(o) {
    if (muted) return;
    const a = ensure();
    if (!a) return;
    if (voice >= (o.maxVoice == null ? MAX_VOICE : o.maxVoice)) return;
    const t0 = a.currentTime + (o.delay || 0);
    const dur = Math.max(0.03, o.dur || 0.12);
    const f1 = Math.max(30, o.freq || 440);
    const f2 = o.freq2 == null ? f1 : Math.max(30, o.freq2);
    const vol = Math.max(0.0008, o.vol == null ? 0.04 : o.vol);
    const atk = Math.min(dur * 0.5, o.atk == null ? 0.006 : o.atk);
    const osc = a.createOscillator();
    const g = a.createGain();
    osc.type = o.type || 'triangle';
    osc.frequency.setValueAtTime(f1, t0);
    if (f2 !== f1) osc.frequency.exponentialRampToValueAtTime(f2, t0 + dur);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(vol, t0 + atk);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g);
    g.connect(master);
    voice++;
    osc.onended = () => { voice = Math.max(0, voice - 1); };
    osc.start(t0);
    osc.stop(t0 + dur + 0.04);
  }

  // 噪声：脚步、擦地、风声、砸击
  function noise(o) {
    if (muted) return;
    const a = ensure();
    if (!a || !noiseBuf) return;
    if (voice >= (o.maxVoice == null ? MAX_VOICE : o.maxVoice)) return;
    const t0 = a.currentTime + (o.delay || 0);
    const dur = Math.max(0.04, o.dur || 0.1);
    const src = a.createBufferSource();
    src.buffer = noiseBuf;
    src.loop = true;
    const f = a.createBiquadFilter();
    f.type = o.filter || 'bandpass';
    const f1 = Math.max(60, o.freq || 800);
    const f2 = o.freq2 == null ? f1 : Math.max(60, o.freq2);
    f.frequency.setValueAtTime(f1, t0);
    if (f2 !== f1) f.frequency.exponentialRampToValueAtTime(f2, t0 + dur);
    f.Q.value = o.q == null ? 1 : o.q;
    const g = a.createGain();
    const vol = Math.max(0.0008, o.vol == null ? 0.05 : o.vol);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(vol, t0 + Math.min(dur * 0.5, o.atk || 0.005));
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    src.connect(f);
    f.connect(g);
    g.connect(master);
    voice++;
    src.onended = () => { voice = Math.max(0, voice - 1); };
    src.start(t0);
    src.stop(t0 + dur + 0.03);
  }

  // 兼容老调用：tone(freq, dur, type, vol, slide)
  function legacyTone(freq, dur, type, vol, slide) {
    tone({ freq, freq2: freq + (slide || 0), dur, type: type || 'square', vol: vol || 0.04 });
  }

  // 每种地面：f = 脚步音高，n = 噪声频率，tv/nv = 音调/噪声音量
  // 走路整体轻、短、闷一点，绝不抢 BGM 和关键动作
  const GROUND = {
    grass: { f: 430, n: 780, tv: 0.016, nv: 0.022, q: 0.8 },    // 草地：软软的沙沙
    snow: { f: 700, n: 1450, tv: 0.013, nv: 0.026, q: 1.1 },    // 雪地：咯吱脆一点的沙沙
    stone: { f: 260, n: 420, tv: 0.02, nv: 0.018, q: 0.9 },     // 石地：低一点、硬一点
    wood: { f: 340, n: 560, tv: 0.018, nv: 0.022, q: 1.6 }      // 木板：空空的轻敲
  };

  // —— 背景音乐 BGM：主菜单 / 游戏内是两首不同的曲子，按场景切换 ——
  // 游戏内：轻快柔和的八音盒小调，音量很低，只做氛围
  // 8 小节循环（C - G - Am - F - C - Em - F - G），每小节 8 个八分音符（≈125BPM），
  // 一轮 64 步约 15 秒；主旋律用软起音的八音盒音色，下面铺分解和弦拨弦 +
  // 轻低音和暖垫音，整体低通到 2.8kHz 左右：明亮轻快但不刺耳。
  // 主菜单：另一首慢速摇篮曲，音符更少、更长、更软，总线增益只有游戏内约六成，
  // 低通压到 1.9kHz：音量更小、更亲和轻柔。
  const BGM_KEY = 'ropeDuo.bgm.v1';
  let bgmOn = true;                                     // 局内音乐开关（持久化记忆）
  try {
    const b = localStorage.getItem(BGM_KEY);
    if (b === '0') bgmOn = false;
  } catch (_) { /* 无痕模式忽略 */ }
  let bgmScene = 'menu';                                // 当前场景：'menu' 主菜单 | 'game' 游戏内（选关 / 大厅 / 对局）
  let bgmKind = '';                                     // 当前正在播的曲子：'menu' | 'game'
  let bgmBus = null;                                    // 当前曲子的独立总线（切歌时淡出断开）
  let bgmTimer = null;
  let bgmNext = 0;
  let bgmStep = 0;
  const BGM_STEP = 0.24;                                // 八分音符 ≈ 125BPM，轻快但不赶
  const BGM_BAR = 8;                                    // 每小节 8 步
  const BGM_BARS = 8;
  const BGM_LOOP = BGM_BAR * BGM_BARS;                  // 64 步一循环
  // 每小节和弦音（相对 C4 的半音数：根音 / 三音 / 五音）
  const BGM_CHORDS = [
    [0, 4, 7],    // C
    [7, 11, 14],  // G
    [9, 12, 16],  // Am
    [5, 9, 12],   // F
    [0, 4, 7],    // C
    [4, 7, 11],   // Em
    [5, 9, 12],   // F
    [7, 11, 14]   // G
  ];
  // 分解和弦顺序（每小节 8 个八分音符）
  const BGM_ARP = [0, 1, 2, 1, 0, 1, 2, 1];
  // 主旋律（64 步，null = 休止；相对 C4 的半音数）
  const BGM_MEL = [
    16, null, 19, 16, 24, null, 19, null,   // C
    14, null, 19, 14, 23, null, 21, 19,     // G
    16, null, 21, 16, 24, 23, 21, null,     // Am
    17, null, 21, 24, 21, 19, 17, null,     // F
    19, null, 16, 19, 24, null, 26, 24,     // C
    23, 19, 16, 19, 23, null, 21, 19,       // Em
    21, null, 17, 21, 24, null, 21, 19,     // F
    19, 17, 16, 14, 11, 14, 19, null        // G
  ];

  // —— 主菜单曲：慢速 8 小节摇篮曲（Cmaj7 - Am7 - Fmaj7 - G6 - Cmaj7 - Em7 - Fmaj7 - G7） ——
  // 八分音符 0.36s（≈83BPM），旋律稀疏、长音为主，配柔和分解和弦 + 暖垫音，整体更轻更软
  const MENU_STEP = 0.36;
  const MENU_BAR = 8;
  const MENU_BARS = 8;
  const MENU_LOOP = MENU_BAR * MENU_BARS;
  const MENU_CHORDS = [
    [0, 4, 7, 11],     // Cmaj7
    [9, 12, 16, 19],   // Am7
    [5, 9, 12, 16],    // Fmaj7
    [7, 11, 14, 16],   // G6
    [0, 4, 7, 11],     // Cmaj7
    [4, 7, 11, 14],    // Em7
    [5, 9, 12, 16],    // Fmaj7
    [7, 11, 14, 17]    // G7
  ];
  const MENU_MEL = [
    16, null, null, 19, null, 24, null, null,   // Cmaj7
    19, null, null, 21, null, null, 19, null,   // Am7
    16, null, 21, null, null, 19, null, null,   // Fmaj7
    14, null, null, 19, null, 21, null, null,   // G6
    24, null, null, 21, null, 19, null, null,   // Cmaj7
    19, null, 16, null, null, 14, null, null,   // Em7
    16, null, null, 19, null, 21, null, null,   // Fmaj7
    19, null, 14, null, 17, null, null, null    // G7
  ];

  // 八音盒主音：软起音 + 自然衰减，泛音很轻，听起来圆润
  function bgmBell(t0, semi, vol) {
    if (!ac || !bgmBus) return;
    const f = 261.63 * Math.pow(2, semi / 12);
    const osc = ac.createOscillator();
    const g = ac.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(f, t0);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(vol, t0 + 0.022);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.78);
    osc.connect(g);
    g.connect(bgmBus);
    osc.start(t0);
    osc.stop(t0 + 0.86);

    const o2 = ac.createOscillator();
    const g2 = ac.createGain();
    o2.type = 'sine';
    o2.frequency.setValueAtTime(f * 2.0, t0);
    g2.gain.setValueAtTime(0.0001, t0);
    g2.gain.linearRampToValueAtTime(vol * 0.16, t0 + 0.016);
    g2.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.34);
    o2.connect(g2);
    g2.connect(bgmBus);
    o2.start(t0);
    o2.stop(t0 + 0.4);
  }

  // 主菜单专用的超软主音：慢起音（0.06s）+ 长衰减，像轻轻敲一下的音乐盒，温柔不抢耳
  function bgmSoftBell(t0, semi, vol) {
    if (!ac || !bgmBus) return;
    const f = 261.63 * Math.pow(2, semi / 12);
    const osc = ac.createOscillator();
    const g = ac.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(f, t0);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(vol, t0 + 0.06);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + 1.3);
    osc.connect(g);
    g.connect(bgmBus);
    osc.start(t0);
    osc.stop(t0 + 1.4);

    const o2 = ac.createOscillator();
    const g2 = ac.createGain();
    o2.type = 'sine';
    o2.frequency.setValueAtTime(f * 2.0, t0);
    g2.gain.setValueAtTime(0.0001, t0);
    g2.gain.linearRampToValueAtTime(vol * 0.13, t0 + 0.045);
    g2.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.6);
    o2.connect(g2);
    g2.connect(bgmBus);
    o2.start(t0);
    o2.stop(t0 + 0.68);
  }

  // 分解和弦：木琴/拨弦感的短音，轻快但音量压得很低
  function bgmPluck(t0, semi, vol) {
    if (!ac || !bgmBus) return;
    const f = 261.63 * Math.pow(2, semi / 12);
    const osc = ac.createOscillator();
    const g = ac.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(f, t0);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(vol, t0 + 0.014);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.36);
    osc.connect(g);
    g.connect(bgmBus);
    osc.start(t0);
    osc.stop(t0 + 0.42);

    const o2 = ac.createOscillator();
    const g2 = ac.createGain();
    o2.type = 'sine';
    o2.frequency.setValueAtTime(f * 2.0, t0);
    g2.gain.setValueAtTime(0.0001, t0);
    g2.gain.linearRampToValueAtTime(vol * 0.22, t0 + 0.012);
    g2.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.2);
    o2.connect(g2);
    g2.connect(bgmBus);
    o2.start(t0);
    o2.stop(t0 + 0.24);
  }

  // 低音：每小节第 1、3 拍各一个软软的根音 / 五度
  function bgmBass(t0, semi, vol) {
    if (!ac || !bgmBus) return;
    const f = 261.63 * Math.pow(2, semi / 12);
    const osc = ac.createOscillator();
    const g = ac.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(f, t0);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(vol, t0 + 0.03);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.5);
    osc.connect(g);
    g.connect(bgmBus);
    osc.start(t0);
    osc.stop(t0 + 0.56);
  }

  // 轻垫音：整小节的三和弦正弦垫底，慢起慢落，只铺一层暖底
  function bgmPad(t0, chord, dur) {
    if (!ac || !bgmBus) return;
    for (let i = 0; i < 3; i++) {
      const v = i === 0 ? 0.006 : 0.0042;
      const f = 261.63 * Math.pow(2, (chord[i] - 12) / 12);
      const osc = ac.createOscillator();
      const g = ac.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(f, t0);
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(v, t0 + 0.5);
      g.gain.linearRampToValueAtTime(0.0001, t0 + dur);
      osc.connect(g);
      g.connect(bgmBus);
      osc.start(t0);
      osc.stop(t0 + dur + 0.1);
    }
  }

  // 提前 0.7s 排期，避免 setInterval 抖动造成节奏打嗝
  function bgmSchedule() {
    if (!ac || !bgmBus) return;
    if (bgmNext < ac.currentTime) bgmNext = ac.currentTime + 0.05;
    const ahead = ac.currentTime + 0.7;
    if (bgmKind === 'menu') {
      // 主菜单曲：慢速摇篮曲，主音稀疏、拨弦只走偶拍
      while (bgmNext < ahead) {
        const s = bgmStep % MENU_LOOP;
        const bar = (s / MENU_BAR) | 0;
        const beat = s % MENU_BAR;
        const chord = MENU_CHORDS[bar % MENU_CHORDS.length];

        const semi = MENU_MEL[s];
        if (semi != null) bgmSoftBell(bgmNext, semi, 0.018);

        if (beat % 2 === 0) {
          const arp = chord[(beat / 2) % chord.length] + 12;
          bgmPluck(bgmNext, arp, beat === 0 ? 0.0062 : 0.0044);
        }

        if (beat === 0) {
          bgmPad(bgmNext, chord, MENU_BAR * MENU_STEP + 0.5);
          bgmBass(bgmNext, chord[0] - 12, 0.02);
        } else if (beat === 4) {
          bgmBass(bgmNext, chord[2] - 24, 0.012);
        }

        bgmStep++;
        bgmNext += MENU_STEP;
      }
      return;
    }
    while (bgmNext < ahead) {
      const s = bgmStep % BGM_LOOP;
      const bar = (s / BGM_BAR) | 0;
      const beat = s % BGM_BAR;
      const chord = BGM_CHORDS[bar % BGM_CHORDS.length];

      const semi = BGM_MEL[s];
      if (semi != null) bgmBell(bgmNext, semi, 0.019);

      // 分解和弦每步一个：正拍稍重、弱拍更轻，带一点摇摆的轻快感
      const arp = chord[BGM_ARP[beat]] + 12;
      bgmPluck(bgmNext, arp, beat % 2 === 0 ? 0.011 : 0.0085);

      // 每小节开头铺一层和弦垫，第 1、3 拍点两下软低音
      if (beat === 0) {
        bgmPad(bgmNext, chord, BGM_BAR * BGM_STEP + 0.3);
        bgmBass(bgmNext, chord[0] - 12, 0.026);
      } else if (beat === 4) {
        bgmBass(bgmNext, chord[2] - 24, 0.018);
      }

      bgmStep++;
      bgmNext += BGM_STEP;
    }
  }

  function bgmAllowed() {
    return bgmScene === 'menu' ? true : bgmOn;          // 局内音乐受开关控制；主菜单音乐常开
  }

  function startBgm() {
    if (!bgmAllowed()) return;
    const a = ensure();
    if (!a) return;
    if (a.state === 'suspended') { try { a.resume(); } catch (_) { /* 忽略 */ } }
    if (bgmTimer) {
      if (bgmKind === bgmScene) return;
      stopBgm();                                        // 正在播另一首：先淡出停掉再换
    }
    const isMenu = bgmScene === 'menu';
    bgmKind = isMenu ? 'menu' : 'game';
    try {
      bgmBus = a.createGain();
      // 主菜单总线增益只有游戏内约六成，低通也更低：整体音量更小、更柔和
      bgmBus.gain.value = isMenu ? 0.62 : 1;
      const lp = a.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = isMenu ? 1900 : 2800;
      lp.Q.value = 0.45;
      bgmBus.connect(lp);
      lp.connect(bgmMaster || master);
    } catch (_) {
      try {
        bgmBus = a.createGain();
        bgmBus.connect(bgmMaster || master);
      } catch (_2) { bgmBus = null; return; }
    }
    bgmNext = a.currentTime + 0.06;
    bgmStep = 0;
    bgmTimer = setInterval(bgmSchedule, 200);
    bgmSchedule();
  }

  function stopBgm() {
    if (bgmTimer) {
      clearInterval(bgmTimer);
      bgmTimer = null;
    }
    const old = bgmBus;
    bgmBus = null;
    bgmKind = '';
    if (!old) return;
    // 旧曲子：总线快速淡出后断开，避免和下一首叠在一起，也不会有「咔」的断音
    if (ac) {
      try {
        const t = ac.currentTime;
        old.gain.cancelScheduledValues(t);
        old.gain.setValueAtTime(old.gain.value, t);
        old.gain.linearRampToValueAtTime(0.0001, t + 0.12);
      } catch (_) { /* 忽略 */ }
    }
    setTimeout(() => { try { old.disconnect(); } catch (_) { /* 忽略 */ } }, 900);
  }

  return {
    unlock,
    tone: legacyTone,
    ensure,

    get muted() { return muted; },
    setMuted(m) {
      muted = !!m;
      if (master) master.gain.value = muted ? 0 : SFX_GAIN;
    },
    toggle() {
      this.setMuted(!muted);
      if (!muted) this.uiTick();
      return muted;
    },

    // —— 背景音乐（主菜单 / 游戏内是两首不同的曲子，按场景切换） ——
    get bgmOn() { return bgmOn; },               // 局内音乐开关状态
    setBgm(on) {                                 // 局内音乐开关：可自由开启 / 关闭
      bgmOn = !!on;
      try { localStorage.setItem(BGM_KEY, bgmOn ? '1' : '0'); } catch (_) { /* 忽略 */ }
      if (bgmScene === 'game') {
        if (bgmOn) startBgm();
        else stopBgm();
      }
      return bgmOn;
    },
    get scene() { return bgmScene; },
    setScene(s) {                                // 'menu' 主菜单 | 'game' 游戏内（选关 / 大厅 / 对局）
      const next = s === 'menu' ? 'menu' : 'game';
      if (next === bgmScene) return;
      bgmScene = next;
      stopBgm();                                 // 先停掉上一首：回主菜单时局内音乐停止，进游戏时主菜单音乐停止
      startBgm();                                // 再按场景起主菜单音乐 / 局内音乐
    },
    startBgm,
    stopBgm,

    // —— 角色动作 ——
    // 走路/爬行：轻、短、闷，带左右脚交替与微随机；并发高时主动让路（LOW_VOICE）
    step(kind, crawling) {
      if (!gate(crawling ? 'cstep' : 'step', crawling ? 170 : 140)) return;
      if (crawling) {
        noise({ freq: 560, freq2: 320, dur: 0.09, vol: 0.02, filter: 'bandpass', q: 0.9, maxVoice: LOW_VOICE });
        return;
      }
      const m = GROUND[kind] || GROUND.grass;
      stepFlip = !stepFlip;
      const j = (stepFlip ? 0.94 : 1.05) * (0.94 + Math.random() * 0.12);   // 左右脚 + 微随机，走起来更自然
      tone({ freq: m.f * j, freq2: m.f * j * 0.78, dur: 0.055, type: 'triangle', vol: m.tv, maxVoice: LOW_VOICE });
      noise({ freq: m.n * j, freq2: m.n * j * 0.72, dur: 0.05, vol: m.nv, filter: 'bandpass', q: m.q, maxVoice: LOW_VOICE });
    },

    // 起跳：短促轻巧的「咻」+ 一点布料气声；起音快、音量收着，跟手不刺耳
    jump() {
      if (!gate('jump', 80) || !room(3)) return;
      noise({ freq: 420, freq2: 980, dur: 0.065, vol: 0.014, filter: 'bandpass', q: 0.8 });
      tone({ freq: 310, freq2: 640, dur: 0.11, type: 'triangle', vol: 0.04, atk: 0.004 });
      tone({ freq: 620, freq2: 930, dur: 0.06, type: 'sine', vol: 0.014, delay: 0.012, atk: 0.004 });
    },

    // 踩怪借力弹跳：比普通起跳更「弹」的一声「嘣」
    bounce() {
      if (!gate('bounce', 90) || !room(3)) return;
      noise({ freq: 480, freq2: 1100, dur: 0.06, vol: 0.015, filter: 'bandpass', q: 0.8 });
      tone({ freq: 280, freq2: 720, dur: 0.12, type: 'triangle', vol: 0.034, atk: 0.004 });
      tone({ freq: 860, freq2: 1280, dur: 0.08, type: 'sine', vol: 0.014, delay: 0.028, atk: 0.004 });
    },

    // 落地：软软的「咚」+ 小气声，落地越重越明显；地面材质（kind）略改音色
    land(impact, kind) {
      if (!gate('land', 70) || !room(3)) return;
      const k = Math.max(0.18, Math.min(1, impact || 0.4));
      const m = GROUND[kind] || GROUND.grass;
      tone({ freq: 210 - 40 * k, freq2: 100, dur: 0.095, type: 'sine', vol: 0.034 + 0.04 * k, atk: 0.004 });
      noise({ freq: m.n * 0.9, freq2: 240, dur: 0.075, vol: 0.015 + 0.028 * k, filter: 'lowpass', q: m.q });
      if (k > 0.62) tone({ freq: 130, freq2: 68, dur: 0.11, type: 'triangle', vol: 0.018 + 0.02 * k, delay: 0.008 });
    },

    // 从爬行站起来：轻软的上行音
    standUp() {
      if (!gate('stand', 140) || !room(2)) return;
      tone({ freq: 240, freq2: 520, dur: 0.1, type: 'triangle', vol: 0.026 });
      noise({ freq: 620, freq2: 420, dur: 0.045, vol: 0.012, filter: 'bandpass', q: 0.8 });
    },

    // 趴下爬行
    crawl() {
      if (!gate('crawlmantle', 120) || !room(1)) return;
      tone({ freq: 200, freq2: 420, dur: 0.09, type: 'triangle', vol: 0.028 });
    },

    // 翻上平台 / 爬起撑上去：小提音 + 一点摩擦
    mantle() {
      if (!gate('mantle', 140) || !room(2)) return;
      tone({ freq: 260, freq2: 520, dur: 0.1, type: 'triangle', vol: 0.032, atk: 0.005 });
      noise({ freq: 700, freq2: 1100, dur: 0.07, vol: 0.014, filter: 'bandpass', q: 0.9, delay: 0.01 });
    },

    // 贴墙爬行：抓墙的轻「沙」一声（带地面材质色差；低优先级，隔一会儿一次）
    climb(kind) {
      if (!gate('climb', 200) || !room(2)) return;
      const m = GROUND[kind] || GROUND.grass;
      noise({ freq: m.n * 1.2, freq2: m.n * 0.8, dur: 0.07, vol: 0.016, filter: 'bandpass', q: 1.2, maxVoice: LOW_VOICE });
      tone({ freq: m.f * 0.8, freq2: m.f * 0.95, dur: 0.06, type: 'triangle', vol: 0.012, maxVoice: LOW_VOICE });
    },

    // 刚抓住墙 / 贴上墙起手：轻「啪嗒」一下
    climbGrab() {
      if (!gate('climbgrab', 160) || !room(2)) return;
      noise({ freq: 900, freq2: 500, dur: 0.05, vol: 0.017, filter: 'bandpass', q: 1.3 });
      tone({ freq: 300, freq2: 240, dur: 0.055, type: 'triangle', vol: 0.016 });
    },

    // 拖绳：绳子绷紧摩擦的「吱——」
    drag() {
      if (!gate('drag', 330) || !room(2)) return;
      noise({ freq: 240, freq2: 560, dur: 0.24, vol: 0.028, filter: 'bandpass', q: 3.4 });
      tone({ freq: 170, freq2: 250, dur: 0.2, type: 'sawtooth', vol: 0.014 });
    },

    fall() {
      if (!gate('fall', 300) || !room(2)) return;
      tone({ freq: 760, freq2: 170, dur: 0.55, type: 'sine', vol: 0.045 });
      noise({ freq: 900, freq2: 260, dur: 0.5, vol: 0.016, filter: 'bandpass', q: 0.7 });
    },

    rescue() {
      if (!gate('rescue', 200) || !room(2)) return;
      tone({ freq: 470, freq2: 780, dur: 0.12, type: 'triangle', vol: 0.042 });
      tone({ freq: 720, freq2: 1000, dur: 0.16, type: 'triangle', vol: 0.036, delay: 0.1 });
    },

    // —— 互动 ——
    // 被踩到头顶：「噗叽」一声，带夸张下滑的啾音。
    // 用单实例保护（520ms）而不是普通节流：踩在一起时上一声没放完就绝不再叠加
    stomp() {
      const t = (typeof performance !== 'undefined' ? performance.now() : Date.now());
      if (t < stompBusyUntil) return;
      // 同时发声太多（联机高频包 + 多个音效叠加）时直接放弃这一声，宁可不响也不出电音
      if (voice > MAX_VOICE - 4) return;
      stompBusyUntil = t + 520;
      noise({ freq: 520, freq2: 140, dur: 0.13, vol: 0.042, filter: 'lowpass', q: 1 });
      tone({ freq: 620, freq2: 210, dur: 0.19, type: 'triangle', vol: 0.042 });
      tone({ freq: 300, freq2: 900, dur: 0.09, type: 'sine', vol: 0.016, delay: 0.03 });
      tone({ freq: 1100, freq2: 700, dur: 0.08, type: 'sine', vol: 0.011, delay: 0.12 });
    },

    // 踩怪兽头：软「噗」+ 弹起的「嘣」+ 小怪兽短促咕叽（和踩头共用单实例保护，不叠加）
    monsterStomp() {
      const t = (typeof performance !== 'undefined' ? performance.now() : Date.now());
      if (t < stompBusyUntil) return;
      if (voice > MAX_VOICE - 4) return;
      stompBusyUntil = t + 520;
      noise({ freq: 480, freq2: 130, dur: 0.11, vol: 0.042, filter: 'lowpass', q: 1 });
      tone({ freq: 300, freq2: 760, dur: 0.13, type: 'triangle', vol: 0.046, atk: 0.004 });
      tone({ freq: 680, freq2: 340, dur: 0.16, type: 'sine', vol: 0.03, delay: 0.01 });
      tone({ freq: 980, freq2: 520, dur: 0.07, type: 'sine', vol: 0.014, delay: 0.1 });
    },

    // 拿起木箱：轻快的「啵」（三角形波，不刺耳）
    pickup() {
      if (!gate('pickup', 100) || !room(2)) return;
      tone({ freq: 420, freq2: 660, dur: 0.09, type: 'triangle', vol: 0.036 });
      noise({ freq: 1000, freq2: 600, dur: 0.05, vol: 0.014, filter: 'bandpass', q: 1 });
    },

    // 投掷木箱：甩出去的「呼」
    throwCrate() {
      if (!gate('throw', 100) || !room(2)) return;
      noise({ freq: 1300, freq2: 300, dur: 0.22, vol: 0.034, filter: 'bandpass', q: 1.5 });
      tone({ freq: 380, freq2: 200, dur: 0.12, type: 'triangle', vol: 0.02 });
    },

    // 木箱轻轻落地（或掉在平台上）：软木「咚」，比砸击轻得多
    crateLand(strength) {
      if (!gate('crateland', 70) || !room(2)) return;
      const k = Math.max(0.25, Math.min(1, strength || 0.5));
      tone({ freq: 170 + 30 * k, freq2: 110, dur: 0.065, type: 'triangle', vol: 0.022 + 0.022 * k, atk: 0.004 });
      noise({ freq: 480, freq2: 220, dur: 0.055, vol: 0.012 + 0.014 * k, filter: 'lowpass', q: 1 });
    },

    // 叠放木箱：两块木头碰上的「嗒」（不带怪兽叫）
    crateStack() {
      if (!gate('cratestack', 90) || !room(2)) return;
      tone({ freq: 190, freq2: 130, dur: 0.07, type: 'triangle', vol: 0.04, atk: 0.004 });
      noise({ freq: 520, freq2: 260, dur: 0.06, vol: 0.022, filter: 'lowpass', q: 1 });
    },

    // 机关闸门 / 升降台移动：低低的机械「咔哒」
    gateMove() {
      if (!gate('gatemove', 180) || !room(2)) return;
      tone({ freq: 150, freq2: 96, dur: 0.12, type: 'square', vol: 0.02, atk: 0.004 });
      noise({ freq: 340, freq2: 180, dur: 0.09, vol: 0.02, filter: 'lowpass', q: 1 });
    },

    // 木箱砸中怪兽：闷响 + 怪兽被砸的小尖叫
    crateHit() {
      if (!gate('cratehit', 120) || !room(3)) return;
      tone({ freq: 220, freq2: 88, dur: 0.18, type: 'square', vol: 0.05 });
      noise({ freq: 320, freq2: 120, dur: 0.13, vol: 0.04, filter: 'lowpass', q: 0.8 });
      // 怪兽被砸的小尖叫
      tone({ freq: 880, freq2: 1500, dur: 0.1, type: 'sine', vol: 0.018, delay: 0.09 });
    },

    stun() { this.crateHit(); },

    // 吃蛋糕：三连上行小音符
    cake() {
      if (!gate('cake', 80) || !room(3)) return;
      [660, 880, 1180].forEach((f, i) => {
        tone({ freq: f, dur: 0.13, type: 'triangle', vol: 0.036, delay: i * 0.055 });
      });
    },

    checkpoint() {
      if (!gate('cp', 300) || !room(2)) return;
      tone({ freq: 520, dur: 0.13, type: 'sine', vol: 0.035 });
      tone({ freq: 780, dur: 0.2, type: 'sine', vol: 0.03, delay: 0.1 });
    },

    goal() {
      if (!gate('goal', 200) || !room(2)) return;
      tone({ freq: 700, freq2: 1050, dur: 0.14, type: 'triangle', vol: 0.035 });
    },

    clear() {
      if (!gate('clear', 800) || !room(5)) return;
      [523, 659, 784, 1046].forEach((f, i) => {
        tone({ freq: f, dur: 0.2, type: 'triangle', vol: 0.042, delay: i * 0.11 });
      });
      noise({ freq: 2400, freq2: 3600, dur: 0.3, vol: 0.012, filter: 'bandpass', q: 1.4, delay: 0.4 });
    },

    die() {
      if (!gate('die', 400) || !room(2)) return;
      tone({ freq: 300, freq2: 110, dur: 0.42, type: 'sawtooth', vol: 0.038 });
      tone({ freq: 220, freq2: 90, dur: 0.4, type: 'square', vol: 0.016, delay: 0.06 });
    },

    switchRole() {
      if (!gate('switch', 120) || !room(2)) return;
      tone({ freq: 520, freq2: 780, dur: 0.08, type: 'square', vol: 0.026 });
    },

    uiTick() {
      if (!gate('ui', 60) || !room(1)) return;
      tone({ freq: 620, freq2: 720, dur: 0.05, type: 'square', vol: 0.018 });
    },

    uiOpen() {
      if (!gate('uiopen', 120) || !room(1)) return;
      tone({ freq: 420, freq2: 620, dur: 0.1, type: 'triangle', vol: 0.026 });
    }
  };
})();
