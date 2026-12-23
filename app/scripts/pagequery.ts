// 页面开的时候定死的几个参数（--scale、--only、--query、--song）。单独一个文件：只是把命令交给常驻预览的话，不用载入浏览器驱动，命令快三分之一秒。
/** 页面开的时候定死的几样：差一个就是另一种画面。 */
export const PAGE_KEYS = ['scale', 'only', 'query', 'song'] as const;
export type PageQuery = Partial<Record<(typeof PAGE_KEYS)[number], string>>;
/** 这一次命令行里写的（没写的就没有）。 */
export const pageQuery = (opt: (k: string) => string | undefined): PageQuery => Object.fromEntries(PAGE_KEYS.flatMap((k) => (opt(k) === undefined ? [] : [[k, opt(k)!]])));
export const scaleOf = (q: PageQuery) => Math.max(1, Math.round(+(q.scale ?? '1')));
export const songDir = (q: PageQuery) => q.song?.replace(/\\/g, '/').replace(/\/$/, '');
/** 两次写的是不是同一种页面。 */
export const samePage = (a: PageQuery, b: PageQuery) => PAGE_KEYS.every((k) => (k === 'scale' ? scaleOf(a) === scaleOf(b) : k === 'song' ? songDir(a) === songDir(b) : a[k] === b[k]));
/** 写成人看的样子：--scale 2 --query grade=off；什么都没写是空的。 */
export const describePage = (q: PageQuery) => PAGE_KEYS.flatMap((k) => (q[k] === undefined ? [] : [`--${k} ${q[k]}`])).join(' ');
