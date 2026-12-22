// 热更新：预览（和 render.ts serve 的常驻页面）开着的时候改文件，不刷整页，播放位置不变。
//
//   改场景文件、只有场景用到的部件     重新载入那个场景文件，用到它的条目重建场景；新的建好才换上，写错了就还放原来的画面并把错误显示出来
//   改 src/timeline.ts，新建场景文件    换上新的时间线；窗口、参数没变的镜头留着不动
//   改 src/grade.json、src/tracks.json  重新读一遍，下一帧就是新的
//   改 config.ts、引擎里大家都用的文件  牵动所有场景，照旧整页刷新，刷完回到原来的位置
//
// 怎么接上的：scripts/vite-hot.ts 给每个场景文件末尾加一行 import.meta.hot.accept，把新模块交给 window.__pdoomHot；数据文件改了由它
// 发消息；它的 /__hot/sync 让常驻预览等到「刚存盘的改动都换上了」再出图。
import type { Engine, TimelineEntry } from './engine/engine';
import type { AudioData } from './engine/audio';
import type { Lyrics } from './engine/lyrics';
import type { SceneClass } from './engine/scene';
import { loadGrade } from './engine/grade';
import { loadTracks } from './engine/tracks';

type Hot = NonNullable<ImportMeta['hot']>;
export type MakeTimeline = (lyrics: Lyrics, audio: AudioData) => TimelineEntry[];
type SceneModule = { default: SceneClass };

declare global {
  // 场景文件开头由 vite 插件加的那一行调它：文件、新模块（写错了载不起来就是 undefined）、换下来的那个模块实例的地址
  interface Window { __pdoomHot?: (file: string, mod: SceneModule | undefined, url: string) => void }
}

/** 换下来的场景攒了这么多张纹理没还（Engine.leaked），就趁这次改动整页刷新，把显存腾出来。 */
const LEAK_MAX = 150;

export class HotReload {
  /** 没换上去的改动（文件 → 错在哪）：画面还是改之前的。语法错误由 Vite 自己盖在页面上，这里是载入、运行时出的错。 */
  readonly problems = new Map<string, string>();
  /** 改动处理到第几号（/__hot/sync 发的）；整页刷新开始以后不再往上走。 */
  synced = -1;
  private reloading = false;
  private work: Promise<unknown> = Promise.resolve();
  /** 每个场景文件最近一个能用的类。 */
  private good = new Map<string, SceneClass>();

  /** `onChange`：换完以后叫一声（预览重画时间轴、错误面板）；`beforeReload`：整页刷新之前（预览记住播放位置）。 */
  constructor(hot: Hot, private engine: Engine, private onChange: () => void, private beforeReload: () => void) {
    window.__pdoomHot = (file, mod, url) => this.run(file.slice(1), () => this.scene(file, mod, url));
    hot.on('pdoom:grade', () => this.run('src/grade.json', loadGrade));
    hot.on('pdoom:tracks', () => this.run('src/tracks.json', loadTracks));
    // 一次都没载起来的场景文件（语法错误、文件不存在），浏览器不会再要第二遍：改了东西就整页重来
    hot.on('pdoom:touch', () => { if (engine.stuck) this.reload(); });
    hot.on('vite:beforeFullReload', () => { this.reloading = true; beforeReload(); });
    hot.on('pdoom:sync', (p: { n: number }) => void this.work.then(() => { if (!this.reloading) this.synced = p.n; }));
  }

  /** 时间线文件换了新版本（main.ts 自己 accept './timeline'；有语法错误时是 undefined）。 */
  timeline(make: MakeTimeline | undefined) {
    this.run('src/timeline.ts', async () => { if (!make) throw new Error(FAILED); await this.engine.setTimeline(make); });
  }

  /** 改动一件一件来；出错就记下，不影响下一件，也不影响正在放的画面。 */
  private run(file: string, f: () => Promise<unknown>) {
    this.work = this.work.then(f).then(() => this.problems.delete(file), (e) => {
      console.error(`${file} 没有换上去`, e);
      this.problems.set(file, String((e as Error)?.message ?? e));
    }).then(() => { if (this.engine.leaked > LEAK_MAX) this.reload(); else this.onChange(); });
  }
  private reload() { this.reloading = true; this.beforeReload(); location.reload(); }

  private async scene(file: string, mod: SceneModule | undefined, url: string) {
    // 第一次改这个文件：时间线手里的是换下来的那个实例的类（同一个地址再要一次，浏览器给的就是同一个实例）
    const was = this.good.get(file) ?? (await import(/* @vite-ignore */ url) as SceneModule).default;
    this.good.set(file, was);
    if (!mod) throw new Error(FAILED);
    if (typeof mod.default?.prototype?.render !== 'function') return this.reload(); // 不是场景，只是默认导出了别的东西
    this.good.set(file, mod.default);
    await this.engine.swapScene(was, mod.default);
  }
}
const FAILED = '新版本载入失败（语法错误或载入时报错，见控制台），画面还是改之前的';

// ---- 整页刷新前后的播放位置
const KEY = 'pdoom-reload';
/** 记住位置：只给紧接着的那次刷新用，人自己按刷新还是从头来。 */
export function keepPosition(t: number, playing: boolean) { sessionStorage.setItem(KEY, JSON.stringify({ page: location.pathname + location.search, t, playing })); }
export function takePosition(): { t: number; playing: boolean } | null {
  const s = sessionStorage.getItem(KEY);
  sessionStorage.removeItem(KEY);
  if (!s) return null;
  const p = JSON.parse(s) as { page: string; t: number; playing: boolean };
  return p.page === location.pathname + location.search ? p : null;
}
