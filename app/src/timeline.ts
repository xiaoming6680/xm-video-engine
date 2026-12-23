// 剪辑表：哪个镜头在哪段歌曲时间里（歌曲秒）。镜头写在 shots.ts，一行一个；要自己从头写画面的，做成 scenes/<名>.ts 的场景类，
// 用下面的 E() 接进来，两种可以混着排。首尾相接是硬切，重叠是转场（默认交叉淡化）。
// 时间从歌里推出来（audio.timeOfBar(k)、lyrics.lines[n].start），少写死数字。
import type { TimelineEntry } from './engine/engine';
import type { SceneClass } from './engine/scene';
import type { Lyrics } from './engine/lyrics';
import type { AudioData } from './engine/audio';
import { timelineOf } from './engine/shot';
import { makeShots } from './shots';

// src/library/scenes/ 是效果库（只在基础引擎里有）；从效果库按原路径复制过来的场景也能直接用名字载入
const modules = import.meta.glob<{ default: SceneClass }>(['./scenes/*.ts', './library/scenes/*.ts']);
const scene = (name: string) => () => {
  const m = modules[`./scenes/${name}.ts`] ?? modules[`./library/scenes/${name}.ts`];
  return m ? m() : Promise.reject(new Error(`没有这个场景文件：src/scenes/${name}.ts`));
};
// 效果库的示例入口（?textanim ?look ?sky ……，src/library/demos.ts）；新项目没有这个文件，这里什么都不做
type Entry = (id: string, file: string, start: number, end: number, extra?: Partial<TimelineEntry>) => TimelineEntry;
type Demos = { demos: (E: Entry, au: AudioData) => TimelineEntry[] | null };
const library = Object.values(import.meta.glob<Demos>('./library/demos.ts', { eager: true }))[0];

export function makeTimeline(_ly: Lyrics, au: AudioData): TimelineEntry[] {
  // 自己写的场景类：E('条目名', 'scenes 里的文件名', 起, 止, { params })
  const E: Entry = (id, file, start, end, extra = {}) => ({ id, load: scene(file), start, end, ...extra });
  const demo = library?.demos(E, au);
  if (demo) return demo;
  return [...timelineOf(makeShots(au))];
}
