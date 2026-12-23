// 镜头表：一行一个镜头，照着改就行。每一项能写什么，看 engine/shot.ts 开头；情境有哪些看 engine/moods.ts，字怎么写看 engine/rows.ts。
// 这是示例片：不用任何外部素材，后景都是程序画的（engine/backdrops.ts），人物是 public/demo/ 里的两张立绘。
// 开始做自己的片子：先换 back 和 subject（路径从 /assets/ 开始写），再改 words，时间对着自己歌的小节来。
import { glowWall, smoke, tunnel } from './engine/backdrops';
import type { AudioData } from './engine/audio';
import { shots, type Subject } from './engine/shot';

/** 特写和全身。eyes 是两只瞳孔在图上的位置（像素），给了眼睛就会自己亮。 */
const face: Subject = { art: '/demo/bust.webp', eyes: [[541, 349], [686, 358]], height: 1220, at: [900, 1230], anchor: [0.52, 1] };
const body: Subject = { art: '/demo/stand.webp', height: 800, at: [1180, 960], ground: { shadow: 0.9, reflect: 0.4 } };

export const makeShots = (song: AudioData) => {
  const bar = (k: number) => song.timeOfBar(k);          // 第 k 小节的强拍在第几秒：切点对着它，换歌也不用改
  return shots([
    {
      id: 'title', from: bar(0), to: bar(1), mood: 'ember', back: smoke(), camera: { push: 0.15 }, enter: 'develop', leave: 'noise',
      words: [
        { text: 'Night Signal', at: [960, 580], align: 'center', size: 210, face: '33g432w4g243', width: 1380, move: 'scatter', from: 0.15, dur: 0.9 },
        { text: '夜航信号', at: [960, 690], align: 'center', size: 54, face: 'cckC', move: 'cross', from: 0.6 },
      ],
    },
    {
      id: 'arrive', from: bar(1), to: bar(2), mood: 'night', back: glowWall({ colors: ['#1c3f7a', '#0f2b57', '#6a3a1c'], size: 0.42 }), subject: body,
      camera: { push: 0.12, hand: 0.4 }, enter: 'flare', leave: 'dots', wordsLinger: 1 / 24,
      words: [{ text: '她站在风里', at: [150, 560], size: 92, face: 'cCchc', move: 'cross', from: 0.35 }, { text: 'WAITING FOR AN ANSWER', at: [156, 625], size: 26, face: 'InterTight@500', tracking: 6, move: 'type', from: 0.7 }],
    },
    {
      id: 'look', from: bar(2), to: bar(3), mood: 'golden', back: glowWall(), subject: face, camera: { push: 0.08, pan: [30, 0] }, enter: 'flash', leave: 'gleam',
      words: [{ text: '抬头', at: [1640, 230], size: 128, face: 'Cc', vertical: true, move: 'flick', from: 0.3 }],
    },
    {
      id: 'rush', from: bar(3), to: bar(4), mood: 'blaze', back: tunnel({ color: '#2456e0', rays: (t) => Math.min(1, t * 1.4), speed: 3 }), enter: 'flash', leave: 'fling',
      effects: (t) => [{ type: 'flyDust', travel: t * 14, speed: 14, amount: 1.4 }, { type: 'rush', amount: 0.04 + 0.1 * t * t }],
      words: [{ text: 'closer', at: [960, 640], align: 'center', size: 330, face: '33w4g3', width: 1500, move: 'slam', from: 0.02, out: 'stretch', till: 1.75 }],
    },
    {
      id: 'drop', from: bar(4), to: bar(5), mood: 'neon', back: glowWall({ colors: ['#ff2e93', '#16c8ff', '#4a1fb0'], size: 0.5 }), subject: face,
      camera: { push: -0.22, hand: 0.7 }, enter: 'blaze', leave: 'noise', ghost: true,
      effects: (t, g) => [{ type: 'rush', amount: 0.1 * g.hit('kick', t) }, { type: 'spectrum', spots: [{ at: [1560, 330], length: 110, angle: -25 }, { at: [330, 820], length: 80, angle: 30 }], amount: 0.6 + 0.6 * g.hit('snare', t) }],
    },
    {
      id: 'answer', from: bar(5), to: bar(6), mood: 'neon', back: glowWall({ colors: ['#16c8ff', '#ff2e93'], size: 0.6 }), subject: { ...body, height: 1000, at: [760, 1050], flip: true },
      camera: { push: 0.18 }, enter: 'flash', leave: 'dots',
      words: [{ text: '收到', at: [1120, 640], size: 260, face: 'Cc', move: 'slam', from: 0.05, out: 'drop', till: 1.7 }, { text: 'signal received', at: [1132, 720], size: 44, face: '3p4', move: 'step', from: 0.35, out: 'drop', till: 1.75 }],
    },
    {
      id: 'quiet', from: bar(6), to: bar(7), mood: 'void', back: null, subject: { ...face, height: 1400, at: [1010, 1420] }, camera: { push: 0.06 }, enter: 'develop', leave: 'black',
      words: [{ text: '天亮之前', at: [130, 900], size: 64, face: 'cckc', move: 'scatter', from: 0.4, out: 'burn', till: 1.7 }],
    },
    {
      id: 'end', from: bar(7), to: song.duration, mood: 'ember', back: smoke({ color: '#2a4fae', base: '#090c14' }), camera: { push: 0.1 }, enter: 'develop', leave: ['black', { dur: 0.6 }],
      words: [{ text: 'Night Signal', at: [960, 560], align: 'center', size: 92, face: '33g432w4g243', move: 'pop', from: 0.3 }, { text: '把这里换成你的片子', at: [960, 640], align: 'center', size: 34, face: 'c', tracking: 8, move: 'type', from: 0.8 }],
    },
  ]);
};
