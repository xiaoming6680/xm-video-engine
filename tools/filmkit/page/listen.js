// 听歌确认的操作。歌、单独一轨和节拍声由同一个音频时钟放，对不对一听就知道；画面在 roll.js，识别到的每一类声音都摆在同一条时间轴上，对不对也看得见。
// 不对就减半、加倍、挪强拍，或者跟着敲几下校准；段落边界拖动、名字直接改；歌词按住一行左右拖。每一步都能撤销。
// 点确认时把改过的送回去，服务端写进 data/song_config.json，动了节拍才重跑分析（song.py）。
import { icon } from './icons.js';
import { envelope, from, overview, Roll, TRACKS } from './roll.js';
import { $, hint, hud, make, MUTE, near, remember, toast } from './ui.js';

const COLORS = ['#3b82c4', '#8b5fd0', '#d0653a', '#3c9a5b', '#bf4a78', '#2c97a8', '#b9851f', '#6a66cc'], SOURCES = { '': '全部', drums: '鼓', bass: '贝斯', vocal: '人声', other: '伴奏' };
const clock = (t, d = 1) => { const x = Math.max(0, t) + 1e-6, m = Math.floor(x / 60); return `${m}:${(Math.floor((x - m * 60) * 10 ** d) / 10 ** d).toFixed(d).padStart(d ? 3 + d : 2, '0')}`; };
let D, beats = [], phase = 0, parts = [], moves = new Map(), changed = {}, past = [], taps = null, ticks = true, busy = false, peaks = [], wave = new Float32Array(), drum = new Float32Array();

// ---------------------------------------------------------------- 声音
const ear = new AudioContext(), out = ear.createGain(), tickGain = ear.createGain(), live = new Set(), bufs = new Map();
out.connect(ear.destination); tickGain.connect(out);
let src = '', asked = '', node = null, began = 0, start = 0, playing = false, booked = new Set(), vol = near(+(remember('volume') ?? 0.5), 0, 1);
const now = () => (playing ? near(start + ear.currentTime - began, 0, D.duration) : start);
/** 耳朵此刻听到哪儿：扣掉音箱、耳机的延迟，画面和敲拍子都照这个算。 */
function seen() {
  if (!playing) return start;
  const s = ear.getOutputTimestamp?.(), t = s?.performanceTime ? s.contextTime + (performance.now() - s.performanceTime) / 1000 : ear.currentTime - (ear.outputLatency || 0);
  return near(start + t - began, start, D.duration);
}
function play() {
  const b = bufs.get(src);
  if (playing || !b) return;
  ear.resume(); node = ear.createBufferSource(); node.buffer = b; node.connect(out);
  began = ear.currentTime + 0.04; node.start(began, start); playing = true; booked.clear();
  node.onended = () => { if (playing && now() >= D.duration - 0.1) { pause(); start = 0; } };
  $('play').innerHTML = icon('pause');
}
function quiet() { for (const o of live) { try { o.stop(); } catch { /* 已经响完了 */ } } live.clear(); booked.clear(); }
function pause() { if (!playing) return; start = now(); playing = false; node.onended = null; node.stop(); quiet(); $('play').innerHTML = icon('play'); }
function seek(t) { const was = playing; if (was) pause(); start = near(t, 0, D.duration - 0.05); if (was) play(); }
/** 把接下来四分之一秒的节拍声排好，强拍高一点。 */
function book() {
  if (!playing || !ticks) return;
  const t = now();
  for (let i = from(beats, t - 0.01); i < beats.length && beats[i] < t + 0.25; i++) {
    if (booked.has(i)) continue;
    booked.add(i);
    const o = ear.createOscillator(), g = ear.createGain(), at = Math.max(ear.currentTime, began + beats[i] - start), strong = (i - phase) % 4 === 0;
    o.frequency.value = strong ? 1760 : 1100; g.gain.setValueAtTime(strong ? 0.9 : 0.5, at); g.gain.exponentialRampToValueAtTime(0.001, at + 0.045);
    o.connect(g).connect(tickGain); o.start(at); o.stop(at + 0.05); live.add(o); o.onended = () => live.delete(o);
  }
}
const fetchSound = async (url) => { const r = await fetch(url); if (!r.ok) throw new Error('找不到这一轨的声音文件'); return ear.decodeAudioData(await r.arrayBuffer()); };
/** 换成单独听某一轨，从同一刻接着放。解开的声音很占内存，只留整首和正在听的一轨。 */
async function listenTo(k) {
  asked = k;
  if (k !== src && !bufs.has(k)) { hud(`正在载入：${SOURCES[k]}`); try { bufs.set(k, await fetchSound(`/stem?k=${k}`)); } catch (e) { toast(e.message); return; } }
  if (asked !== k) return;
  const was = playing; if (was) pause(); src = k; if (was) play();
  for (const x of bufs.keys()) if (x && x !== k) bufs.delete(x);
  render();
}
function setVol(v) { vol = near(Math.round(v * 10) / 10, 0, 1); out.gain.value = MUTE ? 0 : vol; tickGain.gain.value = 0.85; $('vol').innerHTML = icon(vol ? 'volume' : 'mute'); remember('volume', String(vol)); }

// ---------------------------------------------------------------- 节拍
const bpm = () => (beats.length > 1 ? (60 * (beats.length - 1)) / (beats.at(-1) - beats[0]) : D.bpm), bars = () => Math.max(1, Math.ceil((beats.length - phase) / 4)), barTime = (k) => beats[phase + k * 4] ?? D.duration;
const nearest = (t) => { let best = 0; for (let k = 0; k < bars(); k++) if (Math.abs(barTime(k) - t) < Math.abs(barTime(best) - t)) best = k; return best; };
const startOf = (i) => (i ? barTime(parts[i].bar) : 0), named = (i) => parts[i].name || `第 ${i + 1} 段`;
/** 改动之前记一笔，撤销时整个换回去。 */
function step() { past.push({ beats, phase, parts: parts.map((x) => ({ ...x })), moves: new Map(moves), changed: { ...changed } }); if (past.length > 60) past.shift(); }
function undo() { const p = past.pop(); if (!p) return; ({ beats, phase, parts, moves, changed } = p); lineNow = -2; quiet(); render(); }
/** 换一套节拍：段落留在原来的时刻上，挪到最近的小节。 */
function retime(next, p, first) {
  const at = parts.map((_, i) => startOf(i));
  beats = next; phase = ((p % 4) + 4) % 4; changed.beat ||= next !== past.at(-1)?.beats; changed.first ||= first;
  parts.forEach((x, i) => { x.bar = i ? nearest(at[i]) : 0; }); parts = parts.filter((x, i) => !i || x.bar > parts[i - 1].bar);
  quiet(); render();
}
const half = () => { step(); retime(beats.filter((_, i) => (((i - phase) % 2) + 2) % 2 === 0), Math.floor(phase / 2), true); }, twice = () => { step(); retime(beats.flatMap((b, i) => (i + 1 < beats.length ? [b, (b + beats[i + 1]) / 2] : [b])), phase * 2, true); };
const move = (d) => { step(); const was = changed.beat; retime(beats, phase + d, true); changed.beat = was; foot(); };
/** 敲一下。八下以后算出速度和强拍：间隔用最小二乘，再往附近的底鼓上靠，抵掉手的误差。 */
function hit() {
  const t = seen();
  if (taps.length && t - taps.at(-1) > 3) taps = [];
  taps.push(t); $('tap').animate([{ scale: 0.95 }, { scale: 1 }], 120);
  if (taps.length < 8) { render(); return; }
  if (taps.length === 8) step();
  const n = taps.length, mx = (n - 1) / 2, my = taps.reduce((a, b) => a + b, 0) / n;
  let p = taps.reduce((a, y, i) => a + (i - mx) * (y - my), 0) / taps.reduce((a, _, i) => a + (i - mx) ** 2, 0), a = my - p * mx;
  for (const k of [0.25, 1 / 3, 0.5, 2 / 3, 1, 1.5, 2, 3, 4]) if (Math.abs(p / ((60 / D.bpm) * k) - 1) < 0.04) p = (60 / D.bpm) * k;       // 和量出来的成整数比：用量的，准得多
  const kicks = (D.events.kick ?? D.events.snare ?? []).map((e) => e[0]), miss = (s) => kicks.reduce((sum, k) => { const x = (((k - a - s) / p) % 1 + 1.5) % 1 - 0.5; return sum + Math.min(0.02, (x * p) ** 2 * 40); }, 0);
  let best = 0;
  for (let s = -0.09; s <= 0.09; s += 0.002) if (kicks.length && miss(s) < miss(best)) best = s;
  a += best;
  const first = a - Math.floor(a / p) * p, next = [];
  for (let x = first; x < D.duration; x += p) next.push(x);
  retime(next, Math.round((a - first) / p), true); hud(`${bpm().toFixed(1)} 拍/分`);
}
function tapping() { taps = taps ? null : []; if (taps && !playing) play(); render(); }
/** 这套节拍有多可信：鼓点离最近的十六分格多远（中位数），有底鼓的小节里强拍上真有底鼓的有几个。 */
function trust() {
  const E = D.events, hits = [...(E.kick ?? []), ...(E.snare ?? []), ...(E.clap ?? [])].map((e) => e[0]), off = [];
  for (const t of hits) { const i = from(beats, t + 1e-6) - 1; if (i < 0 || i + 1 >= beats.length) continue; const q = (beats[i + 1] - beats[i]) / 4, x = (t - beats[i]) / q; off.push(Math.abs(x - Math.round(x)) * q * 1000); }
  off.sort((a, b) => a - b);
  let has = 0, on = 0;
  const kick = (E.kick ?? []).map((e) => e[0]);
  for (let k = 0; k < bars(); k++) { const a = barTime(k) - 0.05, i = from(kick, a); if (kick[i] < barTime(k + 1) - 0.05) { has++; if (kick[i] < a + 0.1) on++; } }
  return { off: off.length ? off[off.length >> 1] : null, on, has };
}

// ---------------------------------------------------------------- 段落、歌词
const shifted = (i) => moves.get(i) ?? 0;
function split() {
  const k = nearest(seen());
  if (k <= 0 || parts.some((x) => x.bar === k)) { hud('此处已是段落的起点'); return; }
  step(); parts.push({ name: '', bar: k }); parts.sort((a, b) => a.bar - b.bar); changed.parts = true; render();
  $('rows').children[parts.findIndex((x) => x.bar === k)]?.querySelector('input').focus();
}
function put(i, d) { moves.set(i, Math.round(d * 100) / 100); lineNow = -2; foot(); hud(`第 ${i + 1} 行${d < 0 ? '提前' : '推后'} ${Math.round(Math.abs(d) * 1000)} 毫秒`); }
function nudge(d) { if (lineNow < 0) return; const i = lineNow; step(); put(i, shifted(i) + d); seek(D.lines[i].start + shifted(i) - 1); }

// ---------------------------------------------------------------- 画
const roll = new Roll($('roll')), view = () => parts.map((x, i) => ({ start: startOf(i), color: x.color, label: named(i) }));
let shown = [], lineNow = -2, last = {};
const fresh = (k, v) => last[k] !== v && ((last[k] = v), true);
function render() {
  const kinds = [...new Set(parts.map((x, i) => named(i).replace(/\s*\d+$/, '')))], q = trust();
  parts.forEach((x, i) => { x.color = COLORS[kinds.indexOf(named(i).replace(/\s*\d+$/, '')) % COLORS.length]; });                                     // 同一类段落同一个颜色
  shown = view(); last = {};
  $('bpm').textContent = bpm().toFixed(1);
  const fact = (name, value, cls = '') => [make('dt', '', name), make('dd', cls, value)];
  $('facts').replaceChildren(
    ...(q.off === null ? [] : fact('鼓点与节拍的偏差', `${q.off.toFixed(0)} 毫秒`, q.off < 14 ? 'good' : q.off < 24 ? 'mid' : 'bad')),
    ...(q.has ? fact('强拍上有底鼓的小节', `${q.on} / ${q.has}`, q.on > q.has * 0.75 ? 'good' : q.on > q.has * 0.45 ? 'mid' : 'bad') : []),
    ...fact('首个强拍', clock(beats[phase] ?? 0, 2)), ...fact('全曲', `${bars()} 小节，每小节 4 拍`));
  $('tap').textContent = taps ? (taps.length < 8 ? `已敲 ${taps.length} 次` : '完成校准') : '敲击校准'; $('tap').classList.toggle('on', !!taps); $('taptip').hidden = !taps;
  $('click').textContent = ticks ? '节拍声：开' : '节拍声：关'; $('click').classList.toggle('on', ticks);
  $('from').hidden = !D.stems.length; $('from').replaceChildren(...Object.entries(SOURCES).filter(([k]) => !k || D.stems.includes(k)).map(([k, name], i) => { const b = make('button', k === src ? 'on' : '', name); b.setAttribute('aria-pressed', k === src); hint(b, k ? `仅播放${name}` : '播放完整歌曲', String(i + 1)); b.onclick = () => listenTo(k); return b; }));
  $('auto').hidden = !D.auto || !!changed.parts; $('barall').textContent = `/ ${bars()} 小节`;
  rows(); blocks(); chart(); foot();
}
function rows() {
  $('rows').replaceChildren(...parts.map((x, i) => {
    const name = Object.assign(make('input'), { value: x.name, placeholder: `第 ${i + 1} 段`, maxLength: 40 }), dot = make('i'), t = make('time', '', clock(startOf(i), 0)), end = make('span', 'end'), len = (parts[i + 1]?.bar ?? bars()) - x.bar;
    dot.style.setProperty('--c', x.color); name.setAttribute('aria-label', `第 ${i + 1} 段的名称`);
    name.onfocus = () => { name.was = x.name; };
    name.onchange = () => { if (name.value === name.was) return; const v = name.value; x.name = name.was; step(); x.name = v; changed.parts = true; render(); };
    name.onkeydown = (e) => { if (e.key === 'Enter' || e.key === 'Escape') name.blur(); e.stopPropagation(); };
    t.onclick = dot.onclick = () => seek(startOf(i));
    if (i) { const del = make('button', 'ico small'); del.innerHTML = icon('close'); hint(del, '并入上一段'); del.onclick = () => { step(); parts.splice(i, 1); changed.parts = true; render(); }; end.append(del); }
    end.append(make('span', 'len', `${len} 小节`));
    return make('div', 'part', dot, t, name, end);
  }));
}
const X = (t) => (t / D.duration) * $('track').clientWidth;
function blocks() {
  $('secs').replaceChildren(...parts.flatMap((x, i) => {
    const a = startOf(i), b = parts[i + 1] ? startOf(i + 1) : D.duration, box = make('div', 'sec', named(i)), all = [box];
    box.style.cssText = `left:${X(a)}px;width:${Math.max(2, X(b) - X(a) - 2)}px;--c:${x.color}`; box.title = '';
    if (i) {
      const g = make('div', 'grip'); g.style.left = `${X(a)}px`;
      g.onpointerdown = (e) => {
        e.stopPropagation(); g.setPointerCapture(e.pointerId); g.classList.add('on');
        const bar0 = x.bar;
        g.onpointermove = (m) => { const r = $('track').getBoundingClientRect(), k = near(nearest(((m.clientX - r.left) / r.width) * D.duration), parts[i - 1].bar + 1, (parts[i + 1]?.bar ?? bars()) - 1); if (k !== x.bar) { x.bar = k; const l = X(barTime(k)), box0 = $('secs').querySelectorAll('.sec')[i - 1]; g.style.left = box.style.left = `${l}px`; box.style.width = `${X(b) - l - 2}px`; box0.style.width = `${l - box0.offsetLeft - 2}px`; shown = view(); last = {}; chart(); hud(`第 ${k + 1} 小节，${clock(barTime(k))}`); } };
        g.onpointerup = () => { const k = x.bar; if (k !== bar0) { x.bar = bar0; step(); x.bar = k; changed.parts = true; } render(); };
      };
      all.push(g);
    }
    return all;
  }));
}
const chart = () => overview($('map'), { D, beats, phase, parts: shown, peaks }, 46);
const dirty = () => changed.beat || changed.first || changed.parts || moves.size > 0;
function foot() {
  const b = $('ok');
  b.textContent = busy ? '正在重新分析，完成后自动更新…' : !bufs.has('') ? '正在载入歌曲…' : dirty() ? '应用更正并确认' : D.heard ? '已确认' : '确认无误';
  b.disabled = busy || !bufs.has('') || (D.heard && !dirty()); $('undo')?.remove();
  if (past.length && !busy) { const u = make('button', 'plain', '撤销上一步'); u.id = 'undo'; u.style.cssText = 'display:block;margin:10px auto 0'; hint(u, '撤销上一步更正', 'Ctrl+Z'); u.onclick = undo; b.after(u); }
}
function frame() {
  const t = seen(), i = from(beats, t + 1e-4) - 1, glow = playing && i >= 0 ? Math.exp((beats[i] - t) * 7) : 0, q = i < 0 ? -1 : (((i - phase) % 4) + 4) % 4, n = i < phase ? 0 : Math.floor((i - phase) / 4) + 1, at = Math.max(0, shown.findLastIndex((p) => p.start <= t + 1e-3));
  book();
  if (fresh('bar', n)) $('barno').textContent = n ? String(n).padStart(2, '0') : '–';
  $('barno').style.setProperty('--hit', q === 0 ? glow : 0); [...$('dots').children].forEach((d, k) => d.style.setProperty('--on', k === q ? 0.3 + 0.7 * glow : 0));
  if (fresh('part', at)) { $('partname').textContent = named(at); [...$('rows').children].forEach((r, k) => r.classList.toggle('now', k === at)); [...$('secs').querySelectorAll('.sec')].forEach((r, k) => r.classList.toggle('now', k === at)); }
  const a = parts[at].bar, b = parts[at + 1]?.bar ?? bars(), k = Math.max(0, n - 1);
  if (fresh('at', `${at} ${n}`)) { $('partat').textContent = n ? `本段第 ${near(k - a + 1, 1, b - a)} / ${b - a} 小节` : '尚未到首个强拍'; $('partnext').textContent = parts[at + 1] ? `${Math.max(1, b - k)} 小节后进入：${named(at + 1)}` : `${Math.max(1, b - k)} 小节后全曲结束`; }
  for (const x of $('levels').children) x.style.setProperty('--v', ((D.level[x.dataset.k]?.[Math.floor(t * D.fps)] ?? 0) / 255).toFixed(3));
  $('clock').textContent = `${clock(t, 2)} / ${clock(D.duration, 0)}`; $('line').style.transform = `translateX(${X(t)}px)`;
  if (D.lines.length) sing(t);
  roll.draw({ t, playing, D, beats, phase, parts: shown, shift: shifted, taps, wave, drum });
  requestAnimationFrame(frame);
}
const cjk = (s) => /[\u2E80-\u9FFF\uAC00-\uD7A3\uFF00-\uFFEF]$/.test(s), join = (l) => l?.words.map((w) => (cjk(w[0]) ? w[0] : `${w[0]} `)).join('') ?? '';
function sing(t) {
  const i = D.lines.findLastIndex((l, k) => l.start + shifted(k) <= t + 0.15), l = D.lines[i];
  if (i !== lineNow) {
    lineNow = i;
    $('now').replaceChildren(...(l ? l.words.map((w) => make('span', '', cjk(w[0]) ? w[0] : `${w[0]} `)) : [])); $('after').textContent = join(D.lines[i + 1]);
    $('lineno').textContent = l ? `第 ${i + 1} / ${D.lines.length} 行${shifted(i) ? `，已${shifted(i) > 0 ? '推后' : '提前'} ${Math.round(Math.abs(shifted(i)) * 1000)} 毫秒` : ''}` : `共 ${D.lines.length} 行`;
  }
  if (l) [...$('now').children].forEach((s, k) => s.classList.toggle('sung', l.words[k][1] + shifted(i) <= t));
}

// ---------------------------------------------------------------- 送回去
async function confirm() {
  if (busy || $('ok').disabled) return;
  const beat = changed.beat || changed.first, was = dirty();
  busy = true; foot(); if (!beat) $('ok').textContent = '正在保存…';
  const body = { done: true, sections: parts.map((x, i) => [named(i), x.bar]), ...(changed.beat ? { bpm: +bpm().toFixed(2) } : {}), ...(beat ? { first: +(beats[phase] ?? 0).toFixed(3) } : {}), ...(moves.size ? { lyrics: [...moves] } : {}) };
  try {
    const r = await fetch('/api/song', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Film': '1' }, body: JSON.stringify(body) }), j = await r.json();
    if (!r.ok) throw new Error(j.error);
    busy = false; take(j); toast(was ? '更正已应用并确认，Agent 将自动继续。本页可以关闭。' : '已确认，Agent 将自动继续。本页可以关闭。', null, null, 9000);
  } catch (e) { busy = false; foot(); toast(`未能完成：${e.message}`, null, null, 12000); }
}
function take(j) {
  D = j; D.level = Object.fromEntries(Object.entries(j.level).map(([k, s]) => [k, Uint8Array.from(atob(s), (c) => c.charCodeAt(0))]));
  beats = [...j.beats]; phase = near(beats.findIndex((b) => Math.abs(b - j.first) < 0.02), 0, 3); moves = new Map(); changed = {}; past = []; taps = null; lineNow = -2;
  parts = j.sections.map((s, i) => ({ name: s.name, bar: i ? nearest(s.start) : 0 })); if (!parts.length) parts = [{ name: '', bar: 0 }];
  $('name').textContent = document.title = j.name; document.title = `${j.name}，听歌确认`; $('words').hidden = $('lyric').hidden = !j.lines.length;
  $('levels').replaceChildren(...Object.entries(TRACKS).filter(([k]) => D.level[k]).map(([k, [name, color]]) => { const x = make('div', '', name, make('i')); x.dataset.k = k; x.style.setProperty('--c', color); return x; }));
  quiet(); roll.rows(D); render();
}

// ---------------------------------------------------------------- 接上
const on = (id, text, key, run) => { hint($(id), text, key); $(id).onclick = run; };
$('play').innerHTML = icon('play'); on('play', '播放或暂停', '空格', () => (playing ? pause() : play()));
on('half', '识别结果快了一倍时使用', '', half); on('twice', '识别结果慢了一半时使用', '', twice); on('early', '每小节的第一拍提前一拍', '', () => move(-1)); on('late', '每小节的第一拍推后一拍', '', () => move(1));
on('tap', '节拍声与鼓点不齐时使用', 'T', tapping); on('split', '以播放位置所在小节为新段落的起点', 'S', split); on('click', '播放时叠加节拍声', 'M', () => { ticks = !ticks; quiet(); render(); });
on('wback', '本行歌词提前 50 毫秒。也可在滚动表中拖动', '', () => nudge(-0.05)); on('wfwd', '本行歌词推后 50 毫秒。也可在滚动表中拖动', '', () => nudge(0.05));
on('vol', '静音', '↑ ↓ 调节', () => setVol(vol ? 0 : 0.5)); $('ok').onclick = confirm;
$('track').onpointerdown = (e) => { const at = (m) => { const r = $('track').getBoundingClientRect(); seek(near((m.clientX - r.left) / r.width, 0, 1) * D.duration); }; $('track').setPointerCapture(e.pointerId); at(e); $('track').onpointermove = at; };
$('track').onpointerup = () => { $('track').onpointermove = null; };
// 滚动表：拖动是拉时间，点一下跳过去，按住一行歌词是挪这一行，滚轮缩放
$('roll').onpointerdown = (e) => {
  const c = $('roll'), line = roll.line(e.offsetX, e.offsetY, D, shifted), was = playing, t0 = now(), d0 = line < 0 ? 0 : shifted(line);
  let moved = false;
  c.setPointerCapture(e.pointerId); pause();
  c.onpointermove = (m) => { const dx = m.clientX - e.clientX; if (!moved && Math.abs(dx) < 4) return; if (!moved && line >= 0) step(); moved = true; if (line < 0) seek(t0 - dx / roll.view.pps); else put(line, d0 + dx / roll.view.pps); };
  c.onpointerup = () => { c.onpointermove = hover; c.onpointerup = null; if (!moved) seek(roll.time(e.offsetX)); if (was) play(); };
};
const hover = (e) => $('roll').classList.toggle('word', roll.line(e.offsetX, e.offsetY, D, shifted) >= 0);
$('roll').onpointermove = hover;
$('roll').addEventListener('wheel', (e) => { e.preventDefault(); roll.span = near(roll.span * Math.exp(e.deltaY * 0.0012), 2, 24); }, { passive: false });
addEventListener('click', (e) => e.target.closest?.('button')?.blur());
addEventListener('keydown', (e) => {
  if (!D || e.target.tagName === 'INPUT') return;
  if ((e.ctrlKey || e.metaKey) && e.code === 'KeyZ') { e.preventDefault(); undo(); return; }
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const jump = (d) => { const t = now(), i = shown.findLastIndex((p) => p.start <= t + 0.02); seek(shown[near(d < 0 && t - shown[i].start > 1.5 ? i : i + d, 0, shown.length - 1)].start); };
  const f = { Space: () => (playing ? pause() : play()), KeyT: () => { if (!taps) tapping(); hit(); }, KeyS: split, KeyM: () => $('click').click(), Enter: confirm, ArrowLeft: () => seek(now() - (e.shiftKey ? 5 : 1)), ArrowRight: () => seek(now() + (e.shiftKey ? 5 : 1)), BracketLeft: () => jump(-1), BracketRight: () => jump(1),
    ArrowUp: () => { setVol(vol + 0.1); hud(`音量 ${Math.round(vol * 100)}%`); }, ArrowDown: () => { setVol(vol - 0.1); hud(`音量 ${Math.round(vol * 100)}%`); } }[e.code] ?? (/^Digit[1-5]$/.test(e.code) ? () => $('from').children[+e.code.slice(5) - 1]?.click() : null);
  if (f && !(e.repeat && !/^Arrow/.test(e.code))) { e.preventDefault(); f(); }
});
try {
  const r = await fetch('/api/song'), j = await r.json();
  if (!r.ok) throw new Error(j.error);
  setVol(vol); take(j); requestAnimationFrame(frame); new ResizeObserver(() => { blocks(); chart(); }).observe($('track'));
  fetch('/peaks?whole=1').then((x) => x.json()).then((x) => { peaks = x; chart(); });
  const b = await fetchSound('/song'); bufs.set('', b); wave = envelope(b); foot();
  if (D.stems.includes('drums')) fetchSound('/stem?k=drums').then((x) => { drum = envelope(x); });              // 只取波形，声音要听时再载
  if (new URLSearchParams(location.search).has('test')) window.L = { ticks: () => booked.size, play, pause, seek, now, seen, bpm, roll, trust, undo, first: () => beats[phase], get beats() { return beats; }, get parts() { return parts; }, get moves() { return moves; }, get src() { return src; }, get playing() { return playing; }, get D() { return D; }, tap: (t) => { start = t; taps ??= []; hit(); }, done: () => { taps = null; render(); } };
} catch (e) { $('partname').textContent = '无法载入'; $('partat').textContent = e.message; console.error(e); }
