// 起服务器、开浏览器、打开这个项目的页面：render.ts 的每种用法和常驻预览（serve.ts）共用。
import { chromium, type Browser, type Page } from 'playwright-core';
import { APP, config, killTree } from './common';
import { scaleOf, songDir, type PageQuery } from './pagequery';

declare const window: any; // page.evaluate 里跑的那几段用：__pdoom 是 main.ts 的导出接口

async function reachable(url: string) {
  try { const r = await fetch(url, { signal: AbortSignal.timeout(1500) }); return r.ok; } catch { return false; }
}

export interface Server { url: string; stop: () => void }
/**
 * 起一个只给这一次用的 Vite（只听 127.0.0.1）。`live`：开着热更新（常驻预览）；导出时关着，渲到一半改文件不会让页面重新载入。
 * `started`：进程一起来就交出去，中途被停也收得掉。
 */
export async function startServer(o: { live: boolean; port?: number; started?: (pid: number) => void }): Promise<Server> {
  // 找一个没人应答的端口：几个项目共用这套引擎，端口被占着的话，拿到的会是别的项目的画面
  let port = o.port ?? 0;
  for (let i = 0; i < 40 && !port; i++) { const p = 5300 + Math.floor(Math.random() * 500); if (!(await reachable(`http://127.0.0.1:${p}`))) port = p; }
  if (!port) throw new Error('5300–5799 里没有空着的端口，渲染服务器起不来：多半是以前的渲染没收干净，跑 bun scripts/kill-render.ts --dry 看看');
  // （bun x 而不是 bunx：直接从这个 bun 起，中间没有 cmd.exe；--strictPort 是渲染服务器的记号，kill-render.ts 靠它认）
  const env = { ...process.env, PDOOM_NO_HMR: o.live ? undefined : '1' };
  const proc = Bun.spawn([process.execPath, 'x', 'vite', '--host', '127.0.0.1', '--port', String(port), '--strictPort'], { cwd: APP, stdout: 'ignore', stderr: 'pipe', env, windowsHide: true }); // windowsHide：常驻预览自己没有控制台，不写这句，Windows 会给 Vite 单独弹一个终端窗口
  o.started?.(proc.pid);
  const url = `http://127.0.0.1:${port}`;
  const died = async () => new Error(`渲染服务器（Vite，端口 ${port}）没起来：${(await new Response(proc.stderr).text()).trim().split('\n').slice(0, 8).join('\n') || '端口被别人占了'}。再跑一次；还不行就看 app/vite.config.ts 有没有写错、bun install 做过没有`);
  for (let i = 0; i < 300 && !(await reachable(url)); i++) {
    if (proc.exitCode !== null) throw await died();
    await Bun.sleep(100);
  }
  if (proc.exitCode !== null) throw await died();
  // （Vite 是 bun x 的子进程：要整棵收掉，不然每跑一次留一个，攒多了内存就没了）
  return { url, stop: () => { killTree(proc.pid); proc.kill(); } };
}
/** 用一个已经开着的服务器（--url）。 */
export async function useServer(url: string): Promise<Server> {
  if (!(await reachable(url))) throw new Error(`--url ${url} 连不上：先把那个服务器开起来，或者去掉 --url 让脚本自己开`);
  return { url, stop: () => {} };
}

export interface BrowserOptions { channel?: string; angle?: string; headed?: boolean }
// ANGLE 后端（--angle）：macOS 用 Metal，Windows 用 Vulkan，别的系统用浏览器默认。
// Windows 上 Direct3D 11 每张 Canvas2D 图层都要经 GPU 进程抄进 WebGL（1920×1080 一次约 20 毫秒，占满一个核，显卡基本闲着），Vulkan 直接共享：
// 12 个子帧的光画一帧 980 → 50 毫秒。两种后端在体积云、字的边缘上差几级，补渲以前用另一种渲的片子要写一样的 --angle，接缝才对得上。
export const angleName = (o: BrowserOptions) => o.angle ?? (process.platform === 'darwin' ? 'metal' : process.platform === 'win32' ? 'vulkan' : '');
export async function launch(o: BrowserOptions): Promise<Browser> {
  const angle = angleName(o), channel = o.channel ?? 'msedge';
  try {
    return await chromium.launch({
      channel, headless: !o.headed,
      args: [...(angle ? [`--use-angle=${angle}`] : []), '--enable-gpu-rasterization', '--ignore-gpu-blocklist', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'],
    });
  } catch (e) { throw new Error(`浏览器（${channel}）打不开：${(e as Error).message.split('\n')[0]}。没装的话装一个，或者用 --channel chrome 换一个`); }
}

export interface OpenPage { page: Page; logs: string[] }
/**
 * 打开导出页面（?export=1），等到准备好。`extra`：另加的网址参数（lazy、watch、span、beatcheck …）。
 * `software`：允许落到软件渲染；`before`：页面开始载入之前要接的事件。
 */
export async function openPage(browser: Browser, url: string, q: PageQuery, extra: string[], o: { software?: boolean; angle?: string; before?: (page: Page) => void } = {}): Promise<OpenPage> {
  const page = await browser.newPage({ viewport: { width: config.W, height: config.H }, deviceScaleFactor: 1 });
  const logs: string[] = [], scale = scaleOf(q), song = songDir(q);
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') logs.push(`[${m.type()}] ${m.text()}`); });
  page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
  o.before?.(page);
  const params = ['export=1', ...extra, ...(song ? [`song=${encodeURIComponent(song)}`] : []), ...(q.only ? [`only=${q.only}`] : []), ...(scale !== 1 ? [`scale=${scale}`] : []), ...(q.query ? [q.query] : [])];
  await page.goto(`${url}/?${params.join('&')}`);
  try { await page.waitForFunction(() => window.__pdoom?.ready || window.__pdoom?.error, null, { timeout: 120000 }); } catch {
    throw new Error(`等了两分钟页面还没准备好。浏览器里的报错：\n${logs.slice(0, 12).join('\n') || '（没有）'}`);
  }
  const err: string | undefined = await page.evaluate(() => window.__pdoom.error);
  if (err) throw new Error(`页面起不来（先看下面第一条报错在哪个文件）：\n${err}\n${logs.join('\n')}`);
  const [gpu, w, h] = await page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl2'), ext = gl?.getExtension('WEBGL_debug_renderer_info');
    return [gl ? String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)) : 'no WebGL2', window.__pdoom.width ?? 0, window.__pdoom.height ?? 0] as [string, number, number];
  });
  // 这台机器跑不了的后端会悄悄落到软件渲染，慢一百倍：不如停下
  if (/SwiftShader|llvmpipe|Basic Render|no WebGL2/i.test(gpu) && !o.software) throw new Error(`--angle ${angleName(o) || '（默认）'} 没有用上显卡，跑在 ${gpu} 上：换 --angle d3d11 试试；就要用软件渲染的话加 --software`);
  if (w !== config.W * scale || h !== config.H * scale) throw new Error(`页面渲的是 ${w}×${h}，应该是 ${config.W * scale}×${config.H * scale}（--scale ${scale}）：--url 指的是不是别的项目的服务器？`);
  return { page, logs };
}

/**
 * 显存不够时浏览器会收走 WebGL 上下文，读像素的地方只报一个空的错，不读像素的干脆不报错、画面全是空白。每次跑完问一下：
 * 丢过就返回当时在渲第几秒（不知道是 NaN），没丢、或者页面已经答不上来是 null。
 */
export async function contextLost(page: Page): Promise<{ at: number } | null> {
  const ask = page.evaluate(() => { const at = window.__pdoom?.contextLost?.(); return at == null ? null : { at: Number(at) }; });
  try { return await Promise.race([ask, Bun.sleep(5000).then(() => null)]); } catch { return null; } // （页面卡住了：最多等五秒，别耽误报真正的错）
}
export class ContextLostError extends Error {}
/** `cause`：跑的时候报的错；没有的话是跑完了，但丢失以后的画面都是空白。 */
export function contextLostError(at: number, cause?: unknown) {
  const where = Number.isFinite(at) ? `（渲染到歌曲第 ${at.toFixed(3)} 秒时）` : '';
  return new ContextLostError(
    `显卡的 WebGL 上下文已丢失${where}。常见原因是显存耗尽：其他渲染正在同时使用同一张显卡，或场景逐帧新建渲染目标、画布而未释放。`
    + '应排队渲染，同一时间只让一个渲染使用显卡；独占显卡后仍出现此错误，可用 render.ts perf 查看纹理数是否随帧数持续上涨。'
    + (cause === undefined ? '\n该模式不读回像素，因此没有报错；丢失之后输出的画面为空白。' : `\n原始错误：${cause instanceof Error ? cause.message : String(cause)}`),
  );
}
