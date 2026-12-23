// 听歌确认的两张图：滚动表（前后几秒，每一类声音一行，和波形、节拍线对着看），全曲总览（波形、各轨在哪里响、小节号）。
import { near } from './ui.js';

/** 每一类声音：名称、颜色。滚动表从上到下就是这个顺序，歌里没有的不占行。 */
export const KINDS = {
  kick: ['底鼓', '#ff5a3c'], snare: ['军鼓', '#ffc23c'], clap: ['拍手', '#ffe07a'], hat: ['踩镲', '#5bd6a0'], perc: ['其他打击', '#3ec1d3'], crash: ['镲片', '#c9a7ff'],
  fx_hit: ['音效', '#ff8ad8'], riser: ['上升音效', '#9b7bea'], stop: ['全曲停顿', '#ffffff'], sub: ['低音', '#5b8cff'], chop: ['人声切片', '#ff9e9e'],
};
/** 各轨：名称、颜色。响度画成起伏，贝斯和人声再叠上起音。 */
export const TRACKS = { rms: ['整体', '#ebebf5'], low: ['低频', '#ff5a3c'], drums: ['鼓', '#ffa24a'], bass: ['贝斯', '#5b8cff'], vocal: ['人声', '#f3e9d2'], other: ['伴奏', '#a59bff'] };
const LABEL = 104, HEAD = 22, NOW = 0.32, STEP = 0.005, FONT = '"Segoe UI Variable Text", "Microsoft YaHei UI", "PingFang SC", system-ui, sans-serif';

/** 歌的细波形：每格 5 毫秒取最响的一下，鼓的起点看得清。 */
export function envelope(b) {
  const x = b.getChannelData(0), k = Math.round(b.sampleRate * STEP), o = new Float32Array(Math.floor(x.length / k));
  let top = 1e-6;
  for (let i = 0; i < o.length; i++) { let m = 0; for (let j = i * k; j < (i + 1) * k; j += 2) m = Math.max(m, Math.abs(x[j])); o[i] = m; top = Math.max(top, m); }
  return o.map((v) => v / top);
}
/** 排好序的一列里，第一个不小于 t 的下标。 */
export function from(list, t, get = (x) => x) { let a = 0, b = list.length; while (a < b) { const m = (a + b) >> 1; if (get(list[m]) < t) a = m + 1; else b = m; } return a; }
function fit(c) {
  const k = devicePixelRatio || 1, w = c.clientWidth, h = c.clientHeight, g = c.getContext('2d');
  if (c.width !== Math.round(w * k) || c.height !== Math.round(h * k)) { c.width = Math.round(w * k); c.height = Math.round(h * k); }
  g.setTransform(k, 0, 0, k, 0, 0); g.clearRect(0, 0, w, h); g.textBaseline = 'middle';
  return [g, w, h];
}

export class Roll {
  constructor(canvas) { this.c = canvas; this.span = 5; this.lanes = []; this.view = { a: 0, pps: 200, x0: LABEL }; }
  /** 有哪几行、各多高：波形最高，起伏的三行次之，高度不够就一起缩。 */
  rows(D) {
    const kinds = Object.keys(KINDS).filter((k) => k !== 'sub' && k !== 'chop' && D.events[k]?.length), tracks = ['bass', 'vocal', 'other'].filter((k) => D.level[k]);
    this.want = [['wave', 3.1], ...kinds.map((k) => [k, 1]), ...tracks.map((k) => [k, 1.55]), ...(D.lines.length ? [['words', 1.4]] : [])];
  }
  #layout(h) {
    const unit = near((h - HEAD - 4) / this.want.reduce((a, [, u]) => a + u, 0), 11, 34);
    let y = HEAD;
    this.lanes = this.want.map(([key, u]) => { const lane = { key, y, h: unit * u - 2 }; y += unit * u; return lane; });
    this.bottom = y - 2;
  }
  time(x) { return this.view.a + (x - LABEL) / this.view.pps; }
  /** 指针底下是第几行歌词，没有是 -1。 */
  line(x, y, D, shift) {
    const l = this.lanes.at(-1);
    if (l?.key !== 'words' || y < l.y || y > l.y + l.h || x < LABEL) return -1;
    const t = this.time(x);
    return D.lines.findIndex((q, i) => t >= q.start + shift(i) && t <= q.end + shift(i));
  }

  draw({ t, playing, D, beats, phase, parts, shift, taps, wave, drum }) {
    const [g, w, h] = fit(this.c), pps = (w - LABEL) / this.span, x0 = LABEL + (w - LABEL) * NOW, a = t - (x0 - LABEL) / pps, b = t + (w - x0) / pps, X = (s) => x0 + (s - t) * pps;
    this.#layout(h); this.view = { a, pps, x0 };
    const flash = (s) => (playing && s <= t && t - s < 0.3 ? Math.exp((s - t) * 13) : 0), glow = {};
    g.save(); g.beginPath(); g.rect(LABEL, 0, w - LABEL, h); g.clip();
    for (const l of this.lanes) { g.fillStyle = 'rgba(255,255,255,.035)'; g.fillRect(LABEL, l.y, w - LABEL, l.h); }
    // 节拍线
    g.textAlign = 'center'; g.font = `600 12px ${FONT}`;
    const sparse = pps * (beats[1] - beats[0]) * 4 < 34 ? 4 : 1;
    for (let i = from(beats, a); i < beats.length && beats[i] < b; i++) {
      const strong = (((i - phase) % 4) + 4) % 4 === 0, x = X(beats[i]), bar = (i - phase) / 4 + 1;
      g.fillStyle = strong ? 'rgba(100,168,255,.62)' : 'rgba(255,255,255,.13)'; g.fillRect(x - (strong ? 0.75 : 0.5), HEAD - (strong ? 5 : 0), strong ? 1.5 : 1, this.bottom - HEAD + (strong ? 5 : 0));
      if (strong && bar >= 1 && (bar - 1) % sparse === 0) { g.fillStyle = 'rgba(235,235,245,.7)'; g.fillText(String(bar), x, 8.5); }
    }
    for (const p of parts) {                                                             // 段落从这里开始：名字挂在小节号旁边
      const x = X(p.start);
      if (x < LABEL - 200 || x > w) continue;
      g.fillStyle = p.color; g.fillRect(x - 1, HEAD - 5, 2, this.bottom - HEAD + 5); g.textAlign = 'left';
      const m = g.measureText(p.label).width; g.beginPath(); g.roundRect(x + 14, 0, m + 14, 17, 5); g.fill(); g.fillStyle = '#fff'; g.fillText(p.label, x + 21, 9); g.textAlign = 'center';
    }
    for (const l of this.lanes) {
      const mid = l.y + l.h / 2, ev = D.events[l.key], [, color] = KINDS[l.key] ?? TRACKS[l.key] ?? [];
      if (l.key === 'wave') {
        const n = Math.max(1, Math.ceil(1.5 / pps / STEP));
        for (const [v, tone] of [[wave, drum.length ? 'rgba(235,235,245,.26)' : 'rgba(235,235,245,.5)'], [drum, TRACKS.drums[1]]]) {          // 整首是底，鼓轨叠在上面：混音压得满的歌也看得清鼓从哪里起
          g.fillStyle = tone;
          for (let x = Math.max(LABEL, X(0)); x < w; x += 1.5) { const i = Math.floor(this.time(x) / STEP); if (i >= v.length) break; let m = 0; for (let j = i; j < i + n; j++) m = Math.max(m, v[j] ?? 0); const y = Math.max(1, m * (l.h - 6)); g.fillRect(x, mid - y / 2, 1, y); }
        }
        if (taps) { g.fillStyle = '#fff'; for (const s of taps) g.fillRect(X(s) - 1, l.y + l.h - 9, 2, 9); }
      } else if (l.key === 'words') this.#words(g, l, D, shift, t, a, b, X);
      else if (TRACKS[l.key]) {
        const v = D.level[l.key], k = Math.max(1, Math.floor(1.5 / (pps / D.fps))), y = (i) => l.y + l.h - 2 - ((v[i] ?? 0) / 255) * (l.h - 5);
        const i0 = Math.max(0, Math.floor((a * D.fps) / k) * k), i1 = Math.min(v.length - 1, Math.ceil(b * D.fps) + k);
        g.beginPath(); g.moveTo(X(i0 / D.fps), l.y + l.h); for (let i = i0; i <= i1; i += k) g.lineTo(X(i / D.fps), y(i)); g.lineTo(X(i1 / D.fps), l.y + l.h); g.closePath();
        g.fillStyle = color; g.globalAlpha = 0.34; g.fill(); g.globalAlpha = 1;
        g.beginPath(); for (let i = i0; i <= i1; i += k) g.lineTo(X(i / D.fps), y(i)); g.strokeStyle = color; g.lineWidth = 1.4; g.stroke();
        glow[l.key] = (v[Math.floor(t * D.fps)] ?? 0) / 255;
        for (const [k2, c2] of l.key === 'bass' ? [['sub', '#c3d4ff']] : l.key === 'vocal' ? [['vocal', '#fff'], ['chop', KINDS.chop[1]]] : []) {   // 起音：上沿的小点
          const q = D.events[k2] ?? [];
          g.fillStyle = c2; for (let i = from(q, a, (e) => e[0]); i < q.length && q[i][0] < b; i++) { g.beginPath(); g.arc(X(q[i][0]), l.y + 5, 2 + 2 * flash(q[i][0]), 0, 7); g.fill(); }
        }
      } else if (ev) {
        g.fillStyle = color; g.strokeStyle = color;
        for (let i = from(ev, a - 12, (e) => e[0]); i < ev.length && ev[i][0] < b; i++) {
          const [s, force, end] = ev[i], x = X(s), f = flash(s), tall = l.h * (0.55 + 0.35 * force), y = tall + (l.h - tall) * f;
          glow[l.key] = Math.max(glow[l.key] ?? 0, f);
          if (end) { g.globalAlpha = 0.5; g.beginPath(); g.moveTo(x, l.y + l.h - 2); g.lineTo(X(end), l.y + 2); g.lineTo(X(end), l.y + l.h - 2); g.fill(); }        // 越来越强，到哪一刻为止
          g.globalAlpha = Math.min(1, 0.62 + 0.38 * force + f); const wide = 4 + 5 * f; g.beginPath(); g.roundRect(x - wide / 2, mid - y / 2, wide, y, 1.5); g.fill();
        }
        g.globalAlpha = 1;
      }
    }
    g.fillStyle = '#fff'; g.fillRect(x0 - 1, HEAD - 5, 2, this.bottom - HEAD + 5); g.beginPath(); g.moveTo(x0 - 6, HEAD - 11); g.lineTo(x0 + 6, HEAD - 11); g.lineTo(x0, HEAD - 3); g.fill();
    g.restore();
    // 左边一列：名称，识别到多少个；正响的那一行亮起来
    for (const l of this.lanes) {
      const y = l.y + l.h / 2 + 0.5, [name, color] = l.key === 'wave' ? [drum.length ? '整体与鼓' : '波形', '#ebebf5'] : l.key === 'words' ? ['歌词', '#f3e9d2'] : KINDS[l.key] ?? TRACKS[l.key], n = l.key === 'words' ? D.lines.length : D.events[l.key === 'bass' ? 'sub' : l.key]?.length;
      g.globalAlpha = 0.72 + 0.28 * (glow[l.key] ?? 0); g.fillStyle = color; g.textAlign = 'left'; g.font = `600 12.5px ${FONT}`; g.fillText(name, 6, y); g.globalAlpha = 1;
      if (n) { g.textAlign = 'right'; g.font = `500 11.5px ${FONT}`; g.fillStyle = 'rgba(235,235,245,.45)'; g.fillText(String(n), LABEL - 12, y); }
    }
  }
  #words(g, l, D, shift, t, a, b, X) {
    g.textAlign = 'left'; g.font = `500 13px ${FONT}`;
    for (let i = from(D.lines, a - 30, (q) => q.start); i < D.lines.length && D.lines[i].start + shift(i) < b; i++) {
      const q = D.lines[i], d = shift(i), x = X(q.start + d), x1 = X(q.end + d), on = t >= q.start + d && t < q.end + d;
      if (x1 < LABEL) continue;
      g.save(); g.beginPath(); g.roundRect(x, l.y + 2, Math.max(4, x1 - x), l.h - 4, 6); g.fillStyle = d ? 'rgba(10,132,255,.4)' : on ? 'rgba(243,233,210,.3)' : 'rgba(243,233,210,.14)'; g.fill(); g.clip();
      let free = -1e9;
      for (const [word, s] of q.words) {
        const at = X(s + d); g.fillStyle = s + d <= t ? '#fff' : 'rgba(243,233,210,.62)'; g.fillRect(at, l.y + l.h - 6, 1.5, 4);
        if (at >= free) { g.fillText(word, at + 4, l.y + l.h / 2 - 0.5); free = at + 6 + g.measureText(word).width; }                                             // 挤不下的只留刻度
      }
      g.restore();
    }
  }
}

/** 全曲总览：波形，四轨各一条（越亮越响），小节号。左边留出 gutter 写轨名。 */
export function overview(c, { D, beats, phase, parts, peaks }, gutter) {
  const [g, W, h] = fit(c), w = W - gutter, X = (t) => gutter + (t / D.duration) * w, tracks = ['drums', 'bass', 'vocal', 'other'].filter((k) => D.level[k]), foot = 15, row = near((h - foot) * 0.115, 9, 14), tall = h - foot - tracks.length * (row + 2) - 4;
  for (let x = 0; x < w && peaks.length; x += 3) { const t = (x / w) * D.duration, p = peaks[Math.floor((x / w) * peaks.length)] / 255, y = Math.max(1, p * p * tall); g.fillStyle = parts.findLast((q) => q.start <= t + 1e-3)?.color ?? '#888'; g.globalAlpha = 0.95; g.fillRect(gutter + x, tall / 2 - y / 2, 2, y); }
  g.globalAlpha = 1; g.font = `500 11px ${FONT}`;
  tracks.forEach((k, i) => {
    const y = tall + 4 + i * (row + 2), v = D.level[k], [name, color] = TRACKS[k];
    g.fillStyle = 'rgba(255,255,255,.05)'; g.fillRect(gutter, y, w, row); g.fillStyle = color;
    for (let x = 0; x < w; x += 2) { const i0 = Math.floor((x / w) * v.length), i1 = Math.max(i0 + 1, Math.floor(((x + 2) / w) * v.length)); let s = 0; for (let j = i0; j < i1; j++) s += v[j]; g.globalAlpha = Math.min(1, (s / (i1 - i0) / 255) * 1.25); g.fillRect(gutter + x, y, 2, row); }
    g.globalAlpha = 0.8; g.textAlign = 'left'; g.fillText(name, 2, y + row / 2 + 0.5); g.globalAlpha = 1;
  });
  const bars = Math.ceil((beats.length - phase) / 4), each = [4, 8, 16, 32].find((n) => (w / bars) * n > 34) ?? 64;
  g.textAlign = 'center'; g.fillStyle = 'rgba(235,235,245,.5)';
  for (let k = 0; k < bars; k += each) { const x = X(beats[phase + k * 4]); g.fillRect(x, h - foot, 1, 3); g.fillText(String(k + 1), Math.max(gutter + 4, x), h - 5); }
}
