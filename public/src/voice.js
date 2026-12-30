// 声网 Agora 实时语音：麦克风上行 + 队友下行播放
// Token 不再写死：每次进频道前向服务器现取（rope-duo-server 的 GET /agora-token）
const Voice = (() => {
  const TOKEN_API = 'https://chain-production-40119ce8.up.railway.app/agora-token';
  const CHANNEL = 'game';
  const TOKEN_TIMEOUT_MS = 8000;   // 取 Token 的超时（毫秒）
  // 优先用仓库内自带的 SDK（vendor/），CDN 只作兜底，避免被墙或被拦
  const SDK_URLS = [
    'vendor/AgoraRTC_N-production.js',
    'https://cdn.jsdelivr.net/npm/agora-rtc-sdk-ng@4.23.4/AgoraRTC_N-production.js'
  ];
  // 服务器返回的 error 码 → 人话提示
  const TOKEN_ERRS = {
    agora_not_configured: '服务器未配置语音密钥',
    agora_dep_missing: '服务器缺少 agora-token 依赖',
    invalid_uid: 'uid 不合法',
    token_build_failed: '服务器生成 Token 失败'
  };
  // 非安全上下文提示：手机浏览器用 http://局域网IP 打开时，浏览器不暴露 navigator.mediaDevices，
  // 也不会弹麦克风权限窗——这是浏览器限制，不是代码逻辑错误
  const INSECURE_MSG = '请用 HTTPS 或 localhost 访问，或打包 APK 测试';

  let client = null;
  let micTrack = null;
  let sdkTask = null;
  const remoteTracks = new Set();
  const listeners = [];

  const state = {
    sdk: 'idle',      // idle | loading | ready | error
    joined: false,
    mic: false,
    hear: true,
    peers: 0,
    error: ''
  };

  function emit() {
    for (const fn of listeners) {
      try { fn(state); } catch (_) { /* 忽略 */ }
    }
  }

  function injectScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.async = true;
      s.onload = () => (window.AgoraRTC ? resolve(window.AgoraRTC) : reject(new Error('sdk_missing')));
      s.onerror = () => reject(new Error('sdk_load_failed'));
      document.head.appendChild(s);
    });
  }

  function loadSdk() {
    if (window.AgoraRTC) { state.sdk = 'ready'; return Promise.resolve(window.AgoraRTC); }
    if (sdkTask) return sdkTask;
    state.sdk = 'loading';
    sdkTask = SDK_URLS.reduce(
      (chain, url) => chain.catch(() => injectScript(url)),
      Promise.reject(new Error('idle'))
    ).then((sdk) => {
      state.sdk = 'ready';
      return sdk;
    }).catch((e) => {
      state.sdk = 'error';
      throw e;
    });
    return sdkTask;
  }

  // 两个人在同一个频道里必须用不同 uid：房主 1000，客人 1001
  // 需要固定 uid 时用 index.html?voiceuid=1234 覆盖
  function myUid() {
    try {
      const m = String((typeof location !== 'undefined' && location.search) || '').match(/[?&]voiceuid=(\d+)/);
      if (m) return Number(m[1]);
    } catch (_) { /* 忽略 */ }
    const role = (typeof Net !== 'undefined' && Net && Number(Net.role)) || 0;
    return 1000 + role;
  }

  // 当前环境是否提供麦克风采集 API（仅安全上下文 HTTPS / localhost / 打包后的 WebView 才有）
  function hasMicApi() {
    return typeof navigator !== 'undefined' && !!navigator.mediaDevices
      && typeof navigator.mediaDevices.getUserMedia === 'function';
  }

  // 把 Agora 的报错翻译成人话，方便判断是 Token 还是权限问题
  function errText(e) {
    const raw = String((e && (e.code || e.name)) || '') + ' ' + String((e && e.message) || '');
    if (/INVALID_TOKEN|TOKEN_EXPIRED|token/i.test(raw)) return 'Token 无效或已过期';
    if (/GATEWAY|CAN_NOT_GET/i.test(raw)) return '连不上声网网关（网络或 AppID）';
    if (/UID_CONFLICT|duplicate/i.test(raw)) return 'uid 冲突（对方占用了同一个 uid）';
    if (/PERMISSION|NOT_ALLOWED|DEVICE/i.test(raw)) return '麦克风被浏览器拦截';
    if (/INVALID_PARAMS/i.test(raw)) return '参数不合法（频道名或 uid 与 Token 不匹配）';
    return String((e && (e.code || e.name)) || '未知错误');
  }

  function applyHear() {
    for (const t of remoteTracks) {
      try { t.setVolume(state.hear ? 100 : 0); } catch (_) { /* 忽略 */ }
    }
  }

  function makeClient(AgoraRTC) {
    const c = AgoraRTC.createClient({ mode: 'rtc', codec: 'vp8' });
    c.on('user-published', async (user, mediaType) => {
      if (mediaType !== 'audio') return;
      try {
        await c.subscribe(user, 'audio');
        if (user.audioTrack) {
          remoteTracks.add(user.audioTrack);
          try { user.audioTrack.play(); } catch (_) { /* 自动播放被拦，等下一次点击 */ }
          user.audioTrack.setVolume(state.hear ? 100 : 0);
        }
        state.peers = 1;
        state.error = '';
      } catch (e) {
        state.error = 'subscribe_failed';
        console.warn('[voice] 订阅队友音频失败', e);
      }
      emit();
    });
    c.on('user-unpublished', (user, mediaType) => {
      if (mediaType !== 'audio') return;
      if (user.audioTrack) remoteTracks.delete(user.audioTrack);
      state.peers = 0;
      emit();
    });
    c.on('user-left', () => {
      state.peers = 0;
      emit();
    });
    c.on('connection-state-change', (cur, prev, reason) => {
      if (cur === 'DISCONNECTED') {
        state.joined = false;
        state.mic = false;
        state.peers = 0;
      }
      if (cur === 'DISCONNECTED' && reason === 'BANNED') state.error = 'banned';
      emit();
    });
    return c;
  }

  // 向服务器要一个绑定当前 uid 的动态 RTC Token（带超时）；失败抛出带中文说明的错误
  async function fetchToken(uid) {
    const url = TOKEN_API + '?channel=' + encodeURIComponent(CHANNEL) + '&uid=' + encodeURIComponent(uid);
    const ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => { try { ctrl.abort(); } catch (_) { /* 忽略 */ } }, TOKEN_TIMEOUT_MS) : null;
    let res;
    try {
      res = await fetch(url, { method: 'GET', cache: 'no-store', signal: ctrl ? ctrl.signal : undefined });
    } catch (e) {
      const aborted = !!(e && /abort/i.test(String(e.name || e.message || '')));
      throw new Error(aborted ? '请求超时' : '连不上服务器');
    } finally {
      if (timer) clearTimeout(timer);
    }
    let data = null;
    try { data = await res.json(); } catch (_) { /* 非 JSON 响应 */ }
    if (!res.ok || !data || !data.token || !data.appId) {
      const reason = (data && (TOKEN_ERRS[data.error] || data.message || data.error)) || ('HTTP ' + (res && res.status));
      throw new Error(reason);
    }
    return { appId: String(data.appId), token: String(data.token) };
  }

  // 进频道：先向服务器要一个绑定本机 uid 的新 Token，再交给声网 SDK join
  async function ensureJoined() {
    if (state.joined) return true;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      state.error = 'offline';
      emit();
      return false;
    }
    const uid = myUid();
    let appId = '';
    let token = '';
    try {
      ({ appId, token } = await fetchToken(uid));
    } catch (e1) {
      console.warn('[voice] 获取语音 Token 失败', e1 && e1.message);
      state.joined = false;
      state.error = '获取语音 Token 失败：' + ((e1 && e1.message) || '网络异常');
      emit();
      return false;
    }
    try {
      const AgoraRTC = await loadSdk();
      if (!client) client = makeClient(AgoraRTC);
      await client.join(appId, CHANNEL, token, uid);
      state.joined = true;
      state.error = '';
    } catch (e2) {
      console.warn('[voice] 进频道失败', e2 && (e2.name || e2.code), e2 && e2.message);
      state.joined = false;
      state.error = errText(e2);
    }
    emit();
    return state.joined;
  }

  return {
    state,
    onChange(fn) { listeners.push(fn); },
    get error() { return state.error; },
    get joined() { return state.joined; },

    // 开麦克风：先保证在频道里，再采集并推流
    async setMic(on) {
      if (!on) {
        if (micTrack && client) {
          try { await client.unpublish(micTrack); } catch (_) { /* 忽略 */ }
          try { micTrack.setEnabled(false); } catch (_) { /* 忽略 */ }
        }
        state.mic = false;
        emit();
        return true;
      }
      // 先检测 navigator.mediaDevices?.getUserMedia：非安全上下文（http://局域网IP）下浏览器不提供，
      // 也不会弹权限窗——直接给明确提示，不去请求 Token / 不进频道（听筒 setHear 的逻辑不受影响）
      if (!hasMicApi()) {
        state.mic = false;
        state.error = INSECURE_MSG;
        emit();
        return false;
      }
      const ok = await ensureJoined();
      if (!ok) { state.mic = false; emit(); return false; }
      try {
        const AgoraRTC = await loadSdk();
        if (!micTrack) micTrack = await AgoraRTC.createMicrophoneAudioTrack();
        micTrack.setEnabled(true);
        await client.publish(micTrack);
        state.mic = true;
        state.error = '';
      } catch (e) {
        console.warn('[voice] 麦克风开启失败', e && (e.name || e.code), e && e.message);
        state.mic = false;
        const raw = String((e && (e.code || e.name)) || '') + ' ' + String((e && e.message) || '');
        state.error = /PERMISSION|NOT_ALLOWED|DEVICE|getUserMedia|NOT_SUPPORTED/i.test(raw) ? 'mic_blocked'
          : (/SecurityError|secure origin|insecure|NotSupportedError/i.test(raw) ? INSECURE_MSG : errText(e));
      }
      emit();
      return state.mic;
    },

    // 听筒：只影响队友音频音量，不退出频道
    async setHear(on) {
      state.hear = !!on;
      if (state.hear) await ensureJoined();
      applyHear();
      emit();
      return state.hear;
    },

    // 离开频道（退出关卡 / 回主菜单时调用）
    async leave() {
      try {
        if (micTrack) { micTrack.stop(); micTrack.close(); micTrack = null; }
        remoteTracks.clear();
        if (client) await client.leave();
      } catch (_) { /* 忽略 */ }
      state.joined = false;
      state.mic = false;
      state.peers = 0;
      emit();
    }
  };
})();
