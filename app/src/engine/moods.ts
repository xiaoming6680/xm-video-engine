// 情境：一个词定下一个镜头的光、空气和成像。镜头表（shot.ts）里写 mood: 'night'，人物的打光、后期、浮尘雾气就配好一套，
// 之后只改要改的那一项：{ mood: 'night', look: { bloom: 1.6 }, air: { dust: null }, light: { rims: [...] } }。
//
//   flat     什么都不加：平面图形、MG、海报，画成什么样就出什么样
//   studio   中性棚光：产品、讲解、界面，干净、有层次
//   day      白天的户外：天光偏冷、太阳偏暖，反差小
//   golden   日落前后：低角度的暖光从侧后方来，空气里有金色的雾
//   night    冷的夜：人压在暗处，靠轮廓光立住
//   neon     霓虹街：品红和青两边夹光，湿地面
//   ember    一屋子红灯：暗红、近黑
//   void     只有人和黑：背后什么都没有，靠边光勾出来
//   blaze    高潮：过亮、泛光很大，连着用就不亮了
//
// 数值从做过的片子里归纳来，是起点不是标准；一支片子通常两三种情境来回切，才有冷热和松紧。
// 自己写一个：const mine: Mood = { ...MOODS.night, light: { … } }，镜头里 mood: mine。
import type { ActorLight } from './actor';
import type { Look } from './develop';
import type { EffectList, V2 } from './effects';

/** 空气里有什么（effects.ts「空气」一节的参数，t 不用写）。写 null 是不要。 */
export interface Air {
  dust?: { amount?: number; color?: string; size?: number; drift?: V2; lit?: number } | null;
  mist?: { amount?: number; color?: string; from?: number; reach?: number; cover?: number; size?: number; drift?: V2 } | null;
  gobo?: { amount?: number; angle?: number; size?: number; dark?: string; bright?: string } | null;
  leak?: { amount?: number; colors?: readonly string[]; angle?: number; size?: number } | null;
  vignette?: { amount?: number; center?: V2; bottom?: number } | null;
  /** 别的效果，接在后面。 */
  more?: (t: number) => EffectList;
}

export interface Mood {
  light: ActorLight;
  look: Look;
  air: Air;
  /** 颗粒（post.grain）。 */
  grain: number;
  /** 画面跟着底鼓呼吸多少（0 = 不跟，1 = 标准：亮一点点、轮廓光涨一截）。 */
  pulse: number;
}

export type MoodName = 'flat' | 'studio' | 'day' | 'golden' | 'night' | 'neon' | 'ember' | 'void' | 'blaze';

const words = { halo: 0.8, prism: 1 };

export const MOODS: Record<MoodName, Mood> = {
  flat: { light: { ambient: { power: 1 }, back: 0, wrap: 0 }, look: {}, air: {}, grain: 0, pulse: 0 },
  studio: {
    light: { ambient: { color: '#e6ebf2', power: 0.55 }, back: 0.35, key: { from: [-0.8, -0.7], color: '#fff6ec', power: 0.8 }, rims: [{ from: [1, -0.5], color: '#ffffff', power: 0.8 }], floor: 0.85 },
    look: { bloom: 0.5, roll: 0.6, contrast: 0.12, film: 0.3, words: { halo: 0.25, prism: 0 } },
    air: { vignette: { amount: 0.16 } }, grain: 0.012, pulse: 0,
  },
  day: {
    light: { ambient: { color: '#d3e2f5', power: 0.62 }, back: 0.4, key: { from: [0.7, -0.8], color: '#fff0d8', power: 0.95 }, rims: [{ from: [0.8, -0.9], color: '#fff6e2', power: 1 }], floor: 0.9 },
    look: { bloom: 0.6, bloomColor: '#fff4e4', roll: 0.7, contrast: 0.12, black: 0.012, film: 0.6, words: { halo: 0.2, prism: 0.4 } },
    air: { vignette: { amount: 0.12 }, mist: { amount: 0.05, color: '#dfeaff', from: -90, reach: 0.5 } }, grain: 0.02, pulse: 0.3,
  },
  golden: {
    light: { ambient: { color: '#a98f9c', power: 0.42 }, back: 0.5, key: { from: [1, -0.25], color: '#ffb56b', power: 0.62 }, rims: [{ from: [1, -0.35], color: '#ffd19a', power: 2.3, width: 1.4 }, { from: [-0.8, -0.8], color: '#8fa4dc', power: 0.35 }], wrap: 1.4, floor: 0.7 },
    look: { bloom: 1.1, bloomColor: '#ffd3a1', roll: 1, contrast: 0.16, black: 0.018, film: 0.8, prism: 1.2, words },
    air: { dust: { amount: 0.9, color: '#ffd9a8', lit: 0.6 }, mist: { amount: 0.075, color: '#ff9d52', from: 0, reach: 0.6 }, vignette: { amount: 0.3, bottom: 0.15 } }, grain: 0.024, pulse: 0.5,
  },
  night: {
    light: { ambient: { color: '#8a97bd', power: 0.3 }, back: 0.5, rims: [{ from: [0.9, -0.6], color: '#dfe7ff', power: 2.1 }, { from: [-1, -0.2], color: '#6f8fe0', power: 0.8 }], floor: 0.45, saturation: 0.95, contrast: 1.08, eyes: { color: '#ffe2c4', power: 0.4 } },
    look: { bloom: 1, bloomColor: '#e6ecff', roll: 1, contrast: 0.22, black: 0.022, film: 1, prism: 1.6, words },
    air: { dust: { amount: 0.6, color: '#c6d2ff', lit: 0.4 }, mist: { amount: 0.012, color: '#8fa6e8', from: 90, reach: 0.45 }, vignette: { amount: 0.4, bottom: 0.4 } }, grain: 0.026, pulse: 0.8,
  },
  neon: {
    light: { ambient: { color: '#8a86b4', power: 0.28 }, back: 0.4, rims: [{ from: [1, -0.3], color: '#ff3fa4', power: 2.1, width: 1.3 }, { from: [-1, -0.3], color: '#29d6ff', power: 1.8, width: 1.3 }], floor: 0.55, contrast: 1.06, eyes: { color: '#ffd9f2', power: 0.5 } },
    look: { bloom: 1.4, roll: 1, contrast: 0.2, black: 0.018, film: 0.5, prism: 2.2, words: { halo: 1.1, prism: 1.4 } },
    air: { dust: { amount: 0.4, color: '#ffd0f0', lit: 0.5 }, mist: { amount: 0.01, color: '#7a4fff', from: 90, reach: 0.45 }, vignette: { amount: 0.35, bottom: 0.25 } }, grain: 0.026, pulse: 1,
  },
  ember: {
    light: { ambient: { color: '#b98c84', power: 0.32 }, back: 0.55, rims: [{ from: [0.8, -0.7], color: '#ffe3dc', power: 1.6 }, { from: [-1, 0.1], color: '#ff3a26', power: 1.2, width: 1.3 }], floor: 0.36, saturation: 0.92, contrast: 1.1, eyes: { color: '#ff5a4a', power: 0.6 } },
    look: { bloom: 1.1, bloomColor: '#ffaa9e', roll: 1, contrast: 0.22, black: 0.026, film: 0.9, prism: 1.8, words },
    air: { dust: { amount: 1.3, color: '#ffa89a', lit: 0.3 }, mist: { amount: 0.013, color: '#ff4a3a', from: 90, reach: 0.5 }, vignette: { amount: 0.45, bottom: 0.6 } }, grain: 0.028, pulse: 1,
  },
  void: {
    light: { ambient: { color: '#9aa0b0', power: 0.2 }, back: 0, rims: [{ from: [0.7, -0.9], color: '#ffffff', power: 2.1 }, { from: [-1, -0.4], color: '#b9c4e6', power: 1 }], wrap: 0, floor: 0.3, contrast: 1.12 },
    look: { bloom: 0.8, roll: 1, contrast: 0.24, black: 0.02, film: 0.8, prism: 1.4, words },
    air: { dust: { amount: 0.5, lit: 0.2 }, vignette: { amount: 0.5 } }, grain: 0.026, pulse: 1,
  },
  blaze: {
    light: { ambient: { color: '#d8ccd4', power: 0.55 }, back: 0.6, rims: [{ from: [0.8, -0.7], color: '#ffffff', power: 2.8, width: 1.5 }, { from: [-1, -0.3], color: '#ffc7c0', power: 1.8, width: 1.4 }], wrap: 1.6, floor: 0.75, eyes: { color: '#ffffff', power: 0.8 } },
    look: { exposure: 1.12, bloom: 1.8, bloomColor: '#ffe6de', roll: 1, contrast: 0.2, black: 0.026, film: 0.7, prism: 3.2, words: { halo: 1.2, prism: 1.6 } },
    air: { dust: { amount: 0.8, lit: 0.4 }, leak: { amount: 0.35, angle: -30 }, vignette: { amount: 0.22 } }, grain: 0.022, pulse: 1.4,
  },
};

const over = <T extends object>(a: T, b: Partial<T> | undefined): T => ({ ...a, ...b });

/** 情境加上这个镜头自己改的几项（一项一项地盖）。 */
export function mixMood(m: MoodName | Mood | undefined, o: { light?: Partial<ActorLight>; look?: Look; air?: Air; grain?: number; pulse?: number } = {}): Mood {
  const base = typeof m === 'object' ? m : MOODS[m ?? 'flat'];
  if (!base) throw new Error(`没有叫「${String(m)}」的情境。现成的有：${Object.keys(MOODS).join('、')}`);
  const air: Air = { ...base.air };
  for (const [k, v] of Object.entries(o.air ?? {}) as [keyof Air, never][]) (air as Record<string, unknown>)[k] = v && typeof v === 'object' ? { ...(air[k] as object | undefined), ...(v as object) } : v;
  return { light: over(base.light, o.light), look: { ...base.look, ...o.look, words: { ...base.look.words, ...o.look?.words } }, air, grain: o.grain ?? base.grain, pulse: o.pulse ?? base.pulse };
}

/** 空气 → 效果列表。t 是秒。 */
export function airEffects(a: Air, t: number): EffectList {
  return [
    a.gobo && { type: 'gobo', t, ...a.gobo },
    a.mist && { type: 'mist', t, ...a.mist },
    a.leak && { type: 'lightLeak', evolution: t, ...a.leak },
    a.dust && { type: 'dust', t, ...a.dust },
    a.vignette && { type: 'vignette', ...a.vignette },
    ...(a.more?.(t) ?? []),
  ];
}
