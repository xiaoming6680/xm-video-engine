"""由参考画面反解机位：拿一件形状已知的东西当标尺，读出它上面几个点在每帧画面里的位置，联合求镜头在哪、朝哪、焦距多少。

适合静帧、动画、MG 这类没有纹理可跟的参考画面，点少也能解；实拍素材用 tools/camtrack.py（自动跟几百个特征点）。普通 Python 就能跑。

  python tools/blender/camfit.py points.json -o assets/blender/hall/ref_cam.json                                # 解
  python tools/blender/camfit.py points.json -o … --sheet out/qa/fit.jpg --images "refs/x/frames/#####.jpg"     # 再把线框叠回原画面核对
  可选：--lens 35    已知焦距（按 36 mm 宽的传感器），不再求
        --zoom      镜头里有变焦：每帧各有各的焦距（默认全程一个焦距）
        --tol 3     读点大概差几个像素（按读点那张图的尺寸）；--smooth 1  越大，速度变化越平缓

points.json：
  { "fps": 24,                    参考画面的帧率
    "start": 0,                   第 0 帧在歌曲第几秒（默认 0）
    "res": [1920, 1080],          读点的那张图的尺寸
    "world": { "a": [0, 0, 0], "b": [1.6, 0, 0], … },     标尺上的点：Blender 坐标（Z 向上），长度单位自己定，后面搭景就按它
    "frames": { "120": { "a": [512, 300], "b": [900, 310] }, "124": { … } },     帧号 → 点名 → 像素（左上为原点）
    "lines": [["a", "b"], …] }    核对时要连的线
  标尺会动、或点是一排重复的东西里的第几个时，那一帧直接写五个数：[像素 x, 像素 y, 世界 x, y, z]。

怎么读点：每帧 4 个以上最好 6 个，前后要错开（全在一个平面上、又几乎正对镜头时，焦距和远近分不开）；镜头转弯、变速的地方多取几帧，
匀速的地方隔几帧取一次。只看得到两三个点的帧也写上，靠前后帧撑住。解完看每帧误差：全都大，多半是标尺的比例不对；个别帧大，是那几个点读错了。

输出是 cam.json 的格式（60 fps、axes = blender，解过的帧之间用样条连起来），镜头表里直接用：
  cam = lib.cam_file('assets/blender/hall/ref_cam.json')        # build 外面读一次
  def at(S, t): return {'cam': {**cam(t), 'fstop': 2.8, 'focus': 4.0}, …}
"""
import argparse
import json
import re
import sys
from pathlib import Path

import cv2
import numpy as np
from scipy.interpolate import CubicSpline
from scipy.optimize import least_squares
from scipy.spatial.transform import Rotation, RotationSpline

sys.path.insert(0, str(Path(__file__).resolve().parent))
from cam_project import project  # noqa: E402

SENSOR = 36.0
CV = np.diag([1.0, -1.0, -1.0])  # OpenCV 的相机（y 向下、看 +z）→ Blender 的相机（y 向上、看 −z）


def load(path):
    """points.json → (设置, 帧号数组, 观测 [帧序号, 像素 x, y, 世界 x, y, z])。"""
    d = json.loads(Path(path).read_text(encoding="utf-8"))
    world, rows = d.get("world", {}), []
    names = sorted(d["frames"], key=int)
    for i, f in enumerate(names):
        for k, v in d["frames"][f].items():
            if len(v) not in (2, 5) or (len(v) == 2 and k not in world):
                raise SystemExit(f"第 {f} 帧的点 {k}：要写 [像素 x, 像素 y]，并在 world 里给出它的世界坐标；或者直接写五个数")
            rows.append([i, *v[:2], *(v[2:] if len(v) == 5 else world[k])])
    if len(names) < 1 or len(rows) < 4:
        raise SystemExit("点太少：至少要有一帧、四个点")
    return d, np.array([int(f) for f in names], float), np.array(rows, float)


def pixels(q, p, lf, obs, res):
    """每个观测按它那一帧的机位投到画面上：(像素, 深度)。q 世界 → 相机（OpenCV 的轴），p 机位，lf 焦距（像素）的对数。"""
    i = obs[:, 0].astype(int)
    v = Rotation.from_quat(q[i]).apply(obs[:, 3:] - p[i])
    z = np.maximum(v[:, 2], 1e-3 * (1 + np.abs(v[:, 2])))
    return np.array(res) / 2 + np.exp(lf[i])[:, None] * v[:, :2] / z[:, None], v[:, 2]


def pose(X, x, K):
    """一帧的机位初值（世界 → 相机）：几种 PnP 都试，取镜头前面、误差最小的。返回 (误差, 四元数, 位置)。"""
    best = None
    X, x = np.ascontiguousarray(X), np.ascontiguousarray(x)  # （OpenCV 不收切片出来的不连续数组）
    flat = np.linalg.matrix_rank(X - X.mean(0), tol=1e-6 * np.ptp(X)) < 3
    for flag in [cv2.SOLVEPNP_SQPNP] + ([] if flat or len(X) < 6 else [cv2.SOLVEPNP_EPNP]):
        ok, rv, tv, _ = cv2.solvePnPGeneric(X, x, K, None, flags=flag)
        for r, t in zip(rv, tv) if ok else ():
            r, t = cv2.solvePnPRefineLM(X, x, K, None, r, t) if len(X) > 3 else (r, t)
            R = cv2.Rodrigues(r)[0]
            c = X @ R.T + t.ravel()
            if (c[:, 2] <= 0).any():
                continue
            e = np.sqrt((((c[:, :2] / c[:, 2:]) * K[0, 0] + K[:2, 2] - x) ** 2).sum(1).mean())
            if best is None or e < best[0]:
                best = e, Rotation.from_matrix(R).as_quat(), -R.T @ t.ravel()
    return best


def first_guess(T, obs, res, focals):
    """挨个试焦距，每帧单独求位姿，取总误差最小的那个焦距；点不够的帧从前后帧插出来。"""
    best = None
    for f in focals:
        K = np.array([[f, 0, res[0] / 2], [0, f, res[1] / 2], [0, 0, 1.0]])
        got = {}
        for i in range(len(T)):
            o = obs[obs[:, 0] == i]
            r = pose(o[:, 3:], o[:, 1:3], K) if len(o) >= 4 else None
            if r:
                got[i] = r
        if got:
            cost = np.mean([min(r[0], 200.0) for r in got.values()]) + 50.0 * (1 - len(got) / max(1, sum((obs[:, 0] == i).sum() >= 4 for i in range(len(T)))))
            if best is None or cost < best[0]:
                best = cost, f, got
    if best is None:
        raise SystemExit("求不出初值：没有一帧有四个以上的点，或者点的世界坐标和画面对不上")
    _, f, got = best
    ks = sorted(got)
    q, p = np.array([got[k][1] for k in ks]), np.array([got[k][2] for k in ks])
    for k in range(1, len(q)):
        q[k] *= np.sign(q[k] @ q[k - 1]) or 1.0
    Q = np.stack([np.interp(T, T[ks], q[:, j]) for j in range(4)], 1)
    return Q / np.linalg.norm(Q, axis=1, keepdims=True), np.stack([np.interp(T, T[ks], p[:, j]) for j in range(3)], 1), np.full(len(T), np.log(f))


def solve(d, T, obs, lens=None, zoom=False, tol=3.0, smooth=1.0):
    """联合求全部帧。返回 (四元数, 位置, 焦距的对数, 每个观测的误差（像素）, 焦距的相对标准差)。"""
    res, n = d["res"], len(T)
    known = np.log(lens / SENSOR * res[0]) if lens else None
    focals = [np.exp(known)] if lens else np.geomspace(0.4, 8, 22) * res[0]
    q0, p0, l0 = first_guess(T, obs, res, focals)
    size = np.median(np.linalg.norm(obs[:, 3:] - p0[obs[:, 0].astype(int)], axis=1))  # 离标尺多远：位置按它算大小
    nl = 0 if lens else n if zoom else 1
    dt = np.diff(T) / d["fps"]

    def unpack(x):
        q = x[:4 * n].reshape(n, 4)
        lf = np.full(n, known) if lens else x[7 * n:] if zoom else np.full(n, x[-1])
        return q, x[4 * n:7 * n].reshape(n, 3) * size, lf

    def residual(x):
        q, p, lf = unpack(x)
        uv, z = pixels(q, p, lf, obs, res)
        out = [np.clip((uv - obs[:, 1:3]) / tol, -300, 300).ravel(), np.where(z <= 0, 100.0, 0.0), (np.linalg.norm(q, axis=1) - 1) * 100]
        if n > 2 and smooth > 0:  # 相邻两段的速度不能差太多：只看得到两三个点的帧靠它撑住
            for v, s in ((p / size, 0.08), (q, 0.05), (lf[:, None], 0.2)):  # 每秒走几倍的（到标尺的）距离、转多少、变焦几成
                out.append((np.diff(np.diff(v, axis=0) / dt[:, None], axis=0) * smooth / s).ravel())
        return np.concatenate(out)

    x = np.concatenate([q0.ravel(), (p0 / size).ravel(), l0[:nl]])
    x = least_squares(residual, x, loss="soft_l1", max_nfev=60).x
    s = least_squares(residual, x, loss="soft_l1", max_nfev=300, xtol=1e-12, ftol=1e-12)
    q, p, lf = unpack(s.x)
    e = np.linalg.norm(pixels(q, p, lf, obs, res)[0] - obs[:, 1:3], axis=1)
    spread = 0.0
    if nl:
        cov = np.linalg.pinv(s.jac.T @ s.jac) * max(1e-6, np.mean((e / tol) ** 2) / 2)
        spread = float(np.sqrt(np.diag(cov)[-nl:].max()))
    return q / np.linalg.norm(q, axis=1, keepdims=True), p, lf, e, spread


def camera_rows(d, T, q, p, lf, fps=60):
    """解过的帧之间用样条连起来，按 fps 取成 cam.json 的行。"""
    t = d.get("start", 0.0) + T / d["fps"]
    f = np.arange(int(np.ceil(t[0] * fps - 1e-6)), int(np.floor(t[-1] * fps + 1e-6)) + 1)
    if not len(f):
        f = np.array([round(t[0] * fps)])
    at = np.clip(f / fps, t[0], t[-1])
    R = Rotation.from_quat(q).inv() * Rotation.from_matrix(CV)  # 相机（Blender 的轴）→ 世界
    if len(T) == 1:
        P, L, Q = np.repeat(p, len(at), 0), np.repeat(lf, len(at)), Rotation.from_quat(np.repeat(R.as_quat(), len(at), 0))
    else:
        P, L, Q = CubicSpline(t, p)(at), CubicSpline(t, lf)(at), RotationSpline(t, R)(at)
    w, h = d["res"]
    return [{"f": int(k), "p": [round(float(v), 6) for v in P[i]], "q": [round(float(v), 7) for v in Q[i].as_quat()],
             "fov": round(float(np.degrees(2 * np.arctan(h / 2 / np.exp(L[i])))), 5), "lens": round(float(np.exp(L[i]) / w * SENSOR), 4)} for i, k in enumerate(f)]


def sheet(d, T, obs, rows, pattern, out, fps=60):
    """每个读过点的帧：黄圈是读的点，绿线、绿叉是按解出来的机位投回去的标尺；对得上就是解对了。"""
    by = {r["f"]: r for r in rows}
    names, tiles = sorted(d["frames"], key=int), []
    for i, f in enumerate(names):
        t = d.get("start", 0.0) + T[i] / d["fps"]
        row = by[min(by, key=lambda k: abs(k - t * fps))]
        im = None
        if pattern:
            p = re.sub("#+", lambda m: f.zfill(len(m.group())), pattern)
            im = cv2.imdecode(np.fromfile(p, np.uint8), cv2.IMREAD_COLOR) if Path(p).exists() else None
            if im is None:
                print(f"没有 {p}，这一帧画在黑底上")
        im = np.zeros((d["res"][1], d["res"][0], 3), np.uint8) if im is None else cv2.resize(im, tuple(d["res"]))
        world = {**d.get("world", {}), **{k: v[2:] for k, v in d["frames"][f].items() if len(v) == 5}}
        at = {k: project(row, d["res"], X) for k, X in world.items()}
        th = max(1, d["res"][0] // 960)
        for a, b in d.get("lines", []):
            if at.get(a) and at.get(b):
                cv2.line(im, *[tuple(int(np.clip(c, -9999, 9999)) for c in at[k][:2]) for k in (a, b)], (80, 255, 60), th, cv2.LINE_AA)
        for k, v in at.items():
            if v:
                cv2.drawMarker(im, tuple(int(np.clip(c, -9999, 9999)) for c in v[:2]), (80, 255, 60), cv2.MARKER_CROSS, 10 * th, th)
        for k, v in d["frames"][f].items():
            cv2.circle(im, (round(v[0]), round(v[1])), 7 * th, (0, 220, 255), th, cv2.LINE_AA)
            cv2.putText(im, k, (round(v[0]) + 9 * th, round(v[1]) - 5 * th), 0, 0.45 * th, (0, 220, 255), th, cv2.LINE_AA)
        cv2.putText(im, f, (12 * th, 24 * th), 0, 0.8 * th, (255, 255, 255), th, cv2.LINE_AA)
        tiles.append(cv2.resize(im, (960, round(960 * im.shape[0] / im.shape[1])), interpolation=cv2.INTER_AREA))
    tiles += [np.zeros_like(tiles[0])] * (len(tiles) % 2)
    big = np.vstack([np.hstack(tiles[i:i + 2]) for i in range(0, len(tiles), 2)])
    Path(out).parent.mkdir(parents=True, exist_ok=True)
    cv2.imencode(".jpg", big, [cv2.IMWRITE_JPEG_QUALITY, 90])[1].tofile(out)
    print(f"核对图：{out}")


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("points", help="points.json（格式见上）")
    ap.add_argument("-o", "--out", required=True, help="输出的机位 JSON（cam.json 的格式）")
    ap.add_argument("--lens", type=float, help="已知焦距（毫米，按 36 mm 宽的传感器），不再求")
    ap.add_argument("--zoom", action="store_true", help="有变焦：每帧各有各的焦距")
    ap.add_argument("--tol", type=float, default=3.0, help="读点大概差几个像素（默认 3）")
    ap.add_argument("--smooth", type=float, default=1.0, help="速度变化要多平缓（默认 1；0 = 各帧互不牵制）")
    ap.add_argument("--sheet", help="核对图存到哪")
    ap.add_argument("--images", help="核对图的底：原画面的路径，一串 # 是补零的帧号")
    a = ap.parse_args(argv)
    d, T, obs = load(a.points)
    q, p, lf, e, spread = solve(d, T, obs, a.lens, a.zoom, a.tol, a.smooth)
    for i, f in enumerate(T):
        k = e[obs[:, 0] == i]
        print(f"第 {f:.0f} 帧：机位 {np.round(p[i], 3).tolist()}，误差 中位 {np.median(k):.1f} 最大 {k.max():.1f} px（{len(k)} 个点）")
    mm = np.exp(lf) / d["res"][0] * SENSOR
    print(f"全部 {len(e)} 个点：误差中位 {np.median(e):.2f} px，九成在 {np.percentile(e, 90):.2f} px 以内；"
          f"焦距 {mm.min():.1f}" + (f"–{mm.max():.1f}" if a.zoom else "") + " mm" + (f"（±{spread * 100:.0f}%）" if not a.lens else ""))
    if spread > 0.1:
        print("焦距没定住：点差不多在一个平面上、或离镜头太远时，焦距和远近分不开。补几个前后错开的点，或用 --lens 给定")
    rows = camera_rows(d, T, q, p, lf)
    out = {"fps": 60, "first": rows[0]["f"], "axes": "blender", "sensor": SENSOR, "res": d["res"], "frames": rows}
    Path(a.out).parent.mkdir(parents=True, exist_ok=True)
    Path(a.out).write_text(json.dumps(out, separators=(",", ":")), encoding="utf-8")
    print(f"{a.out}：{len(rows)} 帧（{rows[0]['f']}–{rows[-1]['f']}，60 fps）")
    if a.sheet:
        sheet(d, T, obs, rows, a.images, a.sheet)


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    main()
