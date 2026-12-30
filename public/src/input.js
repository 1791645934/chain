// 键盘 + 触屏虚拟按键输入：区分「按住」与「本帧刚按下」
const Input = (() => {
  const held = new Set();
  const fresh = new Set();
  const BLOCK = new Set([
    'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'KeyW', 'KeyA', 'KeyS', 'KeyD'
  ]);

  // 正在输入聊天文字时，键盘不该再驱动角色
  const typing = (e) => {
    const t = e.target;
    return !!(t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable));
  };

  window.addEventListener('keydown', (e) => {
    if (typing(e)) return;
    if (BLOCK.has(e.code)) e.preventDefault();
    if (!e.repeat) fresh.add(e.code);
    held.add(e.code);
  });
  window.addEventListener('keyup', (e) => {
    if (typing(e)) return;
    held.delete(e.code);
  });
  window.addEventListener('blur', () => held.clear());

  return {
    down: (code) => held.has(code),
    pressed: (code) => fresh.has(code),
    anyPressed: () => fresh.size > 0,
    endFrame: () => fresh.clear(),
    clear: () => { held.clear(); fresh.clear(); },
    // 虚拟按键（手机触屏）
    press: (code) => {
      if (!held.has(code)) fresh.add(code);
      held.add(code);
    },
    release: (code) => held.delete(code),
    releaseAll: () => held.clear()
  };
})();
