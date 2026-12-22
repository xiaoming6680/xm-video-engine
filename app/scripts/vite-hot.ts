// 热更新的服务端那一半（Vite 插件，vite.config.ts 里用）；网页那一半在 src/hot.ts，那里写着什么改动怎么换。
//   - 场景文件开头加一句 import.meta.hot.accept：场景或它用到的部件改了，Vite 只重新载入这个场景文件，不刷整页
//   - src/ 里任何文件改了，发一条消息给网页（pdoom:touch）；数据文件再各发各的（vite.config.ts 里写着哪个文件发什么）
//   - GET /__hot/sync：立刻把刚存盘的改动交给 Vite 处理，不等文件监视慢慢发现，处理完告诉网页「到第几号了」（pdoom:sync）。
//     常驻预览（scripts/serve.ts）出图前先问它，保证拍到的是改过的画面。返回 { n, changed, problems }：
//     changed 是上次问过以后改了哪些文件，problems 是编译不过的（文件 → 原文）
// 导出时（PDOOM_NO_HMR）整个关着：渲到一半改文件不能影响页面。
import { normalizePath, type EnvironmentModuleNode, type Plugin, type ViteDevServer } from 'vite';
import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';

const SCENE_DIR = /\/src\/(?:library\/)?scenes\/[^/]+\.ts$/;
/** 场景文件：在 scenes/ 里、有默认导出。同一个目录里给场景用的部件没有默认导出，照 Vite 的规矩一路传到用它的场景。 */
const isScene = (file: string, code: string) => SCENE_DIR.test(file) && /\bexport\s+default\b|\bas\s+default\b/.test(code);
const mtime = (file: string) => statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? -1;

/** src 里每个文件的修改时间；收进来的第三方库（library/vendor）几百个文件，没人改，不看。 */
function scan(dir: string, out = new Map<string, number>()): Map<string, number> {
  for (const f of readdirSync(dir, { withFileTypes: true })) {
    const file = `${dir}/${f.name}`;
    if (f.isDirectory()) { if (!file.endsWith('/library/vendor')) scan(file, out); } else out.set(file, mtime(file));
  }
  return out;
}

/** 改了的模块往上找，用到它们的场景都要重建：一个场景建在另一个场景上时，Vite 走到下面那个就停了。 */
function withScenes(modules: EnvironmentModuleNode[]): EnvironmentModuleNode[] {
  const up = new Set(modules);
  for (const m of up) for (const i of m.importers) up.add(i); // （一边走一边加，走到没有新的为止）
  return [...modules, ...[...up].filter((m) => !modules.includes(m) && m.isSelfAccepting && SCENE_DIR.test(m.file ?? ''))];
}

/** `app`：app 目录；`data`：数据文件 → 改了发什么消息。 */
export function hotScenes(app: string, data: Record<string, string>): Plugin[] {
  if (process.env.PDOOM_NO_HMR) return [];
  const src = normalizePath(path.join(app, 'src')), events = new Map(Object.entries(data).map(([f, e]) => [normalizePath(f), e]));
  const short = (file: string) => file.slice(src.length - 'src'.length);
  const seen = new Map<string, number>();   // 文件 → 处理过的修改时间（-1：删掉了）
  const touched = new Set<string>();        // 上次 sync 以后改过的
  const broken = new Set<string>();         // 编译不过的：每次 sync 都再验，直到改好
  let running = 0, wake: (() => void)[] = [];

  /** 等到手上的改动都处理完、更新消息也发给网页了，而且 `ok`；最多等 `ms`（某个文件 Vite 就是不理的时候）。 */
  async function settle(ok: () => boolean, ms = 3000) {
    for (const end = performance.now() + ms; (running > 0 || !ok()) && performance.now() < end;) {
      await new Promise<void>((done) => { const timer = setTimeout(done, end - performance.now()); wake.push(() => { clearTimeout(timer); done(); }); });
    }
  }

  async function sync(server: ViteDevServer) {
    const now = scan(src), client = server.environments.client;
    // 文件监视还没报上来的：替它报
    const late = [...now].filter(([f, m]) => seen.get(f) !== m).map(([f]) => ({ f, was: seen.get(f) ?? -1, event: (seen.get(f) ?? -1) < 0 ? 'add' : 'change' }));
    for (const [f, m] of seen) if (m >= 0 && !now.has(f)) late.push({ f, was: m, event: 'unlink' });
    for (const x of late) server.watcher.emit(x.event, x.f);
    await settle(() => late.every((x) => seen.get(x.f) !== x.was));
    for (const x of late) if (seen.get(x.f) === x.was) seen.set(x.f, now.get(x.f) ?? -1); // 没人理的：别每次都等
    const changed = [...touched], problems: Record<string, string> = {};
    touched.clear();
    // 编译一遍，有语法错误就把原文带回去（网页里只知道「没载起来」）
    for (const f of new Set([...changed, ...broken])) {
      broken.delete(f);
      if (!f.endsWith('.ts') || !client.moduleGraph.getModulesByFile(f)?.size) continue;
      try { await client.transformRequest(`/${short(f)}`); } catch (e) { broken.add(f); problems[short(f)] = String((e as Error).message ?? e).replace(/\x1b\[[\d;]*m/g, ''); }
    }
    return { changed: changed.map(short), problems };
  }

  let n = 0;
  return [{
    name: 'hot-scenes',
    apply: 'serve',
    transform(code, id) {
      const file = id.split('?')[0]!;
      if (!isScene(file, code) || code.includes('import.meta.hot')) return;
      // （放在最前面、不换行：后面的代码一运行就报错时也已经登记好了，改好了还能换上；行号不变）
      return { code: `if (import.meta.hot) import.meta.hot.accept((m) => window.__pdoomHot?.(${JSON.stringify(`/${short(file)}`)}, m, import.meta.url)); ${code}`, map: null };
    },
    hotUpdate: {
      order: 'pre',
      handler({ type, file, modules, server }) {
        if (this.environment.name !== 'client' || !file.startsWith(`${src}/`)) return;
        running++;
        const at = type === 'delete' ? -1 : mtime(file);
        if (seen.get(file) === at) return []; // 这一版处理过了：sync 和文件监视会各报一遍
        seen.set(file, at);
        touched.add(file);
        for (const event of ['pdoom:touch', events.get(file)]) if (event) server.ws.send({ type: 'custom', event });
        return withScenes(modules);
      },
    },
    configureServer(server) {
      for (const [f, m] of scan(src)) seen.set(f, m);
      let turn: Promise<unknown> = Promise.resolve();
      server.middlewares.use('/__hot/sync', (_req, res) => {
        turn = turn.then(async () => {
          const r = await sync(server);
          server.ws.send({ type: 'custom', event: 'pdoom:sync', data: { n: ++n } });
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(JSON.stringify({ n, ...r }));
        }).catch((e) => { res.statusCode = 500; res.end(String((e as Error).stack ?? e)); });
      });
    },
  }, {
    name: 'hot-scenes-done',
    apply: 'serve',
    hotUpdate: {
      order: 'post',
      handler({ file }) {
        if (this.environment.name !== 'client' || !file.startsWith(`${src}/`)) return;
        // 各个插件都问过了，Vite 接着就把更新消息发出去；等这一轮走完才算处理完
        setTimeout(() => { running = Math.max(0, running - 1); const w = wake; wake = []; for (const f of w) f(); }, 0);
      },
    },
  }];
}
