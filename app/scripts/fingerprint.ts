// 渲好的一段是用什么渲出来的：分段导出（render-par.ts）续渲时靠它认，改过代码、素材、调色以后不会把旧画面混进去。
//
// 用到了哪些文件不靠猜：渲这一段的页面要过什么（场景和它们 import 的每个源文件、引擎源码、图片、视频、字体、歌的数据），要的时候就记下来。
// 导出只载入碰得到这一段的场景，所以改一个场景只影响用到它的那几段；timeline.ts、config.ts、引擎里大家都用的文件每一段都用到，改了就全部重渲。
// grade.json、tracks.json 只看属于这一段那几个条目的内容。文件比内容，8 MB 以上的素材只比大小和修改时间。
import type { Page } from 'playwright-core';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { APP, ROOT } from './common';

declare const window: any; // page.evaluate 里跑的那段用：__pdoom 是 main.ts 的导出接口

export interface Used { id: string; start: number; end: number }
export interface Manifest {
  /** 文件（相对项目根目录）→ 指纹。 */
  files: Record<string, string>;
  /** 这一段载入了哪些条目，和属于它们的调色、可拖轨道。 */
  entries: Used[];
  grade: string;
  tracks: string;
}

const BIG = 8 << 20;
/** 文件的指纹；没有这个文件是「没有」。 */
export function stampOf(file: string): string {
  const s = statSync(file, { throwIfNoEntry: false });
  if (!s?.isFile()) return '没有';
  return s.size < BIG ? Bun.hash(readFileSync(file)).toString(36) : `${s.size}-${Math.round(s.mtimeMs)}`;
}
const relative = (file: string) => path.relative(ROOT, file).replaceAll('\\', '/');

/** 页面要的地址 → 本机的文件（vite.config.ts 里那几条规矩反过来）；依赖库、Vite 自己的东西是 null，它们看 bun.lock。 */
export function fileOf(url: string): string | null {
  let at: string;
  try { at = decodeURIComponent(new URL(url).pathname); } catch { return null; }
  if (!/^https?:/.test(url) || at.includes('/node_modules/') || /^\/(@vite|@id|__three|__tracks|__grade|__hot)/.test(at)) return null;
  if (at === '/') return path.join(APP, 'index.html');
  if (at.startsWith('/@fs/')) return path.resolve(process.platform === 'win32' ? at.slice(5) : at.slice(4));
  if (/^\/(audio|data|assets|refs)\//.test(at)) return path.join(ROOT, at);
  const pub = path.join(APP, 'public', at);
  return existsSync(pub) ? pub : path.join(APP, at);
}

/** 从 json 里挑出属于这几个条目的，算一个指纹。grade.json 的键是条目 id 或起始时间（engine/grade.ts），tracks.json 的是「条目/轨道」。 */
function part(file: string, pick: (json: any) => Record<string, unknown>): string {
  if (!existsSync(file)) return '没有';
  try { return Bun.hash(JSON.stringify(Object.entries(pick(JSON.parse(readFileSync(file, 'utf8')))).sort(([a], [b]) => (a < b ? -1 : 1)))).toString(36); } catch { return stampOf(file); } // 写坏的 json：整份比
}
const only = (o: Record<string, unknown> | undefined, keep: (k: string) => boolean) => Object.fromEntries(Object.entries(o ?? {}).filter(([k]) => keep(k)));
export const gradeOf = (es: readonly Used[], file = path.join(APP, 'src/grade.json')) => part(file, (j) => only(j, (k) => es.some((e) => e.id === k || (/^\d+(\.\d+)?$/.test(k) && Math.abs(+k - e.start) < 0.002))));
export const tracksOf = (es: readonly Used[], file = path.join(APP, 'src/tracks.json')) => part(file, (j) => only(j.tracks, (k) => !k.includes('/') || es.some((e) => k.startsWith(`${e.id}/`))));

/** 记下一个页面要过哪些文件，当场算指纹（渲到一半才改的文件，记的是渲的时候那一版）。 */
export class FileLog {
  private files = new Map<string, string>();
  constructor() { for (const f of ['bun.lock', 'package.json', 'vite.config.ts']) this.add(path.join(APP, f)); }
  private add(file: string) { const k = relative(file); if (!this.files.has(k)) this.files.set(k, stampOf(file)); }
  listen(page: Page) { page.on('request', (r) => { const f = fileOf(r.url()); if (f) this.add(f); }); }
  async manifest(page: Page): Promise<Manifest> {
    const entries: Used[] = await page.evaluate(() => window.__pdoom.engine.timeline.map((e: Used) => ({ id: e.id, start: e.start, end: e.end })));
    return { files: Object.fromEntries([...this.files].sort(([a], [b]) => (a < b ? -1 : 1))), entries, grade: gradeOf(entries), tracks: tracksOf(entries) };
  }
}

/** 渲好的一段和现在的代码、素材对不上的地方；空的 = 还能用。`stamp` 可以带缓存。 */
export function changedSince(m: Manifest, stamp: (file: string) => string = stampOf): string[] {
  const out = Object.entries(m.files).filter(([f, s]) => stamp(path.resolve(ROOT, f)) !== s).map(([f]) => f);
  if (gradeOf(m.entries) !== m.grade) out.push('app/src/grade.json（这一段的条目）');
  if (tracksOf(m.entries) !== m.tracks) out.push('app/src/tracks.json（这一段的条目）');
  return out;
}
