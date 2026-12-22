# 引擎数据：项目根目录、拍、小节、歌词行的时间，歌曲时间 ↔ 帧号。不用 bpy。
import json
import math
import os

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # tools/blender/


def find_root(arg=None):
    """项目根目录：参数 > 当前目录（有 data/audio.json）> 这个文件往上两级（tools/blender/ 所在的仓库）。"""
    if arg:
        return os.path.abspath(arg)
    if os.path.exists(os.path.join(os.getcwd(), 'data', 'audio.json')):
        return os.getcwd()
    base = os.path.dirname(os.path.dirname(HERE))
    print(f"[lib] 当前目录没有 data/audio.json，用 {base} 当项目根目录（读写都在那里）；"
          f"不对就在项目根目录运行，或传项目路径", flush=True)
    return base


_ROOT = None


def project_root():
    """项目根目录；没用 set_root 指定过，第一次问的时候再找（lib.ROOT 也是它）。"""
    return _ROOT or set_root(None)


def set_root(path):
    global _ROOT
    _ROOT = find_root(path)
    return _ROOT


class Project:
    """读项目的 data/audio.json（beats、downbeats、sections、bpm）、data/events.json、data/lyrics.json（只用时间）。"""

    def __init__(self, root=None):
        self.root = find_root(root) if root else project_root()
        self.audio = self._json('data', 'audio.json') or {}
        self.beats = self.audio.get('beats', [])
        self.downbeats = self.audio.get('downbeats', [])
        self.sections = self.audio.get('sections', [])
        self.bpm = self.audio.get('bpm', 120.0)
        self.duration = self.audio.get('duration', 0.0)
        self.events_ = (self._json('data', 'events.json') or {}).get('events', [])
        self.lines = (self._json('data', 'lyrics.json') or {}).get('lines', [])

    def _json(self, *p):
        path = os.path.join(self.root, *p)
        if not os.path.exists(path):
            return None
        with open(path, encoding='utf-8') as fh:
            return json.load(fh)

    def path(self, *p):
        return os.path.join(self.root, *p)

    def beat(self, i):
        """第 i 拍的时间（超出分析范围按 bpm 外推）。"""
        b = self.beats
        if 0 <= i < len(b):
            return b[i]
        sp = 60.0 / self.bpm
        return (b[-1] + (i - len(b) + 1) * sp) if b and i >= 0 else i * sp

    def bar(self, k):
        """第 k 小节（强拍）的时间。"""
        d = self.downbeats
        if 0 <= k < len(d):
            return d[k]
        sp = 240.0 / self.bpm
        return (d[-1] + (k - len(d) + 1) * sp) if d and k >= 0 else k * sp

    def beats_in(self, t0, t1):
        return [b for b in self.beats if t0 <= b < t1]

    def nearest_beat(self, t):
        return min(self.beats, key=lambda b: abs(b - t)) if self.beats else t

    def events(self, kind, t0=-1e9, t1=1e9):
        """声音事件（kick / snare / hat / vocal …）在 [t0, t1) 里的时间。"""
        return [e['t'] for e in self.events_ if e.get('type') == kind and t0 <= e['t'] < t1]

    def line(self, i):
        """第 i 行歌词的 (开始, 结束)；只取时间，不碰歌词原文。"""
        ln = self.lines[i]
        return ln['start'], ln['end']

    def section(self, name):
        s = next(x for x in self.sections if x.get('name') == name)
        return s['start'], s['end']


def frame_of(t, fps=60):
    """歌曲时间 → 帧号（四舍五入：第 n 帧在 n / fps 秒，和引擎导出一致）。"""
    return int(math.floor(t * fps + 0.5))


def time_of(f, fps=60):
    return f / fps
