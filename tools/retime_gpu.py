"""光流变速（GPU 版）：和 tools/retime.py 同一个做法、同样的参数，需要 PyTorch；装了 CUDA 版时比 retime.py 快一个数量级。

  python tools/retime_gpu.py assets/footage/raw_k1 --name k1 --curve 0:1.25,1.7:1.6,1.88:0.2 --duration 3.75 [--blur 0.5 --samples 4]

和 retime.py 的区别：
  1. retime.py 在两帧都被判成遮挡时，混合权重接近 0，除出来是黑的——画面上出现大块黑斑。这里给权重加了一个底数，
     遮挡处退回普通的两帧混合
  2. 光流在半分辨率的灰度图上算（DIS），放大回原尺寸；扭曲、混合、运动模糊都在显卡上（PyTorch），快一个数量级
  3. 读写图片用 imdecode / imencode，路径里有中文也能用
做法照旧：相邻两帧求前后两个方向的光流，中间时刻按线性运动近似（Super SloMo 的近似），各自反向取样，按前后一致性给遮挡处降权。
"""
import argparse
import json
import sys
from pathlib import Path

import cv2
import numpy as np
import torch
import torch.nn.functional as Fn

DEV = "cuda" if torch.cuda.is_available() else "cpu"
PRESETS = {"ultrafast": cv2.DISOPTICAL_FLOW_PRESET_ULTRAFAST, "fast": cv2.DISOPTICAL_FLOW_PRESET_FAST, "medium": cv2.DISOPTICAL_FLOW_PRESET_MEDIUM}


def load_meta(d: Path) -> dict:
    return json.loads((d / "meta.json").read_text(encoding="utf-8"))


class Source:
    def __init__(self, d: Path, preset: str, flow_scale: float):
        self.meta = load_meta(d)
        n = self.meta["pattern"].count("#")
        ext = self.meta["pattern"].split(".")[-1]
        self.paths = [d / f"{i:0{n}d}.{ext}" for i in range(self.meta["first"], self.meta["last"] + 1)]
        self.fps = float(self.meta["fps"])
        self.dis = cv2.DISOpticalFlow_create(PRESETS[preset])
        self.fs = flow_scale
        self.imgs: dict = {}
        self.grays: dict = {}
        self.flows: dict = {}
        im = self.img(0)
        _, _, self.H, self.W = im.shape
        ys, xs = torch.meshgrid(torch.arange(self.H, device=DEV, dtype=torch.float32), torch.arange(self.W, device=DEV, dtype=torch.float32), indexing="ij")
        self.base = torch.stack([xs, ys], 0)[None]          # 1×2×H×W，像素坐标

    def _read(self, i):
        p = self.paths[min(len(self.paths) - 1, max(0, i))]
        im = cv2.imdecode(np.fromfile(str(p), np.uint8), cv2.IMREAD_COLOR)
        if im is None:
            sys.exit(f"读不了 {p}")
        return im

    def _cache(self, d, k, v, cap=6):
        if len(d) >= cap:
            d.pop(next(iter(d)))
        d[k] = v
        return v

    def img(self, i):
        if i not in self.imgs:
            im = self._read(i)
            self._cache(self.imgs, i, torch.from_numpy(im).to(DEV).permute(2, 0, 1)[None].float())
            g = cv2.cvtColor(im, cv2.COLOR_BGR2GRAY)
            self._cache(self.grays, i, cv2.resize(g, None, fx=self.fs, fy=self.fs, interpolation=cv2.INTER_AREA))
        return self.imgs[i]

    def gray(self, i):
        self.img(i)
        return self.grays[i]

    def flow(self, i, j):
        k = (i, j)
        if k not in self.flows:
            f = self.dis.calc(self.gray(i), self.gray(j), None)
            t = torch.from_numpy(f).to(DEV).permute(2, 0, 1)[None]
            t = Fn.interpolate(t, size=(self.H, self.W), mode="bilinear", align_corners=False) / self.fs
            self._cache(self.flows, k, t, cap=8)
        return self.flows[k]

    def warp(self, x, f):
        g = self.base + f
        gx = g[:, 0] / (self.W - 1) * 2 - 1
        gy = g[:, 1] / (self.H - 1) * 2 - 1
        return Fn.grid_sample(x, torch.stack([gx, gy], -1), mode="bilinear", padding_mode="border", align_corners=True)

    def at(self, s: float):
        n = len(self.paths)
        x = min(n - 1, max(0.0, s * self.fps))
        i = int(np.floor(x))
        u = x - i
        if u < 1e-3 or i >= n - 1:
            return self.img(i)
        if u > 1 - 1e-3:
            return self.img(i + 1)
        I0, I1 = self.img(i), self.img(i + 1)
        F01, F10 = self.flow(i, i + 1), self.flow(i + 1, i)
        Ft0 = -(1 - u) * u * F01 + u * u * F10
        Ft1 = (1 - u) ** 2 * F01 - u * (1 - u) * F10
        e0 = torch.linalg.vector_norm(F01 + self.warp(F10, F01), dim=1, keepdim=True)
        e1 = torch.linalg.vector_norm(F10 + self.warp(F01, F10), dim=1, keepdim=True)
        v0 = torch.exp(-self.warp(e0, Ft0) / 2.0)
        v1 = torch.exp(-self.warp(e1, Ft1) / 2.0)
        w0, w1 = self.warp(I0, Ft0), self.warp(I1, Ft1)
        a, b = (1 - u) * v0, u * v1
        eps = 0.02                                          # 两边都被判成遮挡时退回普通混合（引擎版这里会出黑斑）
        return (a * w0 + b * w1 + eps * ((1 - u) * w0 + u * w1)) / (a + b + eps)


def keys_arg(s):
    return sorted((float(a), float(b)) for a, b in (kv.split(":") for kv in s.split(",")))


def interp(keys, x):
    if x <= keys[0][0]:
        return keys[0][1]
    for (x0, y0), (x1, y1) in zip(keys, keys[1:]):
        if x <= x1:
            return y0 + (y1 - y0) * (x - x0) / max(x1 - x0, 1e-9)
    return keys[-1][1]


def main():
    ap = argparse.ArgumentParser(description="光流变速（GPU 版，见文件开头）")
    ap.add_argument("dir")
    ap.add_argument("--name", required=True)
    ap.add_argument("--speed", type=float)
    ap.add_argument("--fps", type=float)
    ap.add_argument("--curve")
    ap.add_argument("--duration", type=float)
    ap.add_argument("--blur", type=float, default=0.0)
    ap.add_argument("--samples", type=int, default=4)
    ap.add_argument("--preset", choices=list(PRESETS), default="medium")
    ap.add_argument("--flow-scale", type=float, default=0.5)
    a = ap.parse_args()
    d = Path(a.dir)
    src = Source(d, a.preset, a.flow_scale)
    fps_out = a.fps or src.fps
    src_len = (len(src.paths) - 1) / src.fps
    if a.curve:
        ck = keys_arg(a.curve)
        dt, ts, ss = 1 / (fps_out * 8), [0.0], [0.0]
        while ss[-1] < src_len and (a.duration is None or ts[-1] < a.duration):
            ss.append(ss[-1] + interp(ck, ts[-1]) * dt)
            ts.append(ts[-1] + dt)
        T, S = np.array(ts), np.array(ss)
        s_of = lambda t: float(np.interp(t, T, S))  # noqa: E731
        dur = a.duration or float(T[-1])
    else:
        k = a.speed or 1.0
        s_of = lambda t: t * k  # noqa: E731
        dur = a.duration or src_len / k
    n_out = int(np.floor(dur * fps_out + 1e-6)) + 1
    out = d.parent / a.name
    out.mkdir(parents=True, exist_ok=True)
    for old in out.glob("*.jpg"):
        old.unlink()
    with torch.no_grad():
        for j in range(n_out):
            t = j / fps_out
            if a.blur > 0:
                span = a.blur / fps_out
                acc = None
                for q in range(a.samples):
                    tt = t + span * ((q + 0.5) / a.samples - 0.5)
                    f = src.at(min(src_len, max(0.0, s_of(tt))))
                    acc = f.clone() if acc is None else acc + f
                frame = acc / a.samples
            else:
                frame = src.at(min(src_len, max(0.0, s_of(t))))
            img = frame[0].permute(1, 2, 0).add(0.5).clamp(0, 255).byte().cpu().numpy()
            ok, buf = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, 95])
            buf.tofile(str(out / f"{j + 1:05d}.jpg"))
    meta = {**src.meta, "fps": fps_out, "first": 1, "last": n_out, "duration": n_out / fps_out, "source": f"retime_gpu of {d.name}"}
    (out / "meta.json").write_text(json.dumps(meta, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"写好 {out}：{n_out} 帧")


if __name__ == "__main__":
    main()
