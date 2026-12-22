// ?swap=hook:hook_ink,drop:drop_b (render.ts --query swap=…): the entry 'hook' renders scenes/hook_ink.ts instead of its
// own scene, same window and params. Parallel candidates: each sub-agent writes its own scene file and renders it in
// the entry's place, nobody edits timeline.ts.
import type { SceneClass } from './engine/scene';
import type { MakeTimeline } from './hot';

const SWAP = new Map((new URLSearchParams(location.search).get('swap') ?? '').split(',').filter((s) => s.includes(':')).map((s) => s.split(':', 2) as [string, string]));
const sceneModules = import.meta.glob<{ default: SceneClass }>(['./scenes/*.ts', './library/scenes/*.ts']);

/** The timeline with the candidates in place. */
export const swapped = (make: MakeTimeline): MakeTimeline => (ly, au) => make(ly, au).map((e) => {
  const file = SWAP.get(e.id);
  if (!file) return e;
  const m = sceneModules[`./scenes/${file}.ts`] ?? sceneModules[`./library/scenes/${file}.ts`];
  return { ...e, load: m ?? (() => Promise.reject(new Error(`?swap: scene module not found: scenes/${file}.ts`))) };
});

// 热更新：上面的通配符把 scenes/ 里给场景用的部件也算了进来。它们改了由用到它们的场景自己换，到这里为止，别一路传到 main.ts 刷整页
if (import.meta.hot) import.meta.hot.accept();
