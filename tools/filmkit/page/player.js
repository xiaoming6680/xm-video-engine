// 播放器：两版画面同步走同一个歌曲时刻。main 是正在看的，other 是拿来对比的（按住 B 看它，或者并排），藏着的也跟着走，切过去不用等。
// 时刻都是歌曲秒；每一版的第 0 秒对应歌的 offset 秒。
const near = (x, a, b) => Math.min(b, Math.max(a, x));

export class Player {
  main = null; other = null; playing = false; rate = 1; volume = 0.3; mute = false; hq = false; duo = false; peek = false;
  loop = null;      // [起, 止]：在这一小段里来回放
  only = null;      // [[起, 止], …]：只放这几处
  #turn = 0; #want = null; #at = 0;
  constructor(box, { tick, end, fail, dress }) {
    Object.assign(this, { box, end, fail, dressed: dress });
    const step = () => { this.#sync(); tick(this.now()); requestAnimationFrame(step); };
    requestAnimationFrame(step);
  }
  now() { return this.#want ?? (this.main ? this.main.currentTime + this.main.v.offset : this.#at); }

  #make(v) {
    const el = document.createElement('video');
    Object.assign(el, { v, src: `${this.hq ? '/src' : '/m'}?v=${encodeURIComponent(v.id)}`, preload: 'auto', playsInline: true, muted: true, disablePictureInPicture: true });
    el.addEventListener('ended', () => { if (el === this.main) this.pause(); });
    el.addEventListener('loadedmetadata', () => { if (el === this.main) this.dressed(); });
    this.box.prepend(el);
    return el;
  }
  #drop(el) { if (!el) return; el.pause(); el.removeAttribute('src'); el.load(); el.remove(); }
  /** 停到 t 秒，画面出来了才算好。 */
  #cue(el, t) {
    return new Promise((ok, no) => {
      const late = setTimeout(() => done(no, new Error('载入超时')), 15000);
      const done = (f, x) => { clearTimeout(late); for (const e of ['seeked', 'loadeddata', 'error']) el.removeEventListener(e, look); f(x); };
      const look = () => { if (el.error) done(no, new Error('无法播放')); else if (el.readyState >= 2 && !el.seeking) done(ok); };
      for (const e of ['seeked', 'loadeddata', 'error']) el.addEventListener(e, look);
      el.currentTime = near(t - el.v.offset, 0, Math.max(0, el.v.t1 - el.v.t0 - 0.02));
      look();
    });
  }
  #dress() {
    for (const el of this.box.querySelectorAll('video')) {
      const m = el === this.main, o = el === this.other;
      el.className = m ? 'main' : o ? 'other' : 'wait';
      el.muted = this.mute || !m; el.volume = this.volume;
    }
    this.box.classList.toggle('duo', this.duo && !!this.other);
    this.box.classList.toggle('peek', this.peek && !!this.other);
    this.dressed();
  }

  /** 换成看这一版。新的那版就位了才换上，中间不黑屏；换下来的留作对比。 */
  async use(v) {
    if (!v || this.main?.v.id === v.id) return;
    const turn = ++this.#turn, ready = this.other?.v.id === v.id;
    const el = ready ? this.other : this.#make(v);
    this.#dress();
    if (!ready) try { await this.#cue(el, this.now() + (this.playing ? 0.1 : 0)); } catch (e) { this.#drop(el); if (turn === this.#turn) this.fail(v, e); return; }
    if (turn !== this.#turn) { this.#drop(el); return; }
    const old = this.main;
    if (this.other !== el) this.#drop(this.other);
    this.main = el; this.other = old;
    this.#want = null;
    el.playbackRate = this.rate;
    if (this.playing) el.play().catch(() => this.pause());
    this.#dress();
  }
  /** 拿哪一版来对比（先在后面备着）。 */
  async against(v) {
    if (!v || !this.main || v.id === this.main.v.id || this.other?.v.id === v.id) return;
    const turn = this.#turn, el = this.#make(v);
    this.#dress();
    try { await this.#cue(el, this.now()); } catch { this.#drop(el); return; }
    if (turn !== this.#turn || this.main?.v.id === v.id) { this.#drop(el); return; }
    this.#drop(this.other); this.other = el; this.#dress();
  }
  /** 看原片还是代理。 */
  async quality(hq) {
    if (!this.main || hq === this.hq) return true;
    const was = this.hq, v = this.main.v, turn = ++this.#turn;
    this.hq = hq;
    const el = this.#make(v);
    this.#dress();
    try { await this.#cue(el, this.now()); } catch { this.#drop(el); this.hq = was; return false; }
    if (turn !== this.#turn) { this.#drop(el); return true; }
    const back = this.other?.v;
    this.#drop(this.main); this.#drop(this.other); this.main = el; this.other = null;
    el.playbackRate = this.rate;
    if (this.playing) el.play().catch(() => this.pause());
    this.#dress();
    if (back) this.against(back);
    return true;
  }
  /** 有的版本收错了被拿掉、偏移改了：换上新的说明。 */
  refresh(versions) {
    for (const k of ['main', 'other']) {
      const v = this[k] && versions.find((x) => x.id === this[k].v.id);
      if (v) this[k].v = v; else if (this[k]) { this.#drop(this[k]); this[k] = null; }
    }
    this.#dress();
  }
  look() { this.#dress(); }

  play() { if (!this.main) return; this.playing = true; this.main.playbackRate = this.rate; this.main.play().catch(() => this.pause()); }
  pause() { this.playing = false; for (const el of [this.main, this.other]) el?.pause(); }
  toggle() { if (this.playing) this.pause(); else this.play(); }
  setRate(r) { this.rate = r; if (this.main) this.main.playbackRate = r; }
  /** 跳到 t 秒。连着拖的时候只追最后一个位置。 */
  seek(t) {
    this.#at = t;
    if (!this.main) return;
    this.#want = near(t, this.main.v.t0, this.main.v.t1 - 0.02);
    if (!this.main.seeking) this.#go();
  }
  #go() {
    const el = this.main, t = this.#want;
    el.currentTime = near(t - el.v.offset, 0, el.duration || 1e9);
    el.addEventListener('seeked', () => { if (el !== this.main) return; if (this.#want === t) this.#want = null; else if (this.#want !== null) this.#go(); }, { once: true });
  }
  /** 前后走 n 帧。 */
  step(n) {
    if (!this.main) return;
    this.pause();
    const f = this.main.v.fps || 60, k = Math.floor((this.now() - this.main.v.offset) * f + 1e-3) + n;
    this.seek((k + 0.5) / f + this.main.v.offset);                            // 停在这一帧的正中间，取整不会落到隔壁
  }

  #sync() {
    const m = this.main, o = this.other;
    if (!m) return;
    const t = this.now();
    if (o && !o.seeking && !m.seeking && this.#want === null) {
      const goal = near(t - o.v.offset, 0, o.duration || 1e9), d = o.currentTime - goal;
      if (Math.abs(d) > (this.playing ? 0.25 : 0.004) && o.aim !== goal) { o.aim = goal; o.currentTime = goal; }     // 差得多就直接对齐
      if (this.playing) {
        o.playbackRate = this.rate * (Math.abs(d) > 0.02 ? (d > 0 ? 0.95 : 1.05) : 1);                              // 差得少用快慢追，不跳帧
        if (o.paused) o.play().catch(() => { /* 刚换下去：下一轮再试 */ });
      } else if (!o.paused) o.pause();
    }
    if (!this.playing || this.#want !== null || m.seeking) return;
    if (this.loop) { if (t >= this.loop[1] || t < this.loop[0] - 0.3) this.seek(this.loop[0]); return; }
    if (this.only) {
      if (this.only.some(([a, b]) => t >= a - 0.05 && t < b)) return;
      const next = this.only.find(([a]) => a > t);
      if (next) this.seek(next[0]); else { this.pause(); this.end(); }
    } else if (t >= this.until) { this.pause(); this.end(); }
  }
  until = Infinity;
}
