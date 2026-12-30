// 局内底部字幕导演：趣味提示 + 场景触发 + 冷却去重 + 绳子吐槽
// 这里只决定「底部显示哪句话、什么语气」，不改任何物理 / 联机 / 语音 / 存档逻辑。
(function (root) {
  'use strict';

  // ------------------------------ 文案池 ------------------------------
  const POOLS = {
    // 关卡开始：弹性绳 / 非弹性绳 / 通用 / 关卡机关预告 / 联机
    startElastic: [
      '弹性绳会拽队友，别猛拉，不然俩人一起表演自由落体。',
      '弹性绳：一人起跳，队友被迫蹦迪。跳之前先看他在哪。',
      '弹性绳成精？一跳就拽人，别猛拉，容易双双自由落体。'
    ],
    startNormal: [
      '这绳不弹，但拉满照样拽人，配合着走。',
      '普通绳：平时佛系，拉满了照样翻脸，别把队友当风筝放。',
      '普通绳不弹，但拉太狠一样会拽人，俩人别各走各的。'
    ],
    startGeneric: [
      '第 {n} 关开张！先别冲，看清机关再走，蛋糕不会长腿。',
      '新关卡到货：活着到终点是主线，顺手吃蛋糕是支线。',
      '欢迎来到第 {n} 关：先让眼睛探路，再让脚出发。',
      '第 {n} 关，开整！绳子连着，队友掉坑你也不轻松。'
    ],
    startWalls: [
      '本关有高墙：跳是跳不上去的，贴住墙按住爬行。'
    ],
    startMonsters: [
      '本关有怪兽巡逻：别硬刚，踩它头顶借力，或丢箱子。'
    ],
    startCrates: [
      '本关有木箱：能垫脚、能压板，抱着跳不高，想清楚再拿。'
    ],
    startPlates: [
      '本关有机关：箱子压住按钮，闸门才开、平台才冒头。'
    ],
    startDuo: [
      '双人联机：绳子那头拴着搭子，别只顾自己往前冲。'
    ],

    // 靠近机关 / 危险
    monster: [
      '这货是弹簧怪家族的远房亲戚，别硬刚，踩它头顶借力过去。',
      '弹簧怪亲戚巡逻中：别碰瓷，踩头借力，或丢箱子砸晕它。',
      '别跟它贴贴！踩它头顶借力弹高，或丢个箱子让它晕一会儿。',
      '怪兽：头可踩，身别碰。踩完还能借力弹得更高，稳赚。',
      '这位亲戚脾气不太好，绕开、踩头、丢箱子，三选一。'
    ],
    crate: [
      '箱子能垫脚也能压按钮，但抱着它跳不高，想清楚再拿。',
      '木箱三件套：垫脚、压板、砸怪兽；抱着跳不高，该放就放。',
      '搬箱子能压机关，但抱着它跳得矮，想叠高就站稳轻放。',
      '看见木箱没？能垫脚、能压板、还能砸怪兽，抱着跳不高。'
    ],
    plate: [
      '机关板只认箱子不认人：把木箱丢上去压住，闸门才会开。',
      '按钮：压住才干活，松开就翻脸。箱子丢上去最省事。',
      '看见那块机关板没？搬个箱子压住它，闸门或平台才听话。',
      '别拿脚踩按钮，它要的是箱子！压住别拿走，机关才不罢工。'
    ],
    wall: [
      '这面墙比你的尊严还高，跳是跳不上去的，贴住按爬行。',
      '高墙：跳不过去，别跟它较劲。贴住墙，按住爬行往上蹭。',
      '墙：跳是没用的，贴上去按住爬行，到顶再翻过去。',
      '这墙不吃跳跃那套：贴身，按住爬行，像壁虎一样上去。'
    ],
    pit: [
      '前面是坑，别闭眼冲。掉下去先贴崖壁，按住爬行能自救。',
      '前面有坑：掉下去不可怕，可怕的是不贴壁。贴住按住爬行。',
      '看路！掉坑后贴住崖壁按爬行，别等绳子把你俩一起带走。',
      '深坑：掉下去死不了，贴住崖壁按住爬行还能爬回来。'
    ],
    spike: [
      '尖刺不是地毯，别踩。看准空隙跳过去，摔了不算工伤。',
      '前方有刺：别拿脚试毒，踩稳再跳，或让绳子帮你荡过去。',
      '尖刺：碰一下就回老家。看准空隙，跳过去别犹豫。'
    ],
    gate: [
      '铁栅栏：跳不过也爬不上。找机关板，搬箱子压住它。',
      '闸门：硬闯没门，搬个箱子去压机关板，它自己会升起来。',
      '铁门：跳不过也爬不上，机关板才是它的开关。'
    ],
    lift: [
      '触发平台：板上有箱子才现身，箱子一拿开它就下班。',
      '这座平台认箱不认人：机关板压住了，它才浮出来给你踩。',
      '平台还没上线？搬个箱子压住对应机关板，它就冒出来了。'
    ],

    // 状态 / 事件
    cake: [
      '蛋糕到账！甜度 +1，已吃的蛋糕复活也不会掉，放心浪。',
      '咔嚓一口！蛋糕 +1，离三星又近一步，下一个藏在哪？',
      '蛋糕已缴获！摔了也不掉，这就是传说中的落袋为安。',
      '甜！这块蛋糕锁定了，复活不掉，继续去顺下一块。'
    ],
    respawn: [
      '复活点报到：蛋糕还在，绳子归位，刚才那下就当没发生。',
      '重开一下：箱子归位、怪兽失忆，蛋糕还替你留着。',
      '回到复活点，状态刷新，蛋糕保留，继续整活。',
      '复位完成：绳子重新躺平，怪兽重新上班，你也重新来过。'
    ],
    rescue: [
      '爬上来了！这波自救满分，下次别踩空。',
      '漂亮！贴墙自救成功，别再掉下去表演了。',
      '崖壁：这都能爬上来？行吧，算你厉害。'
    ],
    fallCling: [
      '贴住崖壁了！按住爬行别松手，往上蹭。',
      '贴稳了！按住爬行一路往上，别中途松手。'
    ],
    fallDrop: [
      '<b>{name}</b> 掉下去了！贴住崖壁按住爬行，别松手。',
      '哎呀，<b>{name}</b> 下去了！快贴住崖壁按爬行。',
      '<b>{name}</b>：稳住，贴住崖壁按住爬行，还能爬上去。'
    ],
    deadlock: [
      '绳子卡死了！沿原路退回，或按 <b>R</b> 复位，别硬拽。',
      '绳子：打结了，别硬拽！沿原路退回，或按 <b>R</b> 复位。',
      '卡住了…沿原路退回去，或者按 <b>R</b> 复位重来。'
    ],
    checkpoint: [
      '复活点已点亮：之后摔了从这儿重来，吃过的蛋糕不会掉。',
      '复活点打卡成功！下次摔了不用从头来，蛋糕也还在。',
      '安全屋 +1：复活点记住了，已吃的蛋糕不会吐出来。'
    ],

    // 旧 modeTip 的趣味版
    switch: [
      '换人！现在归 <b>{name}</b> 管，另一位暂时挂机。',
      '现在操控 <b>{name}</b>，绳子那头还是你搭子。'
    ],
    stack: [
      '木箱叠好了！踩上去能够到更高平台，别踢下来。',
      '叠稳了！两层木箱加一起，这回够高了吧？'
    ],
    gateOpen: [
      '机关启动，闸门升起！趁现在过去，别让箱子被挪走。'
    ],
    gateClose: [
      '机关松开，闸门落下…箱子是不是被你拿走了？'
    ],
    liftOn: [
      '机关启动，平台浮现！踩着它去够更高处的蛋糕。'
    ],
    liftOff: [
      '机关松开，平台收起…箱子拿走，平台就下班。'
    ],
    stun: [
      '木箱砸中怪兽！它晕几秒就醒，趁现在赶紧办事。'
    ],
    stomp: [
      '踩中怪兽！它晕几秒就醒，趁现在借力往上跳。',
      '好踩！怪兽晕了，你也弹高了，趁热打铁。'
    ],
    elasticOn: [
      '弹性绳开启：一人起跳，队友被迫蹦迪，别猛拉。'
    ],
    elasticOff: [
      '切回普通绳：它不弹，但拉满照样拽人，配合着走。'
    ],

    // 联机队友掉线 / 回来 / 自己重连
    peerLeave: [
      '队友掉线了…位子给你留着，先别把绳子扯太远。',
      '队友暂时掉线，房间还在。等他回来接着搭档。',
      '队友去和网络搏斗了，你先别把绳子拉满。'
    ],
    peerBack: [
      '队友回来了！刚才的掉线就当去喝了口水。',
      '队友重新上线，默契续费成功，继续！',
      '搭子归位！绳子又能双人折腾了。'
    ],
    netLost: [
      '网络开小差了，正在自动重连…绳子先别松。',
      '信号飘走了，后台正在把你捞回来，稍等。'
    ],
    netBack: [
      '网络回来了！刚才那一小段，就当集体眨了个眼。',
      '重连成功，绳子还在，搭子也还在，继续。'
    ],
    roleHost: [
      '队友掉线，你升职房主了。先稳住，等他重连。',
      '房主接力棒到手！别慌，先等他回来再开。'
    ],

    // 绳子拉太狠 / 快绷不住（把穿模现象包装成魔法绳吐槽）
    ropeShared: [
      '绳子拉太狠会穿模，别问，问就是魔法绳。',
      '再猛拉绳子就要穿破平台了，悠着点。',
      '绳子：我快绷不住了，你们俩收敛点。',
      '别问绳子为什么钻进平台，问就是压力太大。',
      '绳子：再拉我就从平台缝里溜了，轻点拽。'
    ],
    ropeElastic: [
      '弹性绳：再猛拽，我就要穿模特技上线了，悠着点。',
      '弹性绳：轻点拽！再拉我要从平台里弹过去了。',
      '弹性绳：我不是拔河绳，再拽就要表演钻墙了。'
    ],
    ropeNormal: [
      '普通绳不弹，但拉满了也经不起你俩这么拔河。',
      '这绳不弹，再猛拉照样可能穿模，配合着走。',
      '普通绳：我不弹，但拉狠了也会表演钻平台。'
    ],

    // 没事发生时的轮换小提示
    idle: [
      '小提示：踩队友或怪兽的头能跳更高，问就是物理。',
      '记住：掉进坑里贴住崖壁按住爬行，能自己爬回来。',
      '每关三块蛋糕，摔了不会掉；失败能重来，蛋糕不能不吃。',
      '队友掉坑别硬拽，先找崖壁按住爬行，绳子会感谢你。',
      '卡住了就按 <b>R</b> 复位，蛋糕不会掉，别跟机关比耐心。',
      '高墙贴住按爬行，怪兽踩头，箱子压板，记住这三句。',
      '联机别只顾自己冲，绳子那头拴着你的搭子。'
    ],
    idleDuo: [
      '双人配合：一个压板一个过门？不行，箱子压住才能一起走。',
      '队友被怪兽追？踩它头顶，或者把箱子丢过去救场。',
      '俩人站近点再叠箱子，隔太远绳子会先不同意。'
    ]
  };

  // 失败文案：首次失败（每关一次）与普通失败分开；按失败原因给对应提示
  const FAIL_FIRST = {
    spike: [
      '首摔献给尖刺！下次看准空隙再跳，别拿脚试毒。',
      '第一次就献给尖刺…记住：那玩意儿不是地毯。'
    ],
    monster: [
      '首摔献给怪兽！别硬刚，踩它头顶借力，或丢箱子砸晕它。',
      '第一次被弹簧怪亲戚撞了！踩头或丢箱，别硬碰硬。'
    ],
    fall: [
      '首摔献给地心引力！掉坑记得贴住崖壁，按住爬行能自救。',
      '第一次掉坑！贴崖壁按住爬行，你还能爬回来。'
    ],
    rope: [
      '首摔献给绳子极限！别让队友一个人飘太远，收着点。',
      '第一次被绳子坑了…拉太远会脱手，等等队友。'
    ],
    drag: [
      '首摔是买一送一！下次别俩人同时悬空，绳子会哭。',
      '好家伙，第一次就双双坠落…下次错开走。'
    ],
    peer: [
      '队友先替你们试错了！别慌，回复活点，蛋糕还在。'
    ],
    other: [
      '第一次失误而已，复活点见。看清机关再上。'
    ]
  };

  const FAIL_AGAIN = {
    spike: [
      '又和尖刺贴贴了…看准空隙再跳，别急那半拍。',
      '尖刺：说了我不是地毯。下次绕开或跳高一点。'
    ],
    monster: [
      '被弹簧怪亲戚撞飞了…踩它头顶或丢箱子，别硬刚。',
      '别硬刚怪兽！从头顶踩过去能借力，丢箱子能砸晕它。'
    ],
    fall: [
      '深渊加一…掉下去先贴崖壁按住爬行，别让重力赢。',
      '又掉下去了？贴住崖壁按住爬行，绳子还在等你。'
    ],
    rope: [
      '绳子：到极限了！别让队友一个人飘太远，收着点。',
      '拉太远，绳子先罢工了。下次等等队友，别各走各的。'
    ],
    drag: [
      '好家伙，买一送一一起下去了！下次别同时悬空。',
      '被队友拖下去了…绳子：这锅我背一半，另一半你们分。'
    ],
    peer: [
      '队友先失误了，复活点集合。别急，蛋糕还在原地。',
      '队友那边翻车了！没关系，回来再战，绳子没断。'
    ],
    other: [
      '失误而已，复活点重新出发。蛋糕还在，别上头。',
      '又回复活点了…深呼吸，看清机关再走。'
    ]
  };

  // 定时事件表：cat 用于冷却去重，deck 用于轮换文案，priority 越高越优先
  const EVENTS = {
    switch:       { pool: 'switch',       dur: 2.6, priority: 60, cd: 0.8,  tone: '' },
    stack:        { pool: 'stack',        dur: 2.4, priority: 60, cd: 3.0,  tone: 'good' },
    gateOpen:     { pool: 'gateOpen',     cat: 'gate', dur: 2.4, priority: 60, cd: 2.5, tone: 'good' },
    gateClose:    { pool: 'gateClose',    cat: 'gate', dur: 2.4, priority: 60, cd: 2.5, tone: 'fun' },
    liftOn:       { pool: 'liftOn',       cat: 'lift', dur: 2.4, priority: 60, cd: 2.5, tone: 'good' },
    liftOff:      { pool: 'liftOff',      cat: 'lift', dur: 2.4, priority: 60, cd: 2.5, tone: 'fun' },
    stun:         { pool: 'stun',         cat: 'monster', dur: 2.4, priority: 60, cd: 4.0,  tone: 'good' },
    stomp:        { pool: 'stomp',        cat: 'monster', dur: 2.4, priority: 60, cd: 4.0,  tone: 'fun' },
    elasticOn:    { pool: 'elasticOn',    cat: 'rule', dur: 3.2, priority: 62, cd: 1.0, tone: 'fun' },
    elasticOff:   { pool: 'elasticOff',   cat: 'rule', dur: 3.2, priority: 62, cd: 1.0, tone: 'fun' },
    checkpoint:   { pool: 'checkpoint',   dur: 2.8, priority: 64, cd: 4.0,  tone: 'good' },
    cake:         { pool: 'cake',         dur: 2.6, priority: 70, cd: 1.6,  tone: 'good' },
    respawn:      { pool: 'respawn',      dur: 2.4, priority: 66, cd: 2.5,  tone: '' },
    rescue:       { pool: 'rescue',       dur: 2.0, priority: 66, cd: 4.0,  tone: 'good' },
    peerLeave:    { pool: 'peerLeave',    key: 'peerGone', cat: 'peer', dur: 3.0, priority: 82, cd: 4.0,  tone: 'fun' },
    peerBack:     { pool: 'peerBack',     cat: 'peerBack', dur: 2.8, priority: 82, cd: 4.0,  tone: 'good' },
    netLost:      { pool: 'netLost',      dur: 2.8, priority: 80, cd: 12.0, tone: 'fun' },
    netBack:      { pool: 'netBack',      dur: 2.6, priority: 80, cd: 6.0,  tone: 'good' },
    roleHost:     { pool: 'roleHost',     key: 'peerGone', cat: 'peer', dur: 3.0, priority: 82, cd: 4.0,  tone: 'fun' }
  };

  // 靠近触发的参数：range 触发距离（世界单位）、need 需停留秒数、cd 同类冷却、bias 选词偏向
  const PROX = {
    monster: { range: 66, need: 0.28, cd: 16, bias: 0.25, tone: 'fun' },
    crate:   { range: 40, need: 0.25, cd: 15, bias: 0.10, tone: '' },
    plate:   { range: 56, need: 0.28, cd: 15, bias: 0.16, tone: '' },
    wall:    { range: 38, need: 0.26, cd: 16, bias: 0.18, tone: '' },
    pit:     { range: 26, need: 0.22, cd: 16, bias: 0.22, tone: 'fun' },
    spike:   { range: 44, need: 0.25, cd: 16, bias: 0.24, tone: '' },
    gate:    { range: 54, need: 0.32, cd: 14, bias: 0.06, tone: '' },
    lift:    { range: 58, need: 0.32, cd: 14, bias: 0.06, tone: '' }
  };

  const CFG = {
    ambientGap: 5.5,      // 两条环境提示之间至少间隔（含开局提示后的保护时间）
    idleEvery: 15,        // 没有新机关可提示时，闲聊轮换间隔
    proxStart: 0.9,       // 开局 0.9 秒内不扫描附近机关，先让开场白说完
    proxInvuln: 0.6,      // 复活无敌闪烁期间不弹附近提示，避免复活即刷屏
    ropeStart: 1.0,       // 开局 1 秒内不吐槽绳子
    ropeChance: 0.78,     // 绷紧事件只有约 3/4 概率真的弹，避免每次都刷
    ropeCdMin: 13,        // 绳子吐槽冷却 13~18 秒
    ropeCdMax: 18,
    ropeMissCd: 5,        // 概率没中时，至少再等 5 秒才尝试下一次
    pendingMax: 6,        // 待播队列最多 6 条
    pendingTtl: 3.2       // 排队事件在时长之外最多再等多久
  };

  function pool(name) {
    return POOLS[name] || [];
  }

  function format(text, vars) {
    if (!text) return '';
    return String(text).replace(/\{(\w+)\}/g, (m, k) => (
      vars && vars[k] != null && vars[k] !== '' ? String(vars[k]) : ''
    ));
  }

  function shuffle(arr, rng) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const t = arr[i]; arr[i] = arr[j]; arr[j] = t;
    }
    return arr;
  }

  function reasonGroup(reason) {
    const s = String(reason || '');
    if (/同伴失误|队友/.test(s)) return 'peer';
    if (/尖刺/.test(s)) return 'spike';
    if (/怪兽/.test(s)) return 'monster';
    if (/拖/.test(s)) return 'drag';
    if (/绳/.test(s)) return 'rope';
    if (/深渊|掉|坠/.test(s)) return 'fall';
    return 'other';
  }

  function levelMeta(def) {
    def = def || {};
    return {
      walls: (def.solids || []).some((r) => r && r[4] === 'wall'),
      monsters: (def.monsters || []).length > 0,
      crates: (def.crates || []).length > 0,
      plates: (def.plates || []).length > 0 || (def.gates || []).length > 0 || (def.lifts || []).length > 0
    };
  }

  class TipDirector {
    constructor(opts) {
      opts = opts || {};
      this.cfg = Object.assign({}, CFG, opts.cfg || {});
      this.rng = typeof opts.rng === 'function' ? opts.rng : Math.random;

      this.time = 0;
      this.level = null;
      this.startedAt = 0;
      this.active = null;
      this.lastAmbient = null;
      this.lastAmbientAt = -1e9;
      this.lastChangeAt = -1e9;
      this.pending = [];
      this.seq = 0;

      this.decks = new Map();        // 各类文案的洗牌袋，抽完再洗，避免连续重复
      this.lastEmitted = new Map();
      this.catReadyAt = new Map();   // 类别冷却截止时间
      this.zoneSeen = new Set();     // 本关已经提示过的具体对象 / 坑沿
      this.dwell = new Map();        // 靠近停留累计
      this.failSeen = false;         // 本关是否已经触发过「首次失败」

      this.rope = { armed: true, prevDist: null, vel: 0, cdUntil: 0 };
    }

    // 进入新关卡：清掉本关状态，立刻给出开场白（弹性绳 / 普通绳 + 关卡机制 + 通用）
    enterLevel(info) {
      info = info || {};
      const def = info.def || {};
      const index = Math.max(0, info.index | 0);
      this.level = {
        index,
        number: index + 1,
        def,
        elastic: !!info.elastic,
        mode: info.mode || 'solo',
        meta: levelMeta(def)
      };
      this.pending = [];
      this.active = null;
      this.lastAmbient = null;
      this.lastAmbientAt = this.time;
      this.startedAt = this.time;
      this.failSeen = false;
      this.zoneSeen.clear();
      this.dwell.clear();
      this.catReadyAt.clear();
      this.rope = {
        armed: true,
        prevDist: null,
        vel: 0,
        cdUntil: this.time + 2.2
      };

      let startPool = (this.level.elastic ? pool('startElastic') : pool('startNormal')).slice();
      startPool = startPool.concat(pool('startGeneric'));
      const meta = this.level.meta;
      if (meta.walls) startPool = startPool.concat(pool('startWalls'));
      if (meta.monsters) startPool = startPool.concat(pool('startMonsters'));
      if (meta.crates) startPool = startPool.concat(pool('startCrates'));
      if (meta.plates) startPool = startPool.concat(pool('startPlates'));
      if (this.level.mode === 'duo') startPool = startPool.concat(pool('startDuo'));

      const html = this.pickFromPool('start', startPool, { n: this.level.number });
      if (html) {
        this.setActive({
          key: 'start',
          kind: 'ambient',
          cat: 'start',
          html,
          tone: '',
          priority: 45,
          until: Infinity
        });
      }
      return this.current();
    }

    // 手动复位 / 按钮复位（失败由 fail() 负责，不重复报道）
    event(kind, data) {
      if (!this.level) return false;
      const def = EVENTS[kind];
      if (!def) return false;
      return this.emitEvent(kind, def, data || {});
    }

    // 联机房主切换绳子规则时同步给字幕导演（只影响文案选择，不动绳子本身）
    setElastic(on) {
      if (this.level) this.level.elastic = !!on;
    }

    // 失败播报：首次失败每关只触发一次，之后走普通失败池；文案本身带下一次的提示
    fail(reason, opts) {
      opts = opts || {};
      if (!this.level) return false;
      const now = this.time;
      const grp = reasonGroup(reason);
      let first = false;
      if (!opts.noFirst && !this.failSeen) {
        first = true;
        this.failSeen = true;
      } else if (grp === 'peer' && !this.failSeen) {
        // 队友先失误：用「首败」口吻，但不消耗自己的首次失败
        first = true;
      }
      const table = first ? FAIL_FIRST : FAIL_AGAIN;
      const textPool = table[grp] || table.other;
      const deckKey = 'fail:' + (first ? 'first:' : 'again:') + grp;
      const html = this.pickFromPool(deckKey, textPool, { name: opts.name || '' });
      const dur = first ? 2.7 : 2.1;
      this.setActive({
        key: 'fail',
        kind: 'event',
        cat: 'fail',
        html,
        tone: 'bad',
        priority: 100,
        duration: dur,
        until: now + dur,
        seq: ++this.seq
      });
      return true;
    }

    // 每帧驱动：临界状态 > 定时事件 > 靠近提示 > 闲聊轮换；同时检查绳子吐槽
    tick(dt, ctx) {
      let step = Number(dt) || 0;
      if (step < 0) step = 0;
      if (step > 0.1) step = 0.1;
      this.time += step;
      if (!this.level) return this.current();

      ctx = ctx || {};
      const now = this.time;
      const players = ctx.players || [];
      const rope = ctx.rope || null;
      this.prunePending();

      // 1) 坠落 / 绳子卡死：持续性状态，优先于事件（失败播报除外）
      const st = this.detectState(players, rope);
      if (st) {
        const cur = this.active;
        const failKeeps = !!(cur && cur.kind === 'event' && cur.priority > st.priority && cur.until > now);
        const sameState = !!(cur && cur.kind === 'state' && cur.key === st.key);
        if (!failKeeps && !sameState) {
          this.setActive({
            key: st.key,
            kind: 'state',
            cat: st.key,
            html: st.make(),
            tone: 'warn',
            priority: st.priority,
            until: Infinity
          });
        }
        // 状态期间只更新绳长速度，不触发绳子吐槽 / 附近提示
        this.trackRope(step, rope, players, false);
        return this.current();
      }

      // 坠崖/卡死状态结束：先让出位置，下面统一从待播 / 环境提示里挑
      if (this.active && this.active.kind === 'state') this.active = null;

      // 2) 定时事件到点：优先播待播队列，没有就回到上一条环境提示
      if (!this.active || (this.active.kind === 'event' && this.active.until <= now)) {
        this.resolveAfterActive(now);
      }

      // 3) 绳子拉太狠吐槽：只在环境提示/空位时偶尔弹，占地比事件小
      const canRope = !this.active || this.active.kind === 'ambient';
      this.trackRope(step, rope, players, canRope);

      // 4) 靠近机关 / 危险的停留累计与候选挑选
      const cand = this.updateProximity(step, ctx);

      // 5) 当前是环境提示时：有合格候选就换，没新东西就按闲聊节拍轮换
      if (this.active && this.active.kind === 'ambient') {
        const gapOk = now - this.lastAmbientAt >= this.cfg.ambientGap;
        if (cand && gapOk) {
          this.showProximity(cand);
        } else if (now - this.lastAmbientAt >= this.cfg.idleEvery) {
          this.showIdle();
        }
      }
      return this.current();
    }

    current() {
      return this.active;
    }

    // ------------------------------ 内部：选择与排序 ------------------------------

    setActive(entry) {
      this.active = entry;
      this.lastChangeAt = this.time;
      if (entry.kind === 'ambient') {
        this.lastAmbient = entry;
        this.lastAmbientAt = this.time;
      }
    }

    // 洗牌袋抽文案：抽完之前不重复；池子变化（切模式/换关）时自动过滤旧袋
    pickFromPool(deckKey, textPool, vars) {
      if (!textPool || !textPool.length) return '';
      let deck = (this.decks.get(deckKey) || []).filter((s) => textPool.indexOf(s) >= 0);
      const last = this.lastEmitted.get(deckKey);
      if (!deck.length) {
        deck = shuffle(textPool.slice(), this.rng);
        if (deck.length > 1 && deck[0] === last) {
          const j = 1 + Math.floor(this.rng() * (deck.length - 1));
          const t = deck[0]; deck[0] = deck[j]; deck[j] = t;
        }
      }
      let pick = deck.shift();
      if (pick === last && deck.length) {
        const alt = deck.shift();
        deck.push(pick);
        pick = alt;
      }
      this.decks.set(deckKey, deck);
      this.lastEmitted.set(deckKey, pick);
      return format(pick, vars);
    }

    emitEvent(kind, def, data) {
      const now = this.time;
      const cat = def.cat || kind;
      const cdKey = 'ev:' + cat;
      if (def.cd && now < (this.catReadyAt.get(cdKey) || 0)) return false;

      const dataKey = data.key != null ? ':' + String(data.key) : '';
      const key = (def.key || kind) + dataKey;
      if (this.active && this.active.key === key && this.active.until > now) return false;

      const deckKey = def.deck || def.pool || kind;
      const textPool = pool(def.pool);
      const vars = Object.assign({}, data, { name: data.name || '' });
      const html = this.pickFromPool(deckKey, textPool, vars);
      if (!html) return false;

      const dur = def.dur || 2.4;
      const entry = {
        key,
        kind: 'event',
        cat,
        html,
        tone: def.tone || '',
        priority: def.priority || 60,
        duration: dur,
        until: now + dur,
        expireAt: now + dur + this.cfg.pendingTtl,
        seq: ++this.seq
      };
      if (def.cd) this.catReadyAt.set(cdKey, now + def.cd);
      return this.introduce(entry);
    }

    // 尝试把 entry 放到台前：高优先级直接顶掉；否则排队（有 TTL，过期丢弃）
    introduce(entry) {
      const now = this.time;
      const cur = this.active;
      const alive = !!(cur && cur.until > now);
      if (!alive || entry.priority > cur.priority) {
        this.setActive(entry);
        return true;
      }
      return this.queue(entry);
    }

    queue(entry) {
      if (!entry.expireAt) entry.expireAt = this.time + entry.duration + this.cfg.pendingTtl;
      if (entry.expireAt <= this.time) return false;
      this.pending.push(entry);
      if (this.pending.length > this.cfg.pendingMax) {
        // 队列满了：丢掉优先级最低、最早的一条；同优先级丢最早的，保住最新事件
        let dropIdx = 0;
        for (let i = 1; i < this.pending.length; i++) {
          const a = this.pending[i];
          const b = this.pending[dropIdx];
          if (a.priority < b.priority || (a.priority === b.priority && a.seq < b.seq)) dropIdx = i;
        }
        this.pending.splice(dropIdx, 1);
      }
      return true;
    }

    prunePending() {
      const now = this.time;
      if (!this.pending.length) return;
      this.pending = this.pending.filter((e) => e.expireAt > now);
    }

    popPending() {
      this.prunePending();
      if (!this.pending.length) return null;
      let best = 0;
      for (let i = 1; i < this.pending.length; i++) {
        const a = this.pending[i];
        const b = this.pending[best];
        if (a.priority > b.priority || (a.priority === b.priority && a.seq < b.seq)) best = i;
      }
      return this.pending.splice(best, 1)[0];
    }

    resolveAfterActive(now) {
      const next = this.popPending();
      if (next) {
        next.until = now + next.duration;
        this.setActive(next);
        return;
      }
      if (this.lastAmbient) {
        // 回到事件前的环境提示（重新计时，保证读得完再换下一条）
        this.setActive(this.lastAmbient);
        return;
      }
      this.showIdle();
    }

    // ------------------------------ 内部：状态 / 绳子 / 附近机关 ------------------------------

    detectState(players, rope) {
      let fall = null;
      let clinging = false;
      for (let i = 0; i < players.length; i++) {
        const p = players[i];
        if (!p || !p.falling) continue;
        if (!fall) fall = p;
        if (p.cling) clinging = true;
      }
      if (fall) {
        if (clinging) {
          return {
            key: 'fall:cling',
            priority: 95,
            make: () => this.pickFromPool('fallCling', pool('fallCling'), {})
          };
        }
        const slot = fall.slot | 0;
        return {
          key: 'fall:drop:' + slot,
          priority: 95,
          make: () => this.pickFromPool('fallDrop:' + slot, pool('fallDrop'), { name: fall.name || '' })
        };
      }
      if (rope && rope.deadlocked) {
        return {
          key: 'deadlock',
          priority: 92,
          make: () => this.pickFromPool('deadlock', pool('deadlock'), {})
        };
      }
      return null;
    }

    trackRope(dt, rope, players, allowEmit) {
      const r = this.rope;
      if (!rope || !(rope.maxLen > 0)) {
        r.prevDist = null;
        r.vel = 0;
        return false;
      }
      const now = this.time;
      const dist = Number(rope.dist) || 0;
      const had = r.prevDist != null;
      const rawVel = had ? (dist - r.prevDist) / Math.max(dt, 1 / 240) : 0;
      r.prevDist = dist;
      r.vel = had ? (r.vel * 0.55 + rawVel * 0.45) : 0;
      if (r.vel > 4000) r.vel = 4000;
      if (r.vel < -4000) r.vel = -4000;

      const tension = Math.max(0, Math.min(1, Number(rope.tension) || 0));
      const maxLen = rope.maxLen || 124;
      const rest = rope.rest || 0;
      const nearMax = dist >= maxLen - 12 || tension >= 0.86;
      const yanked = r.vel >= 120 && tension >= 0.5 && dist >= rest + 8;
      const airFast = players.some((p) => p && (!p.onGround || p.falling) && Math.abs(p.vy || 0) >= 170);
      const hot = nearMax || yanked || (airFast && tension >= 0.68);
      const calm = tension <= 0.45 && r.vel < 80;
      if (calm) r.armed = true;

      if (!allowEmit || !r.armed || !hot) return false;
      if (now - this.startedAt < this.cfg.ropeStart || now < r.cdUntil) return false;
      // 一次绷紧只掷一次骰子；概率没中就等绳子松下来，再隔几秒才试
      r.armed = false;
      if (this.rng() >= this.cfg.ropeChance) {
        r.cdUntil = now + this.cfg.ropeMissCd;
        return false;
      }
      const elastic = !!(this.level && this.level.elastic);
      const textPool = pool('ropeShared').concat(pool(elastic ? 'ropeElastic' : 'ropeNormal'));
      const deckKey = elastic ? 'rope:elastic' : 'rope:normal';
      const html = this.pickFromPool(deckKey, textPool, {});
      if (!html) return false;
      r.cdUntil = now + this.cfg.ropeCdMin + this.rng() * (this.cfg.ropeCdMax - this.cfg.ropeCdMin);
      const dur = 2.9;
      return this.introduce({
        key: 'rope',
        kind: 'event',
        cat: 'rope',
        html,
        tone: 'fun',
        priority: 59,
        duration: dur,
        until: now + dur,
        expireAt: now + dur + this.cfg.pendingTtl,
        seq: ++this.seq
      });
    }

    updateProximity(dt, ctx) {
      const now = this.time;
      const cands = this.findCandidates(ctx);
      const next = new Map();
      for (let i = 0; i < cands.length; i++) {
        const c = cands[i];
        const prev = this.dwell.get(c.key) || 0;
        next.set(c.key, Math.min(2.0, prev + dt));
      }
      this.dwell = next;

      let best = null;
      let bestScore = -1e9;
      for (let i = 0; i < cands.length; i++) {
        const c = cands[i];
        if (this.zoneSeen.has(c.key)) continue;
        if ((next.get(c.key) || 0) < c.need) continue;
        if (now < (this.catReadyAt.get('prox:' + c.cat) || 0)) continue;
        let score = 1 - Math.max(0, c.dist) / Math.max(1, c.range);
        if (c.isPit) score += 0.10;               // 站在坑沿比远处经过更值得提醒
        if (score > bestScore) {
          bestScore = score;
          best = c;
        }
      }
      return best;
    }

    findCandidates(ctx) {
      const out = [];
      if (!ctx || !ctx.world || !ctx.players) return out;
      const now = this.time;
      if (now - this.startedAt < this.cfg.proxStart) return out;

      const world = ctx.world;
      const def = ctx.levelDef || (this.level && this.level.def) || {};
      const players = [];
      for (let i = 0; i < ctx.players.length; i++) {
        const p = ctx.players[i];
        if (!p || p.falling) continue;
        if ((p.invuln || 0) > this.cfg.proxInvuln) continue;   // 复活保护期内先不提醒
        players.push(p);
      }
      if (!players.length) return out;

      const rectDist = (p, r) => {
        const dx = Math.max(r.x - p.cx, 0, p.cx - (r.x + r.w));
        const dy = Math.max(r.y - p.cy, 0, p.cy - (r.y + r.h));
        return Math.hypot(dx, dy);
      };
      const consider = (key, cat, r, cfgOverride) => {
        if (this.zoneSeen.has(key)) return;
        const spec = PROX[cat];
        const range = cfgOverride && cfgOverride.range != null ? cfgOverride.range : spec.range;
        let best = Infinity;
        for (let i = 0; i < players.length; i++) {
          const d = rectDist(players[i], r);
          if (d < best) best = d;
        }
        if (best <= range) {
          out.push({
            key,
            cat,
            dist: best,
            range,
            need: cfgOverride && cfgOverride.need != null ? cfgOverride.need : spec.need
          });
        }
      };

      // 怪兽（眩晕中的不提醒，免得刚踩完就吐槽）
      if (Array.isArray(ctx.monsters)) {
        for (let i = 0; i < ctx.monsters.length; i++) {
          const m = ctx.monsters[i];
          if (!m || (m.stunT || 0) > 0) continue;
          consider('mon:' + i, 'monster', m);
        }
      }

      if (Array.isArray(ctx.crates)) {
        for (let i = 0; i < ctx.crates.length; i++) {
          const cr = ctx.crates[i];
          if (!cr || cr.heldBy) continue;
          consider('crate:' + i, 'crate', cr);
        }
      }

      if (world.plates) {
        for (let i = 0; i < world.plates.length; i++) {
          const pl = world.plates[i];
          consider('plate:' + i, 'plate', { x: pl.x, y: pl.y - 12, w: pl.w, h: 14 });
        }
      }
      if (world.gates) {
        for (let i = 0; i < world.gates.length; i++) {
          const g = world.gates[i];
          if (g.open) continue;
          consider('gate:' + i, 'gate', g);
        }
      }
      if (world.lifts) {
        for (let i = 0; i < world.lifts.length; i++) {
          const l = world.lifts[i];
          if (l.active) continue;
          consider('lift:' + i, 'lift', l);
        }
      }
      if (world.solids) {
        for (let i = 0; i < world.solids.length; i++) {
          const s = world.solids[i];
          if (!s || s.tag !== 'wall') continue;
          consider('wall:' + i, 'wall', s);
        }
      }
      if (world.spikes) {
        for (let i = 0; i < world.spikes.length; i++) {
          consider('spike:' + i, 'spike', world.spikes[i]);
        }
      }

      // 坑沿：脚下踩着较宽的平台，且离平台边缘很近，边缘外几格都是空的 → 前面有坑
      const pitRange = PROX.pit.range;
      for (let pi = 0; pi < players.length; pi++) {
        const p = players[pi];
        if (!p.onGround) continue;
        const feet = p.y + p.h;
        for (let si = 0; si < world.solids.length; si++) {
          const s = world.solids[si];
          if (!s || s.w < 36 || s.h < 12) continue;
          if (Math.abs(feet - s.y) > 2.5) continue;
          if (p.cx < s.x - 1 || p.cx > s.x + s.w + 1) continue;
          const edges = [
            { side: 'L', edge: p.x - s.x, probeX: s.x - 9 },
            { side: 'R', edge: (s.x + s.w) - (p.x + p.w), probeX: s.x + s.w + 5 }
          ];
          for (let e = 0; e < edges.length; e++) {
            const edge = edges[e].edge;
            if (edge < -2 || edge > pitRange) continue;
            if (edges[e].probeX < 0 || edges[e].probeX + 4 > world.width) continue;
            const key = 'pit:' + si + ':' + edges[e].side;
            if (this.zoneSeen.has(key)) continue;
            let freeDrop = true;
            for (const dy of [8, 22, 40]) {
              if (!world.rectFree(edges[e].probeX, feet + dy, 4, 6)) { freeDrop = false; break; }
            }
            if (!freeDrop) continue;
            out.push({
              key,
              cat: 'pit',
              dist: Math.max(0, edge),
              range: pitRange,
              need: PROX.pit.need,
              isPit: true
            });
          }
        }
      }
      void def;
      return out;
    }

    showProximity(c) {
      const spec = PROX[c.cat];
      const html = this.pickFromPool('prox:' + c.cat, pool(c.cat), {});
      if (!html) return;
      this.zoneSeen.add(c.key);
      this.catReadyAt.set('prox:' + c.cat, this.time + (spec.cd || 14));
      this.setActive({
        key: 'prox:' + c.key,
        kind: 'ambient',
        cat: c.cat,
        html,
        tone: spec.tone || '',
        priority: 30,
        until: Infinity
      });
    }

    showIdle() {
      if (!this.level) return;
      let textPool = pool('idle').slice();
      if (this.level.mode === 'duo') textPool = textPool.concat(pool('idleDuo'));
      const html = this.pickFromPool('idle', textPool, { n: this.level.number });
      if (!html) return;
      this.setActive({
        key: 'idle',
        kind: 'ambient',
        cat: 'idle',
        html,
        tone: '',
        priority: 10,
        until: Infinity
      });
    }
  }

  root.RopeTips = {
    create: (opts) => new TipDirector(opts),
    TipDirector,
    POOLS,
    FAIL_FIRST,
    FAIL_AGAIN,
    EVENTS,
    PROX,
    CFG,
    format,
    reasonGroup,
    levelMeta
  };
})(typeof window !== 'undefined' ? window : globalThis);
