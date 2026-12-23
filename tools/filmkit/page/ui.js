// 审片页和听歌确认页共用的小东西：造元素、提示条、闪一下的状态、悬停提示。
export const $ = (id) => document.getElementById(id), MUTE = new URLSearchParams(location.search).has('mute');      // ?mute：自动测试时不出声
export const near = (x, a, b) => Math.min(b, Math.max(a, x));
export const make = (tag, cls, ...kids) => { const x = document.createElement(tag); if (cls) x.className = cls; x.append(...kids); return x; };
export const remember = (k, v) => { try { if (v === undefined) return localStorage.getItem(`film.${k}`); localStorage.setItem(`film.${k}`, v); } catch { /* 浏览器不让存就不记 */ } return null; };

let toastTimer = 0, hudTimer = 0;
export function toast(text, action, run, ms = 5000) {
  const box = $('toast');
  box.replaceChildren(make('span', '', text));
  if (action) { const b = make('button', 'fill', action); b.onclick = () => { box.hidden = true; run(); }; box.append(b); }
  box.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { box.hidden = true; }, ms);
}
/** 画面上闪一下的状态：切了版本、改了倍速。 */
export function hud(text) { const x = $('hud'); x.textContent = text; x.classList.add('show'); clearTimeout(hudTimer); hudTimer = setTimeout(() => x.classList.remove('show'), 700); }

/** 悬停提示：说明，加快捷键。 */
export const hint = (el, text, key = '') => { el.dataset.tip = text; el.dataset.key = key; el.setAttribute('aria-label', text); };
let tipTimer = 0;
addEventListener('pointerover', (e) => {
  const el = e.target.closest?.('[data-tip]'), box = $('tip');
  clearTimeout(tipTimer);
  if (!el || e.pointerType === 'touch') { box.hidden = true; return; }
  const show = () => {
    if (!el.isConnected || el.getAttribute('aria-expanded') === 'true') return;
    box.replaceChildren(make('span', '', el.dataset.tip), ...(el.dataset.key ? [make('kbd', '', el.dataset.key)] : []));
    box.hidden = false;
    const r = el.getBoundingClientRect(), up = r.top > 90;
    box.style.left = `${near(r.x + r.width / 2, box.offsetWidth / 2 + 8, innerWidth - box.offsetWidth / 2 - 8)}px`;
    box.style.top = up ? `${r.top - box.offsetHeight - 9}px` : `${r.bottom + 9}px`;
  };
  if (box.hidden) tipTimer = setTimeout(show, 450); else show();                        // 已经在看提示了，换下一个不用再等
});
addEventListener('pointerdown', () => { clearTimeout(tipTimer); $('tip').hidden = true; }, true);
