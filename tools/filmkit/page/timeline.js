// 时间轴：整支片子一条。从上到下是意见的位置、每段的小图、歌的波形和小节线。按下就跳、按住拖；指着看小图。
const COLS = 15, CELL = 192;                     // 缩略图一行几格、一格多宽（collect.py 的 strip 按这个拼）
const el = (cls, parent, tag = 'div') => { const x = document.createElement(tag); x.className = cls; parent?.append(x); return x; };

export class Timeline {
  model = { r0: 0, r1: 1, segs: [], pins: [], bands: [], bars: [], peaks: [], strip: null };
  #w = 0; #hover = null; #now = null;
  constructor(root, on) {
    this.root = root; this.on = on;
    this.pins = el('pins', root); this.segs = el('segs', root); this.wave = el('wave', root, 'canvas');
    this.head = el('head', root); this.tip = el('tip', root); this.tip.hidden = true;
    this.pic = el('pic', this.tip); this.word = el('word', this.tip);
    new ResizeObserver(() => { this.#w = root.clientWidth; this.draw(); }).observe(root);
    const at = (e) => { const r = root.getBoundingClientRect(), { r0, r1 } = this.model; return r0 + Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * (r1 - r0); };
    root.addEventListener('pointerdown', (e) => {
      if (e.button || e.target.closest('button')) return;
      root.setPointerCapture(e.pointerId); this.drag = true; on.seek(at(e), true);
    });
    root.addEventListener('pointermove', (e) => { if (this.drag) on.seek(at(e), true); this.#point(at(e), e); });
    root.addEventListener('pointerup', () => { if (this.drag) { this.drag = false; on.seek(null, false); } });
    root.addEventListener('pointerleave', () => { this.tip.hidden = true; this.#hover = null; });
  }
  x(t) { const { r0, r1 } = this.model; return ((t - r0) / (r1 - r0)) * this.#w; }
  /** 缩略图里 t 秒那一格，摆进高 h 的格子。 */
  thumb(box, t, h) {
    const s = this.model.strip;
    if (!s?.ready) { box.style.backgroundImage = 'none'; return 0; }
    const k = Math.min(s.count - 1, Math.max(0, Math.floor(t - s.offset))), z = h / s.th;
    box.style.cssText += `;background-image:url("${s.url}");background-size:${COLS * CELL * z}px auto;background-position:${-(k % COLS) * CELL * z}px ${-Math.floor(k / COLS) * s.th * z}px`;
    return CELL * z;
  }
  set(model) { Object.assign(this.model, model); this.draw(); }
  async strip(v) {
    if (!v || this.model.strip?.id === v.id) return;
    const img = new Image(), url = `/strip?v=${encodeURIComponent(v.id)}`, count = Math.max(1, Math.floor(v.t1 - v.t0));
    const s = this.model.strip = { id: v.id, url, count, offset: v.t0, ready: false };
    img.src = url;
    try { await img.decode(); } catch { return; }                             // 没有小图也能用，只是看不到画面
    Object.assign(s, { th: img.naturalHeight / (Math.floor(count / COLS) + 1), ready: true });
    if (this.model.strip === s) { this.draw(); this.on.strip?.(); }
  }

  /** 播到哪一段了。 */
  current(id) { this.#now = id; for (const b of this.segs.children) b.classList.toggle('now', b.dataset.id === id); }

  draw() {
    const { segs, pins } = this.model, w = this.#w;
    if (!w) return;
    this.segs.replaceChildren(...segs.map((s) => {
      const b = el(`seg ${s.state}${s.id === this.#now ? ' now' : ''}`, null), px = this.x(s.t1) - this.x(s.t0), h = 58;
      b.dataset.id = s.id; b.style.left = `${this.x(s.t0)}px`; b.style.width = `${Math.max(2, px - 2)}px`;
      const film = el('film', b);
      if (s.has) for (let x = 0, k = 0; x < px && k < 40; k++) { const c = el('cell', film), cw = this.thumb(c, s.t0 + ((x + 40) / px) * (s.t1 - s.t0), h); if (!cw) { c.remove(); break; } c.style.width = `${cw}px`; x += cw; }
      const name = el('name', b, 'button');
      name.textContent = s.name; name.dataset.tip = s.title; name.dataset.key = ''; name.onclick = () => this.on.jump(s.id);
      if (s.has) { const ok = el('ok', b, 'button'); ok.dataset.tip = s.state === 'good' ? '撤销认可' : '认可本段'; ok.setAttribute('aria-label', ok.dataset.tip); ok.onclick = () => this.on.approve(s.id); }
      return b;
    }));
    let last = -99;
    this.pins.replaceChildren(...pins.map((p) => {
      const b = el(`pin ${p.state}`, null, 'button'), x = this.x(p.t);
      b.style.left = `${x}px`; b.textContent = p.n; b.dataset.tip = p.title; b.dataset.key = ''; b.onclick = () => this.on.pin(p.id);
      b.classList.toggle('over', x - last < 17); last = x;
      return b;
    }));
    this.#paint();
  }
  #paint() {
    const { peaks, bars, bands, r0, r1 } = this.model, c = this.wave, w = this.#w, h = c.clientHeight || 34, k = devicePixelRatio || 1, g = c.getContext('2d');
    c.width = w * k; c.height = h * k; g.scale(k, k);
    g.fillStyle = 'rgba(10,132,255,.34)';
    for (const [a, b] of bands) g.fillRect(this.x(a), 0, Math.max(2, this.x(b) - this.x(a)), h);
    if (bars.length > 1 && w / ((r1 - r0) / (bars[1] - bars[0])) > 5) { g.fillStyle = 'rgba(255,255,255,.10)'; for (const [i, t] of bars.entries()) g.fillRect(Math.round(this.x(t)), i % 4 ? h * 0.72 : 0, 1, h); }
    if (peaks.length) {
      g.fillStyle = 'rgba(255,255,255,.36)';
      for (let x = 0; x < w; x += 3) { const p = peaks[Math.min(peaks.length - 1, Math.floor((x / w) * peaks.length))] / 255, y = Math.max(1, p * p * (h - 4)); g.fillRect(x, (h - y) / 2, 2, y); }
    }
  }
  place(t) { this.head.style.transform = `translateX(${this.x(t).toFixed(1)}px)`; }
  #point(t, e) {
    if (e.target.closest?.('.pins')) { this.tip.hidden = true; return; }
    this.tip.hidden = false;
    const sec = Math.floor(t), s = this.model.segs.find((x) => t >= x.t0 && t < x.t1);
    if (this.#hover !== sec) { this.#hover = sec; this.pic.style.cssText = ''; const w = this.thumb(this.pic, t, 100); this.pic.style.width = `${w || 0}px`; this.pic.hidden = !w; }
    this.word.textContent = `${this.on.clock(t)}  ${s?.name ?? ''}`;
    const w = this.tip.offsetWidth, x = Math.min(this.#w - w / 2, Math.max(w / 2, this.x(t)));
    this.tip.style.left = `${x}px`;
  }
}
