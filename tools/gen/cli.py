"""tools/gen.py 的命令行：挑厂商、排先后、并发地出、最后报告。退出码：0 都齐了，1 有没出成的，3 有几张在等 Agent 自己出。"""
import argparse
import difflib
import json
import os
import re
import shlex
import shutil
import sys
import threading
import time
import traceback
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
from datetime import datetime
from pathlib import Path

from . import adapters, config, image, net, spec
from .adapters import Job
from .config import Provider
from .net import GenError
from .spec import Item

SAY = threading.Lock()


def say(text: str = "") -> None:
    with SAY:
        print(net.clean(text), flush=True)


def slug(name: str) -> str:
    """名字当文件名用：斜杠、冒号这些换掉。"""
    return re.sub(r"[^\w.-]+", "_", name).strip(".") or "_"


class Run:
    def __init__(self, root: Path, file: Path, work: Path, items: dict[str, Item]):
        self.root, self.file, self.work, self.items = root, file, work, items
        self.state: dict[str, str] = {}                  # 名字 → ok、fail、wait（交给 Agent 出）、later（要等 Agent 出的那张）
        self.why: dict[str, GenError] = {}
        self.dead: dict[str, GenError] = {}              # 哪家没额度、密钥不对：后面的不再白试

    # ------------------------------------------------------------ 出一张
    def job(self, it: Item) -> Job:
        f = self.work / f"{slug(it.name)}.log"

        def log(line: str) -> None:
            with open(f, "a", encoding="utf-8") as h:
                h.write(f"{datetime.now():%H:%M:%S} {net.clean(line)}\n")
        return Job(self.root, self.work, slug(it.name), log)

    def raw(self, it: Item) -> Path:
        return self.work / "raw" / f"{slug(it.name)}.png"

    def half(self, it: Item) -> Path | None:
        """上次出好了、只差抠底的那张原图。"""
        f = self.raw(it).with_name(self.raw(it).stem + ".todo.png")
        return f if it.transparent and not it.bad and f.exists() and not it.path.exists() else None

    def make(self, it: Item, p: Provider | None) -> None:
        t0, job = time.time(), self.job(it)
        (self.work / f"{job.slug}.log").write_text("", encoding="utf-8")
        try:
            if self.half(it):
                got = self.half(it)
            else:
                if p.name in self.dead:
                    raise GenError(self.dead[p.name].kind, f"{p.name} 前面已经{net.KINDS[self.dead[p.name].kind][0]}，这张没再试")
                if it.transparent and not image.KEY.exists() and (it.screen or not p.cfg.get("transparent")):
                    raise GenError("local", f"{p.name} 不能直接出透明底，要画在纯色上再抠，但引擎里没有 tools/assets/key.py", "更新引擎，或者用 --provider 换一家能出透明底的")
                text = self.prompt(it, p)
                (self.work / f"{job.slug}.txt").write_text(text, encoding="utf-8", newline="\n")
                got = adapters.run(p, it, job)
            tips = image.finish(got, it, self.raw(it))
            if got.exists() and got.parent == self.work / "tmp":
                got.unlink()
            self.state[it.name] = "ok"
            say(f"ok   {it.name:18s} {time.time() - t0:5.0f}s  {it.out}" + "".join(f"  （{x}）" for x in tips))
        except Exception as e:                           # 一张出事不能带倒别的；没料到的错误连堆栈记进日志
            if not isinstance(e, GenError):
                job.log(traceback.format_exc())
                e = GenError("local", f"程序出错 {type(e).__name__}：{e}", "这是 tools/gen 的毛病，堆栈在日志里")
            if p and e.kind in ("quota", "auth"):
                self.dead.setdefault(p.name, e)
            job.log(f"没出成：{e}")
            self.fail(it.name, e, time.time() - t0)

    def fail(self, name: str, e: GenError, took: float = 0) -> None:
        self.state[name], self.why[name] = "fail", e
        say(f"FAIL {name:18s} {took:5.0f}s  {self.items[name].out}  {net.KINDS[e.kind][0]}：{str(e)[:160]}")

    def prompt(self, it: Item, p: Provider) -> str:
        """真正发出去的提示词，写进 <名字>.txt。"""
        words = adapters.alpha_plan(it, p.cfg)[1]
        if p.type == "command":
            return it.codex(words)
        cfg = p.view(it)
        return it.words(words, size=not (it.w and cfg.get("size")))

    # ------------------------------------------------------------ 先后和并发
    def ready(self, n: str) -> bool:
        return self.state.get(n) != "fail" and self.items[n].path.is_file()

    def all(self, todo: dict[str, Provider], jobs: int) -> None:
        """有先后的等前一张出来再出，别的一起上。"""
        left, running = dict(todo), {}
        ex = ThreadPoolExecutor(max(1, jobs))
        try:
            while left or running:
                moved = False
                for n in list(left):
                    deps = [d for d in self.items[n].after if not self.ready(d)]
                    if dead := [d for d in deps if self.state.get(d) == "fail" or d not in todo]:
                        self.fail(n, GenError("local", f"要等的 {'、'.join(dead)} 没出来", "先把那张出好" if dead[0] in todo else f"把 {'、'.join(dead)} 也写进这次要出的名字里"))
                    elif held := {self.state.get(d) for d in deps} & {"wait", "later"}:
                        self.state[n] = "wait" if left[n].type == "agent" and held == {"wait"} else "later"
                    elif not deps and left[n].type == "agent":
                        self.state[n] = "wait"
                    elif not deps:
                        running[ex.submit(self.make, self.items[n], left[n])] = n
                    else:
                        continue
                    left.pop(n)
                    moved = True
                if running and not moved:
                    for f in wait(running, return_when=FIRST_COMPLETED).done:
                        running.pop(f)
                        f.result()
                elif not moved and left:
                    for n in left:
                        self.fail(n, GenError("local", f"after 绕成了一圈：{' → '.join(left)}", "改掉其中一个 after"))
                    left = {}
            ex.shutdown()
        except KeyboardInterrupt:
            for q in list(adapters.LIVE):
                adapters.kill(q)
            say("停了。提交过的任务记着号，再跑一遍接着等")
            os._exit(130)                                # 不等还在联网的线程，它们没有要收尾的东西

    # ------------------------------------------------------------ 让 Agent 自己出
    def accept(self, names: list[str]) -> None:
        """上次交给 Agent 出的，这次验收：在不在、坏没坏、比例对不对；画在纯绿底上的顺手抠掉。"""
        f = self.work / "agent.json"
        waiting = json.loads(f.read_text(encoding="utf-8")) if f.exists() else []
        for n in [n for n in waiting if n in names and self.items[n].path.exists()]:
            it = self.items[n]
            copy = self.work / "tmp" / f"{slug(n)}.check"
            try:
                copy.parent.mkdir(parents=True, exist_ok=True)
                copy.write_bytes(it.path.read_bytes())   # 在副本上验、抠，不行的话原图还在
                tips = image.finish(copy, it, self.raw(it))
                if wrong := [t for t in tips if t.startswith("比例")]:
                    raise GenError("result", wrong[0], f"重出一张，或者自己裁到这个比例；就要这张的话，把这一项的 size 改成实际尺寸。文件还在 {it.out}")
                waiting.remove(n)
                self.state[n] = "ok"
                say(f"ok   {n:18s} 验过了  {it.out}" + "".join(f"  （{x}）" for x in tips))
            except GenError as e:
                if e.kind != "local" and "比例" not in str(e):
                    e.todo = f"删掉 {it.out}，重出一张存到同一个路径，再跑一遍"
                self.fail(n, e)
            finally:
                copy.unlink(missing_ok=True)
        if f.exists():
            f.write_text(json.dumps(waiting, ensure_ascii=False), encoding="utf-8")

    def hand_over(self, names: list[str], provider: str) -> None:
        """写出并打印待生成清单。"""
        order, left = [], list(names)
        while left:                                      # 参考前面那张的排后面
            pick = next((n for n in left if not set(self.items[n].after) & set(left)), left[0])
            order.append(pick)
            left.remove(pick)
        blocks = []
        for i, n in enumerate(order, 1):
            it = self.items[n]
            what = {"image": "图", "video": "视频", "audio": "声音", "model3d": "三维模型"}[it.kind]
            rows = [f"## {i}. {n}（{'改图' if it.edit else what}）", f"- 存到：{it.out}"]
            if it.w:
                rows.append(f"- 尺寸：{it.w}×{it.h}（{spec.ratio(it.w, it.h, None)}），比例必须对，像素尽量够")
            if it.refs:
                rows.append(f"- 参考图：{'、'.join(it.refs)}" + ("（前面那张出好才有）" if set(it.after) & set(order[:i]) else ""))
            if it.options:
                rows.append(f"- 其他要求：{json.dumps(it.options, ensure_ascii=False)}")
            if it.transparent:
                rows.append("- 要透明底：工具能直接出带透明通道的 PNG 就直接要；不能就照提示词最后那句画在纯色上，验收时自动抠掉")
            words = (image.screen_words(it.screen) if it.screen else image.ASK_ALPHA) if it.transparent else ""
            blocks.append("\n".join([*rows, "- 提示词：", "", it.words(words, size=not it.w)]))
        file = self.file.relative_to(self.root) if self.file.is_relative_to(self.root) else self.file
        python = ["py", "-3"] if os.name == "nt" and shutil.which("py") else ["python"]
        me = os.environ.get("MV_GEN") or shlex.join([*python, Path(sys.argv[0]).as_posix()])      # 从总命令进来的，写总命令那一条
        again = me + " " + shlex.join([*order, "--file", file.as_posix(), *(["--provider", provider] if provider else [])])
        head = (f"下面 {len(order)} 项请你（Agent）用自带的生图工具逐张出，存到写明的路径（相对项目根目录 {self.root.as_posix()}），提示词照原文用。\n"
                f"出完再跑一遍这个命令，会检查文件在不在、比例对不对、图坏没坏：\n\n  {again}\n")
        keys = [p.cfg["key_env"] for p in config.load(self.root)[0].values() if p.paid and "image" in p.cfg.get("kinds", ["image"])]
        tail = f"没有生图工具的话，设好任意一家的密钥（环境变量 {'、'.join(dict.fromkeys(keys))}），或者装 Codex，再跑同一个命令就会自动出。"
        text = "\n\n".join(["# 待生成清单", head, *blocks, tail]) + "\n"
        todo = self.work / "待生成.md"
        todo.write_text(text, encoding="utf-8", newline="\n")
        f = self.work / "agent.json"
        before = json.loads(f.read_text(encoding="utf-8")) if f.exists() else []
        f.write_text(json.dumps([n for n in before if n not in order] + order, ensure_ascii=False), encoding="utf-8")
        say()
        say(text if len(text) < 16000 else "\n\n".join([head, *(b.split("\n- 提示词：")[0] for b in blocks), f"提示词太长没打印，逐张看 {todo}", tail]))
        say(f"（清单也写在 {todo}）")


# ---------------------------------------------------------------- 入口
def parse(argv: list[str] | None, doc: str) -> argparse.Namespace:
    ap = argparse.ArgumentParser(description=doc, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("names", nargs="*", metavar="名字", help="只出这几项；不写就是清单里全部")
    ap.add_argument("--file", default="assets/prompts.json", help="要出什么（默认 assets/prompts.json）")
    ap.add_argument("--provider", default="", help="全部用这一家，盖过清单和 assets/gen.json 里写的")
    ap.add_argument("--jobs", type=int, default=3, help="同时出几张（默认 3）")
    ap.add_argument("--list", action="store_true", help="看哪些已经有了")
    ap.add_argument("--providers", action="store_true", help="看有哪些厂商、现在哪些能用、差什么")
    ap.add_argument("--dry-run", action="store_true", help="只打印会用哪家、发什么，不联网、不写文件")
    return ap.parse_args(argv)


def list_providers(every: dict[str, Provider], default: str) -> None:
    for p in every.values():
        lack = p.missing()
        print(f"{'能用  ' if not lack else '差一点'}  {p.title}{'  ← 项目默认' if p.name == default else ''}")
        print(f"        {lack or ('密钥在 ' + p.cfg['key_env'] if p.paid else '不用密钥')}{'' if p.cfg.get('tested', p.type == 'agent') else '；还没真出过图，字段照官方文档写的'}")
        for k in ("tell", "doc"):
            if p.cfg.get(k):
                print(f"        {p.cfg[k]}")


def dry(run: Run, plan: dict[str, Provider]) -> None:
    for n, p in plan.items():
        it, cfg, job = run.items[n], p.view(run.items[n]), Job(run.root, run.work, slug(n), lambda s: None)
        print(f"\n{n} → {it.out}  用 {p.title}" + (f"，等 {'、'.join(it.after)}" if it.after else ""))
        try:
            if p.type == "agent":
                print("  写进待生成清单")
            elif p.type == "command":
                argv, _, _ = adapters.command_line(p, it, cfg, job)
                print("  " + " ".join(shlex.quote(a) for a in argv))
            elif p.type == "comfyui":
                print(f"  {cfg['base_url']}/prompt，工作流 {cfg['workflow']}\n  {run.prompt(it, p)}")
            else:
                late = [r for r in it.refs if "://" not in r and not (run.root / r).exists()]
                if late:                                 # 参考图要等前一张出来
                    print(f"  参考图 {'、'.join(late)} 还没有，出好才知道请求全文\n  {run.prompt(it, p)}")
                    continue
                path, body = (cfg["submit"], adapters.task_body(p, it, cfg, job)[0]) if p.type == "http_task" else adapters.openai_body(p, it, cfg, job)[:2]
                url = adapters.fill(path, {"base_url": cfg.get("base_url", "")}) if p.type == "http_task" else cfg["base_url"] + path
                print(f"  POST {url}\n" + "\n".join("  " + x for x in net.clean(json.dumps(net.show(body), ensure_ascii=False, indent=1)).splitlines()))
        except GenError as e:
            print(f"  出不了：{e}。{e.todo}")


def main(argv: list[str] | None = None, doc: str = "") -> None:
    for s in (sys.stdout, sys.stderr):
        if hasattr(s, "reconfigure"):
            s.reconfigure(encoding="utf-8", errors="replace")
    a, root = parse(argv, doc), Path.cwd()
    every, default = config.load(root)
    if a.providers:
        return list_providers(every, default)
    file = root / a.file
    items = spec.load(file, root)
    if lost := [n for n in a.names if n not in items]:
        near = difflib.get_close_matches(lost[0], items, 3)
        sys.exit(f"{a.file} 里没有 {'、'.join(lost)}" + (f"，是不是 {'、'.join(near)}" if near else ""))
    if a.list:
        for it in items.values():
            print(("have " if it.path.is_file() else "     ") + it.name)
        return
    names = list(dict.fromkeys(a.names or items))
    run = Run(root, file, file.parent / "_gen", items)
    if not a.dry_run:
        run.work.mkdir(parents=True, exist_ok=True)
        if not (run.work / ".gitignore").exists():
            (run.work / ".gitignore").write_text("*\n", encoding="utf-8")        # 日志、原图、任务号都只在本机
        run.accept(names)
        for n in names:
            if run.half(items[n]):
                run.make(items[n], None)

    plan: dict[str, Provider] = {}
    reasons: dict[tuple[str, str], list[str]] = {}
    for n in names:
        it = items[n]
        if n in run.state or (not it.bad and it.path.is_file()):
            continue
        p, why = (None, it.bad) if it.bad else config.choose(it, every, a.provider, default)
        if not p:
            run.fail(n, GenError("local", why, "照上面说的改" + ("" if it.bad else "，或者给这一项写 provider")))
            continue
        plan[n] = p
        reasons.setdefault((p.name, why), []).append(n)
    if not plan and not run.why:
        print("都有了（要重出就先删掉那个文件）" if not run.state else "都齐了")
        return
    for (name, why), who in reasons.items():
        say(f"{len(who)} 项用 {every[name].title}：{why}")
    for p in {p.name: p for p in plan.values()}.values():
        count = sum(q is p for q in plan.values())
        if p.paid:
            say(f"{p.name} 按量收费或扣额度：这次出 {count} 项，同时最多 {min(max(1, a.jobs), count)} 项" + ("。这家还没真出过图，建议先只出一项看看" if count > 1 and not p.cfg.get("tested") else ""))
        if p.cfg.get("tell"):
            say(f"{p.name}：{p.cfg['tell']}")
    if a.dry_run:
        dry(run, plan)
    else:
        run.all(plan, a.jobs)
    report(run, a.provider)


def report(run: Run, provider: str) -> None:
    waiting, later = ([n for n, s in run.state.items() if s == x] for x in ("wait", "later"))
    if waiting:
        run.hand_over(waiting, provider)
    if later:
        say(f"另外 {len(later)} 项要等上面的出好：{'、'.join(later)}。再跑一遍不带名字的命令，会自动接着出")
    if run.why:
        say(f"\n{len(run.why)} 项没出成：")
        for n, e in run.why.items():
            log = run.work / f"{slug(n)}.log"
            say(f"- {n}（{net.KINDS[e.kind][0]}）{e}\n  怎么办：{e.todo}" + (f"\n  日志：{log}" if log.exists() and log.stat().st_size else ""))
        say("改好再跑同一个命令，已经出好的会跳过")
        sys.exit(1)
    if waiting or later:
        sys.exit(3)
