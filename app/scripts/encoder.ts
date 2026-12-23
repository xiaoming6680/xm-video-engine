// 编码器：默认 libx264（成片），--enc 换显卡的（nvenc、amf、qsv），草稿快一些。
// 装的 ffmpeg 里有、不等于这台电脑用得了（驱动旧、没有那种显卡），所以先真的编一小段试试，不行就退回 libx264 并说一声。
// 色彩标签（BT.709）在 video.ts 的滤镜里打，换哪个编码器都一样。

export type Encoder = 'x264' | 'nvenc' | 'amf' | 'qsv';
export const ENC_CHOICES = ['auto', 'x264', 'nvenc', 'amf', 'qsv'] as const;
export type EncChoice = (typeof ENC_CHOICES)[number];
const CODEC: Record<Encoder, string> = { x264: 'libx264', nvenc: 'h264_nvenc', amf: 'h264_amf', qsv: 'h264_qsv' };

export function parseEnc(text: string): EncChoice {
  if (!(ENC_CHOICES as readonly string[]).includes(text)) throw new Error(`--enc 后面写 ${ENC_CHOICES.join('、')} 里的一个，写的是「${text}」`);
  return text as EncChoice;
}

/**
 * 从 -c:v 到像素格式的参数。crf：和 x264 的刻度差不多，显卡编码器用它当恒定质量的值。
 * 每秒一个关键帧（-g）：审片页直接放原片就能随手拖，不用另外转一份预览；默认的 250 帧要等四秒才有一个。
 */
export function encodeArgs(e: Encoder, o: { crf: string; preset?: string; x264: string; quick: boolean; fps: number }): string[] {
  const q = o.crf, g = ['-g', String(Math.round(o.fps))];
  switch (e) {
    case 'x264': return ['-c:v', 'libx264', '-preset', o.preset ?? (o.quick ? 'veryfast' : 'slow'), '-crf', q, ...g, '-pix_fmt', 'yuv420p', ...(o.quick ? [] : ['-tune', 'grain']), '-x264-params', o.x264];
    // （-b:v 0：只按质量走，不设码率上限）
    case 'nvenc': return ['-c:v', 'h264_nvenc', '-preset', o.quick ? 'p4' : 'p7', '-tune', 'hq', '-rc', 'vbr', '-cq', q, '-b:v', '0', '-spatial-aq', '1', '-temporal-aq', '1', ...g, '-pix_fmt', 'yuv420p'];
    case 'amf': return ['-c:v', 'h264_amf', '-quality', o.quick ? 'speed' : 'quality', '-rc', 'cqp', '-qp_i', q, '-qp_p', q, '-qp_b', q, ...g, '-pix_fmt', 'yuv420p'];
    case 'qsv': return ['-c:v', 'h264_qsv', '-preset', o.quick ? 'veryfast' : 'veryslow', '-global_quality', q, '-look_ahead', '0', ...g, '-pix_fmt', 'nv12'];
  }
}

/** 真的编几帧这个尺寸的画面，成了返回 null，不成返回 ffmpeg 说的第一句原因。 */
async function tryEncoder(ffmpeg: string, e: Encoder, size: readonly [number, number]): Promise<string | null> {
  const p = Bun.spawn([ffmpeg, '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', `testsrc2=s=${size[0]}x${size[1]}:r=60:d=0.2`, ...encodeArgs(e, { crf: '20', x264: '', quick: true, fps: 60 }), '-f', 'null', '-'], { stdin: 'ignore', stdout: 'ignore', stderr: 'pipe' });
  const timer = setTimeout(() => p.kill(), 20000); // 驱动坏了会一直挂着
  const [said] = await Promise.all([new Response(p.stderr).text(), p.exited]);
  clearTimeout(timer);
  return p.exitCode === 0 ? null : said.trim().split('\n')[0]?.replace(/^\[[^\]]*\]\s*/, '') || `退出码 ${p.exitCode}`;
}

/** 按 --enc 选编码器；用不了就退回 libx264，`say` 说一声。 */
export async function pickEncoder(ffmpeg: string, choice: EncChoice, size: readonly [number, number], say: (m: string) => void): Promise<Encoder> {
  if (choice === 'x264') return 'x264';
  const why: string[] = [];
  for (const e of choice === 'auto' ? (['nvenc', 'qsv', 'amf'] as const) : [choice]) {
    const bad = await tryEncoder(ffmpeg, e, size);
    if (bad === null) { say(`编码：${CODEC[e]}（显卡）。同一个 --crf 比 libx264 的文件大、细节略少，成片用默认的 x264`); return e; }
    why.push(`${CODEC[e]}：${bad}`);
  }
  say(`显卡编码用不了，改用 libx264（${why.join('；')}）`);
  return 'x264';
}
