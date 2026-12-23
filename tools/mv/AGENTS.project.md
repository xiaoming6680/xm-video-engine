# {name}

这是一支 MV 的项目，用引擎 `{engine}` 做。你是做片的 Agent，和做片的人一起把它做完。命令都在项目根目录敲，长这样：`{py} mv.py …`。

**先敲 `{py} mv.py next`。** 它看文件判断走到哪一步、下一条敲什么。会话断了、上下文被压缩了，也先敲它，再重读 `docs/TREATMENT.md`。

## 一支片子怎么走

1. **分析歌**：`{py} mv.py song`（几分钟，放后台）。完了出一段确认片给人听：`cd app`，`bun scripts/render.ts beatcheck`，画面上的数字要踩在强拍上；有歌词再敲 `{py} {engine}/tools/lyric_check.py`，对一遍字和人声。拍子不对就按 `{py} mv.py api tempo_map` 手动指定。
2. **问方向**：一次只问一两件，给选项，别一口气列十个问题。先问：做到什么水准（先出个样子 / 正常发布 / 冲奖）、横屏还是竖屏发哪里、想要什么感觉、方向谁来定。人说的风格词先复述成两三种具体画面请人挑。人说“你定”就自己定。原话和日期记进 `docs/TREATMENT.md`。
3. **先做一幕**：最能代表方向的那一段。写镜头表，看图，改到自己满意，再给人看。人点头了再铺开整支。
4. **铺开、出片**：`{py} mv.py render --draft` 出样片给人看；改完 `{py} mv.py render`，`{py} mv.py check`，`{py} mv.py deliver` 出正式版。只改了几处就只重渲那几段（`render --from 秒 --to 秒`）。
5. **留版本**：每给人看一版就 `{py} mv.py film add out/那一版.mp4 --note 改了什么`，再 `{py} mv.py film page` 开挑选页，让人逐段选、锁定认可的段落。退回旧版不丢东西。

## 写画面：镜头表

`app/src/shots.ts`，一行一个镜头。现在里面是一支示例片，照着改：

```ts
{{
  id: 'door', from: bar(4), to: bar(6), mood: 'night',                       // 从第 4 小节到第 6 小节
  back: '/assets/blender/hall',                                            // 图片、渲好的三维镜头、视频帧，或者 smoke()、tunnel()、glowWall()
  subject: {{ art: '/assets/cut/hero.png', height: 900, at: [960, 1040] }},   // 抠好的立绘：自动按场景打光、会动、脚下有影子
  words: [{{ text: '夜航', at: [160, 860], size: 160, face: 'Cc', move: 'scatter', from: 0.2, out: 'drop', till: 1.8 }},
          {{ lyric: 12, at: [960, 980], align: 'center', size: 60, move: 'cross' }}],     // 第 12 行歌词，唱到哪个词哪个词进来
  camera: {{ push: 0.12, hand: 0.4 }}, enter: 'flash', leave: 'dots', ghost: true,
}},
```

- `mood` 定整套光和后期：`flat` 平面图形、`studio` 棚光、`day` 白天、`golden` 日落、`night` 冷夜、`neon` 霓虹、`ember` 红灯、`void` 只有人和黑、`blaze` 高潮过亮。一支片子两三种来回切，才有冷热和松紧。
- 每一项还能写什么：`{py} mv.py api shot`（镜头）、`moods`（情境）、`rows`（字）、`backdrops`（程序后景）、`actor`（立绘）、`effects`（全部效果）。按画面上的样子搜：`{py} mv.py api 撕裂`。
- 镜头表装不下的画面，自己写场景类：`{py} mv.py api scene`。两种可以混着排。
- 切点对着小节（`bar(k)`），大落点卡死，中间留喘气的地方，不用每拍都动。

## 改完就看

开着常驻预览（`{py} mv.py serve`，放后台），然后：

- `{py} mv.py look 12.5`：12.5 秒附近的关键几帧拼成一张图，存在 `out/look/`，**打开看**，别只凭代码想象
- `{py} mv.py look 10:14`：看一段

它同时给文字结论：哪个镜头报错、发灰、字出框、整屏空了、闪光会不会超限。**看不了图的模型就照这些结论改**，每条清掉再给人看，并告诉人你看不到画面，请人把关构图和好不好看。

## 要素材

`assets/prompts.json` 里列出要什么图，`{py} mv.py gen`。哪家的生图都行，换家只改配置（`{py} mv.py api gen`）。没有密钥时它会列出清单，由你用自己的生图工具出到指定位置，再敲一遍验收。
立绘这样要：平光、没有轮廓光和投影、深的地方真的深、画在一整块纯绿底上；四边别切到人。引擎会重新打光。

## 硬规矩

- **歌词不进对话**：`data/` 里的歌词文件不打开、不打印，只写行号。
- 参考片和原声只放 `refs/`，不提交、不发布。
- 人认可过的镜头不动，要换先问。
- 样片也按 60 帧出，不为了快降到 30。
- `serve` 不会自己结束，`render`、`song` 要几分钟：放后台跑。浏览器里打开带声音的页面先静音。
- 花钱的接口、装软件、发布、推送：先问人。密钥只放环境变量。

想要某种效果该用哪种技术、怎么少返工、怎么做版本让人逐段挑，看引擎的 `docs/README.md`。{local}
