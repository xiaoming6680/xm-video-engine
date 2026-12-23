"""总命令 mv.py 的测试：看进度判断得对不对、查用法找不找得到、写给 Agent 的入口是不是齐的。

  python -m unittest tools/test_mv.py
"""
import contextlib
import io
import json
import os
import re
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

TOOLS = Path(__file__).resolve().parent
ENGINE = TOOLS.parent
sys.path.insert(0, str(TOOLS))
from filmkit import song  # noqa: E402
from mv import api, commands, doctor, entry, project  # noqa: E402


def out(f, *a):
    """返回 (返回值, 打印的字)。"""
    s = io.StringIO()
    with contextlib.redirect_stdout(s):
        r = f(*a)
    return r, s.getvalue()


class Next(unittest.TestCase):
    """一步步往下做，每一步 next 说的都是该做的那件事。"""

    def setUp(self):
        t = tempfile.TemporaryDirectory(prefix="片!")
        self.addCleanup(t.cleanup)
        self.root = Path(t.name)
        (self.root / "app/src").mkdir(parents=True)
        for rel in ("app/src/timeline.ts", "app/src/shots.ts", "docs/TREATMENT模板.md"):
            dst = self.root / rel.replace("TREATMENT模板", "TREATMENT")
            dst.parent.mkdir(parents=True, exist_ok=True)
            dst.write_bytes((ENGINE / rel).read_bytes())

    def write(self, rel: str, text: str = "x", age: float = 0):
        p = self.root / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(text, encoding="utf-8")
        os.utime(p, (time.time() - age,) * 2)

    def step(self) -> str:
        code, text = out(project.run, self.root, "py")
        self.assertEqual(code, 0)
        return re.search(r"下一步(?:（(.+?)）)?：", text).group(1) or "完"

    def test_walk(self):
        self.assertEqual(self.step(), "歌")
        self.write("audio/a.flac")
        self.assertEqual(self.step(), "分析歌")
        self.write("data/audio.json", "{坏的")
        self.assertEqual(self.step(), "分析歌")
        self.write("data/audio.json", '{"bpm": 120, "duration": 90, "sections": []}')
        self.assertEqual(self.step(), "听歌确认")
        self.write("data/listen.json", json.dumps({"stamp": song.stamp({"bpm": 120, "sections": []})}))
        self.assertEqual(self.step(), "方向")
        self.write("docs/TREATMENT.md", "# 片\n\n要冷一点")
        self.assertEqual(self.step(), "镜头表")
        self.write("app/src/shots.ts", "// 自己的镜头")
        self.assertEqual(self.step(), "看图")
        self.write("out/look/a.jpg")
        self.assertEqual(self.step(), "一幕的样片")
        long = {"一幕.mp4": 6, "v1.mp4": 90, "v2.mp4": 90}
        with mock.patch.object(project, "seconds", lambda p: long[p.name]):
            self.write("out/一幕.mp4", age=30)
            self.assertEqual(self.step(), "整支样片")       # 只有几秒，不算整支
            self.write("out/v1.mp4", age=20)
            self.assertEqual(self.step(), "审片")
            film = {"segments": [{"id": "s01"}, {"id": "s02"}], "picks": {"s01": {"pick": "v1", "locked": True}}}
            self.write("film/film.json", json.dumps(film))
            self.assertEqual(self.step(), "审片")
            self.assertIn("1 / 2 段", out(project.run, self.root, "py")[1])
            self.write("film/film.json", json.dumps(film | {"picks": {k: {"pick": "v1", "locked": True} for k in ("s01", "s02")}}))
            self.assertEqual(self.step(), "自检")
            self.write("out/qa/自检.md", age=10)
            self.assertEqual(self.step(), "正式版")
            self.write("out/v1_正式版.mp4", age=5)
            self.assertEqual(self.step(), "完")
            self.write("out/v2.mp4")                       # 又出了一版，旧的自检和正式版不算数
            self.assertEqual(self.step(), "自检")

    def test_new_analysis_asks_again(self):
        """重新分析过，之前的确认不算数。渲过确认片也算听过。"""
        self.write("audio/a.flac")
        self.write("data/audio.json", '{"bpm": 121, "duration": 90, "sections": []}', age=20)
        self.write("data/listen.json", json.dumps({"stamp": song.stamp({"bpm": 120, "sections": []})}))
        self.assertEqual(self.step(), "听歌确认")
        self.write("out/check/beatcheck.mp4")
        self.assertEqual(self.step(), "方向")

    def test_flow_for_people(self):
        """流程表：六步都在，指着正在做的那步；没建项目也能贴。"""
        code, text = out(project.flow, self.root, "py")
        self.assertEqual(code, 0)
        table = text.split("----\n（给 Agent")[0]
        for name, *_ in project.STAGES:
            self.assertIn(f"**{name}**", table)
        self.assertIn("| ▶ | **听歌**", table)
        self.assertNotRegex(table.replace("|---", ""), r"mv\.py|\.ts|\.json|--")       # 给人看的部分不出现命令和文件名
        self.assertIn("| ▶ | **听歌**", out(project.flow, self.root / "空", "py")[1])
        self.assertEqual(project.bar(2).count("✓"), 2)
        self.assertNotIn("▶", project.bar(6))

    def test_example_counts_as_untouched_with_other_line_ends(self):
        p = self.root / "app/src/shots.ts"
        p.write_bytes(p.read_bytes().replace(b"\r\n", b"\n").replace(b"\n", b"\r\n"))
        self.assertTrue(project.same(p, ENGINE / "app/src/shots.ts"))

    def test_outside_a_project(self):
        code, text = out(project.run, self.root / "app", "py")
        self.assertEqual(code, 1)
        self.assertIn("new", text)

    def test_root_is_found_from_a_subfolder(self):
        self.assertEqual(commands.find_root(self.root / "app/src"), self.root)


class Api(unittest.TestCase):
    def test_list_word_and_module(self):
        code, text = out(api.run, ENGINE, None, "py")
        self.assertEqual(code, 0)
        for name in ("shot", "moods", "rows", "actor", "effects", "gen", "master_audio"):
            self.assertRegex(text, rf"(?m)^  {name} ")
        self.assertIn("mood", out(api.run, ENGINE, "shot", "py")[1])
        self.assertEqual(out(api.run, ENGINE, "雾", "py")[0], 0)
        self.assertEqual(out(api.run, ENGINE, "没有这种东西", "py")[0], 1)

    def test_every_module_named_in_the_guides_exists(self):
        """AGENTS.md 里让人敲的 api 模块名、mv.py 命令都真有。"""
        mods = api.modules(ENGINE)
        for text in [(ENGINE / "AGENTS.md").read_text(encoding="utf-8"), entry.files("片", ENGINE, "python")["AGENTS.md"]]:
            for cmd, word in re.findall(r"mv\.py (\w+)(?: ([\w]+))?", text):
                self.assertIn(cmd, commands.COMMANDS)
                if cmd == "api" and word and word.isascii():
                    self.assertIn(word, mods)


class Forward(unittest.TestCase):
    """转给 app/ 里的脚本：相对路径按敲命令的地方算；歌没分析先拦下来。"""

    def test_out_is_relative_to_where_you_are(self):
        with tempfile.TemporaryDirectory(prefix="片!") as t:
            root = Path(t).resolve()
            for rel in ("app/scripts/render.ts", "app/src/timeline.ts", "app/node_modules/x"):
                (root / rel).parent.mkdir(parents=True, exist_ok=True)
                (root / rel).write_text("", encoding="utf-8")
            old, ran = Path.cwd(), []
            os.chdir(root)
            self.addCleanup(os.chdir, old)
            try:
                with mock.patch.object(commands, "sh", lambda cmd, cwd, **k: ran.append([str(c) for c in cmd]) or 0):
                    self.assertEqual(out(commands.Mv().render, ["--out", "out/v1.mp4"])[0], 2)      # 歌还没分析
                    (root / "data").mkdir()
                    (root / "data/audio.json").write_text("{}", encoding="utf-8")
                    self.assertEqual(out(commands.Mv().render, ["--out", "out/v1.mp4"])[0], 0)
            finally:
                os.chdir(old)
            self.assertEqual(len(ran), 1)
            self.assertEqual(ran[0][ran[0].index("--out") + 1], str(root / "out/v1.mp4"))


class Entry(unittest.TestCase):
    """各家 Agent 的入口。"""

    def test_size_and_pointers(self):
        files = entry.files("片", ENGINE, "py -3.99")
        self.assertNotIn("{", re.sub(r"```.*?```", "", files["AGENTS.md"], flags=re.S))      # 占位都填上了
        self.assertEqual(files["CLAUDE.md"].strip(), "@AGENTS.md")
        for text in (files["AGENTS.md"], (ENGINE / "AGENTS.md").read_text(encoding="utf-8")):
            self.assertLess(len(text.encode()), 24 * 1024)                                    # 有的 Agent 只读前 24 KiB
        self.assertEqual((ENGINE / "CLAUDE.md").read_text(encoding="utf-8").strip().splitlines()[0], "@AGENTS.md")

    def test_skill_copies_match(self):
        a, b = ENGINE / ".agents/skills", ENGINE / ".claude/skills"
        names = sorted(p.relative_to(a).as_posix() for p in a.rglob("*") if p.is_file())
        self.assertEqual(names, sorted(p.relative_to(b).as_posix() for p in b.rglob("*") if p.is_file()))
        for n in names:
            self.assertTrue(project.same(a / n, b / n), n)
        for d in a.iterdir():
            head = (d / "SKILL.md").read_text(encoding="utf-8")
            self.assertRegex(head, rf"\A---\nname: {d.name}\n")

    def test_shim_reaches_the_engine(self):
        with tempfile.TemporaryDirectory(prefix="片!") as t:
            p = Path(t) / "mv.py"
            p.write_text(entry.files("片", ENGINE, "py")["mv.py"], encoding="utf-8")
            r = subprocess.run([sys.executable, p, "没有的命令"], cwd=t, capture_output=True, text=True, encoding="utf-8", timeout=60)
            self.assertEqual((r.returncode, "没有「没有的命令」" in r.stdout), (2, True), r.stderr)


class Doctor(unittest.TestCase):
    def test_missing_is_reported_with_how_to_install(self):
        with mock.patch.object(doctor, "missing", lambda mods: ["numpy"] if "numpy" in mods else []), mock.patch.object(doctor, "browser", lambda: None):
            items = {i.name: i for i in doctor.survey(cn=True)}
        core = items["Python 包：看片、检查、抠图"]
        self.assertFalse(core.ok)
        self.assertIn(doctor.PIP_CN, core.fix)
        self.assertFalse(items["Edge 或 Chrome"].ok)
        self.assertFalse(out(doctor.report, list(items.values()))[0])


if __name__ == "__main__":
    unittest.main()
