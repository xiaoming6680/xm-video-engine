// 逐镜调色：一个时间线条目一条三通道曲线，存在 app/src/grade.json，预览和导出读的是同一份。
//
//   {
//     "12.500": { "curve": [[0, …, 1], [0, …, 1], [0, …, 1]] },     键：条目的起始时间（歌曲秒，三位小数），或条目 id
//     "drop":   { "curve": [[0.02, 1], [0, 1], [0, 0.94]] }          红、绿、蓝各一串 0–1 的值，均匀铺在输入 0–1 上
//   }
//
// 每条几个点都行：拟合工具（tools/ref.py tone --fit，和参考片同刻比分布）写 33 个，手写两三个也可以，点之间单调平滑。
// 按显示值算（看起来的亮度），超过 1 的高光按比例留着，泛光照样吃得到。没有写到的条目不动；网址加 ?grade=off 全部关掉（看没调过的样子）。
//
// 作用在哪：场景画完之后、效果条和后期之前，整幅都调，字也在里面。只调画面、不动字：场景自己接过来，在画字之前套上，引擎就不再套了：
//   grade = this.ctx.takeGrade();                                                       // 写在类的字段里
//   comp.layers = [画面…, { adjustment: true, effects: () => this.grade.effects() }, 字…];   // Comp：放一个调整层，字在它上面
//   render(f, out) { 画面画进 out; this.grade.apply(out); 再画字 }                       // 自己一笔一笔画的场景
//
// 曲线是照成片的画面拟合的，后期全关时套上去和量出来的一致；开了泛光、高光压缩会有出入，套上以后再量一遍。
// 哪些镜头发灰，不用参考片也能查：bun scripts/render.ts tone
import type { WebGLRenderTarget } from 'three';
import type { EffectList } from './effects';

/** 一个条目的调色，现在只有曲线。 */
export interface Grade { curve: readonly (readonly number[])[] }
/** 场景自己接过来的调色（SceneCtx.takeGrade）。 */
export interface SceneGrade {
  /** 这个条目的曲线，写成效果列表；没调过就是空的。 */
  effects(): EffectList;
  /** 直接套在一张渲染目标上：画完画面、画字之前调。 */
  apply(rt: WebGLRenderTarget): void;
}

const OFF = typeof location !== 'undefined' && new URLSearchParams(location.search).get('grade') === 'off';
let table = new Map<string, EffectList>();

const NAMES = ['红', '绿', '蓝'];
function toEffects(key: string, g: Grade): EffectList {
  const c = g?.curve;
  if (!Array.isArray(c) || c.length !== 3) throw new Error(`「${key}」要有 curve：红、绿、蓝三条`);
  const pts = c.map((ch, k) => {
    if (!Array.isArray(ch) || ch.length < 2 || !ch.every((v) => typeof v === 'number' && Number.isFinite(v))) throw new Error(`「${key}」的${NAMES[k]}那条要至少两个数`);
    return ch.map((v: number, i: number) => [i / (ch.length - 1), Math.min(1, Math.max(0, v))] as const);
  });
  if (pts.every((ch) => ch.every(([x, y]) => Math.abs(x - y) < 1e-4))) return []; // 原样的曲线，省一遍
  return [{ type: 'curves', r: pts[0], g: pts[1], b: pts[2], hdr: true }];
}

/** 换上一份 grade.json 的内容；写错的条目跳过，返回错在哪。 */
export function setGrade(json: unknown): string[] {
  const next = new Map<string, EffectList>(), bad: string[] = [];
  if (!json || typeof json !== 'object' || Array.isArray(json)) return ['最外层要是 { 条目: { "curve": … } }'];
  for (const [key, g] of Object.entries(json)) {
    try { next.set(key, toEffects(key, g as Grade)); } catch (e) { bad.push((e as Error).message); }
  }
  table = next;
  return bad;
}
/** 读 grade.json（启动时、文件改了时）。没有开发服务器、没有这个文件就当没调过。 */
export async function loadGrade(): Promise<void> {
  let text: string;
  try {
    const r = await fetch('/__grade', { cache: 'no-store' });
    if (!r.ok) return;
    text = await r.text();
  } catch { return; /* 静态构建里没有这个地址：按没调过渲 */ }
  let bad: string[];
  try { bad = setGrade(JSON.parse(text)); } catch (e) { bad = [`不是合法的 JSON：${(e as Error).message}`]; }
  for (const m of bad) console.warn(`src/grade.json：${m}（这一条没有用上）`);
}

const isTime = (key: string) => /^\d+(\.\d+)?$/.test(key);
/** 这个条目的键：先按 id 找，再按起始时间找（容许 2 毫秒的取整误差）。 */
function keyOf(e: { id: string; start: number }): string | undefined {
  if (table.has(e.id)) return e.id;
  for (const k of table.keys()) if (isTime(k) && Math.abs(+k - e.start) < 0.002) return k;
  return undefined;
}
/** 这个条目的调色，写成效果列表；没调过、?grade=off 时是空的。 */
export function gradeOf(e: { id: string; start: number }): EffectList {
  const k = OFF ? undefined : keyOf(e);
  return k === undefined ? [] : table.get(k)!;
}
/** 对不上任何条目的键：切点挪过、条目改了名，调色就悄悄掉了，要提醒。 */
export function strayGrades(entries: readonly { id: string; start: number }[]): string[] {
  const used = new Set(entries.map(keyOf));
  return [...table.keys()].filter((k) => !used.has(k));
}
