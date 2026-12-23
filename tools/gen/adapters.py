"""五种适配器里真的去出图的四种（agent 那种只写清单，在 cli.py）。

每个都是 run(p, it, job) → 结果文件的路径（还没验、没抠、没转格式，后面交给 image.finish）。厂商的差别全在配置里，这里不认识任何一家。
"""
import base64
import contextlib
import hashlib
import io
import json
import os
import random
import re
import shutil
import signal
import subprocess
import time
import urllib.parse
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

from . import image, net, spec
from .config import Provider, locate, merge
from .net import GenError
from .spec import Item

MIME = {"PNG": "image/png", "JPEG": "image/jpeg", "WEBP": "image/webp"}
CAP = {"image": 128, "audio": 256, "video": 2048, "model3d": 1024}     # 结果最多多大（MB）


@dataclass
class Job:
    """一项的工作现场。work 是 <清单旁边>/_gen，slug 是能当文件名的名字。"""
    root: Path
    work: Path
    slug: str
    log: Callable[[str], None]


# ---------------------------------------------------------------- 模板和取值
def fill(t, v: dict):
    """把 {名字} 换成真的值。整个字符串就是一个占位时保持类型（{w} 是数，{refs} 是列表），值是空的就把这个字段去掉。
    {"$refs": 模板} 按参考图展开成几项，里面可以用 {ref} {i} {role}。没见过的 {名字} 原样留着。"""
    if isinstance(t, str):
        m = re.fullmatch(r"\{(\w+)\}", t)
        if m and m[1] in v:
            return v[m[1]]
        return re.sub(r"\{(\w+)\}", lambda m: str(v[m[1]]) if m[1] in v else m[0], t)
    if isinstance(t, list):
        out = []
        for x in t:
            if isinstance(x, dict) and set(x) == {"$refs"}:
                roles = v.get("roles") or []
                out += [fill(x["$refs"], {**v, "ref": r, "i": i + 1, "role": roles[i] if i < len(roles) else ""}) for i, r in enumerate(v["refs"])]
            else:
                out.append(fill(x, v))
        return out
    if isinstance(t, dict):
        out = {}
        for k, x in t.items():
            y = fill(x, v)
            if not (isinstance(x, str) and re.fullmatch(r"\{\w+\}", x) and y in (None, "", [])):
                out[k] = y
        return out
    return t


def dig(x, path: str) -> list:
    """按 data[].url、data[0].status 这种路径取值，返回所有找到的。"""
    now = [x]
    for part in re.findall(r"[^.\[\]]+|\[\d*\]", path):
        if part[0] == "[":
            now = [y for o in now if isinstance(o, list) for y in (o if part == "[]" else o[int(part[1:-1]):int(part[1:-1]) + 1])]
        else:
            now = [o[part] for o in now if isinstance(o, dict) and part in o]
    return [y for y in now if y not in (None, "")]


def first(x, path: str) -> str:
    return str((dig(x, path) or [""])[0])


# ---------------------------------------------------------------- 发给厂商的东西
def sized(it: Item, cfg: dict) -> tuple[int, int]:
    rule = cfg.get("size") or {}
    w, h = it.w, it.h
    if not w and rule.get("need"):
        w, h = 1920, 1080
    return spec.fit(w, h, rule) if w else (0, 0)


def ref_file(root: Path, ref: str) -> Path:
    p = root / ref
    if not p.is_file():
        raise GenError("local", f"参考图不在：{ref}", "先把它放好，或者改 ref")
    return p


def ref_bytes(root: Path, ref: str, most: float) -> tuple[str, bytes]:
    """参考图的 (类型, 内容)。太大的、格式太偏的先转小：多数接口单张只收 10 MB 以内的 png、jpg、webp。"""
    p = ref_file(root, ref)
    im = image.load(p)
    if im.format in MIME and p.stat().st_size <= most * (1 << 20):
        return MIME[im.format], p.read_bytes()
    im.thumbnail((2048, 2048))
    buf, clear = io.BytesIO(), image.clear_part(im) > 0
    (im.convert("RGBA") if clear else im.convert("RGB")).save(buf, "PNG" if clear else "JPEG", **({} if clear else {"quality": 95}))
    return "image/png" if clear else "image/jpeg", buf.getvalue()


def encoded(it: Item, cfg: dict, job: Job) -> list[str]:
    """参考图写成能放进 JSON 的样子；本来就是网址的原样给。"""
    rule, out = cfg.get("refs") or {}, []
    for r in it.refs:
        if re.match(r"https?://", r):
            out.append(r)
            continue
        kind, data = ref_bytes(job.root, r, rule.get("max_mb", 10))
        b = base64.b64encode(data).decode()
        out.append(b if rule.get("format") == "base64" else f"data:{kind};base64,{b}")
    return out


def alpha_plan(it: Item, cfg: dict) -> tuple[dict, str]:
    """要透明底时：(加进请求的字段, 加进提示词的话)。"""
    if not it.transparent:
        return {}, ""
    how = cfg.get("transparent")
    if it.screen or not how:
        return {}, image.screen_words(it.screen or spec.GREEN)
    return ({}, image.ASK_ALPHA) if how == "prompt" else (how, "")


def values(p: Provider, it: Item, cfg: dict, job: Job) -> tuple[dict, dict]:
    """模板里能用的值，和要透明底时加进请求的字段。"""
    w, h = sized(it, cfg)
    extra, words = alpha_plan(it, cfg)
    rule = cfg.get("size") or {}
    if w and (w, h) != (it.w, it.h) and not rule.get("ratios"):
        job.log(f"尺寸 {it.w}×{it.h} → {w}×{h}（这家的规则）")
    return {
        "prompt": it.words(words, size=not (w and cfg.get("size"))), "model": cfg.get("model", ""), "w": w or None, "h": h or None,
        "size": rule.get("format", "{w}x{h}").format(w=w, h=h) if w else None, "ratio": spec.ratio(w, h, rule.get("ratios")) if w else "auto",
        "seed": random.randrange(1 << 31), "base_url": cfg.get("base_url", "").rstrip("/"), "roles": (cfg.get("refs") or {}).get("roles"),
    }, extra


def heads(p: Provider, cfg: dict) -> dict:
    k = p.key()
    if re.search(r"[^\x21-\x7e]", k):
        raise GenError("auth", f"环境变量 {cfg['key_env']} 里的密钥夹着空格、换行或中文", "重新设一遍这个环境变量")
    auth = (cfg.get("auth") or {"Authorization": "Bearer {key}"}) if k else {}
    return {**{h: v.replace("{key}", k) for h, v in auth.items()}, **(cfg.get("headers") or {})}


def openai_body(p: Provider, it: Item, cfg: dict, job: Job) -> tuple[str, dict, list]:
    """(路径, 请求体, 要用表单上传的参考图)。"""
    v, extra = values(p, it, cfg, job)
    body = {"model": v["model"], "prompt": v["prompt"], **cfg.get("extra", {}), **extra}
    if v["size"] and cfg.get("size"):
        body[cfg["size"].get("field", "size")] = v["size"]
    rule, files = cfg.get("refs") or {}, []
    if it.refs and rule.get("upload"):
        for r in it.refs:
            if "://" in r:
                raise GenError("local", f"这家的参考图要传文件，不收网址：{r}", "先下载到项目里，ref 改成文件")
            files.append((rule["upload"], Path(r).name, ref_bytes(job.root, r, rule.get("max_mb", 10))[1]))
    elif it.refs:
        body[rule["field"]] = [fill(rule.get("each", "{ref}"), {"ref": r}) for r in encoded(it, cfg, job)]
    return cfg.get("path", "/images/generations"), merge(body, it.options), files


def task_body(p: Provider, it: Item, cfg: dict, job: Job) -> tuple[dict, dict]:
    v, extra = values(p, it, cfg, job)
    v["refs"] = encoded(it, cfg, job)
    return merge(merge(fill(cfg["body"], v), extra), it.options), v


def grab(x, paths: list[str], it: Item, cfg: dict, job: Job) -> Path:
    """从回来的 JSON 里找到结果，存成临时文件。"""
    for path in paths:
        if hit := dig(x, path):
            dst = job.work / "tmp" / f"{job.slug}.{uuid.uuid4().hex[:8]}"
            net.save(str(hit[0]), dst, int(cfg.get("max_mb", CAP[it.kind])) << 20, min(120, cfg.get("timeout", 120)), job.log)
            return dst
    err = net.classify(200, json.dumps(net.show(x), ensure_ascii=False))
    raise err if err.kind != "server" else GenError("result", f"回来的 JSON 里没有结果（找过 {'、'.join(paths)}）：{err}")


# ---------------------------------------------------------------- 1 和 OpenAI 一个样子的
def openai_images(p: Provider, it: Item, job: Job) -> Path:
    cfg = p.view(it)
    path, body, files = openai_body(p, it, cfg, job)
    job.log(json.dumps(net.show(body), ensure_ascii=False, indent=1))
    send = net.multipart(body, files) if files else body
    x = net.ask("POST", cfg["base_url"].rstrip("/") + path, heads(p, cfg), send, cfg.get("timeout", 600), job.log)
    return grab(x, cfg.get("result") or ["data[].b64_json", "data[].url"], it, cfg, job)


# ---------------------------------------------------------------- 2 提交任务再查；不写 poll 就是一次拿到
def http_task(p: Provider, it: Item, job: Job) -> Path:
    cfg = p.view(it)
    body, v = task_body(p, it, cfg, job)
    submit, head = fill(cfg["submit"], v), heads(p, cfg)
    job.log(json.dumps(net.show(body), ensure_ascii=False, indent=1))
    if not cfg.get("poll"):
        return grab(net.ask("POST", submit, head, body, cfg.get("timeout", 600), job.log), cfg["result"], it, cfg, job)
    # 任务号记在文件里：等到一半断了、超时了，下次接着等，不重新提交、不重新花钱。随机种子不算进去，不然每次都不一样
    mark = hashlib.sha256(json.dumps([submit, fill(cfg["body"], {**v, "seed": 0}), it.options], ensure_ascii=False, sort_keys=True).encode()).hexdigest()
    note = job.work / f"{job.slug}.task.json"
    task = json.loads(note.read_text(encoding="utf-8")) if note.exists() else {}
    if task.get("mark") == mark:
        job.log(f"接着等上次提交的任务 {task['url']}")
    else:
        x = net.ask("POST", submit, head, body, cfg.get("request_timeout", 120), job.log)
        poll = cfg["poll"]
        ident = first(x, cfg["id"]) if cfg.get("id") else ""
        url = fill(poll, {**v, "id": urllib.parse.quote(ident, safe="")}) if "{" in poll else first(x, poll)
        if not url or (cfg.get("id") and not ident):
            err = net.classify(200, json.dumps(net.show(x), ensure_ascii=False))
            raise err if err.kind != "server" else GenError("result", f"提交了，但回来的 JSON 里没有任务号：{err}")
        task = {"mark": mark, "url": url}
        note.write_text(json.dumps(task), encoding="utf-8")
    _same_side(task["url"], submit, cfg)
    ask_head = {**{k: s for k, s in head.items() if k not in (cfg.get("headers") or {})}, **(cfg.get("poll_headers") or {})}
    end, miss = time.monotonic() + cfg.get("timeout", 900), 0
    while time.monotonic() < end:
        time.sleep(cfg.get("every", 3))                                       # 有意的：查询间隔，查太勤会被限流
        try:
            x = net.ask("GET", task["url"], ask_head, None, cfg.get("request_timeout", 60), job.log)
        except GenError as e:
            miss += e.kind == "params"
            if e.kind == "params" and miss < 3:                               # 刚提交时有的会先查不到
                continue
            if e.kind == "params":
                note.unlink(missing_ok=True)                                  # 任务号过期了，再等也没用
            else:
                e.todo = f"{e.todo}。任务号记着，再跑一遍接着等，不会重新提交"
            raise
        state = first(x, cfg["status"])
        if state in cfg["ok"]:
            got = grab(x, cfg["result"], it, cfg, job)
            note.unlink(missing_ok=True)
            return got
        if state in cfg["fail"]:
            note.unlink(missing_ok=True)
            why = first(x, cfg["error"]) if cfg.get("error") else ""
            raise net.classify(200, json.dumps({"code": state, "message": why} if why else net.show(x), ensure_ascii=False))
    raise GenError("timeout", f"等了 {cfg.get('timeout', 900)} 秒还没好", "任务号记着，再跑一遍接着等，不会重新提交")


def _same_side(url: str, submit: str, cfg: dict) -> None:
    """查询地址是对方给的：只有还在它自己的域名下，才把密钥带过去。"""
    a, b = urllib.parse.urlsplit(url), urllib.parse.urlsplit(submit)
    host = a.hostname or ""
    if a.netloc == b.netloc and a.scheme == b.scheme:
        return
    if a.scheme != "https" or not any(host == h or host.endswith("." + h) for h in cfg.get("poll_hosts", [])):
        raise GenError("result", f"对方给的查询地址在别的域名：{net.show_url(url)[:120]}，没有把密钥发过去", "确认是它家的，就在 assets/gen.json 里给这一家加 \"poll_hosts\"")


# ---------------------------------------------------------------- 3 本机 ComfyUI
def comfyui(p: Provider, it: Item, job: Job) -> Path:
    cfg = p.view(it)
    url, head = cfg["base_url"].rstrip("/"), heads(p, cfg)
    file = job.root / cfg["workflow"]
    try:
        flow = json.loads(file.read_text(encoding="utf-8-sig"))
        nodes = isinstance(flow, dict) and all(isinstance(n, dict) and "class_type" in n for n in flow.values())
    except (OSError, ValueError) as e:
        raise GenError("local", f"工作流读不了：{cfg['workflow']}（{type(e).__name__}）") from None
    if not nodes:
        raise GenError("local", f"{cfg['workflow']} 不是 API 格式的工作流", "在 ComfyUI 里用「导出（API）」重新存一份")
    slots = cfg.get("map") or {}
    want = slots.get("refs") or []
    if len(want) != len(it.refs):
        raise GenError("local", f"工作流要 {len(want)} 张参考图，这一项给了 {len(it.refs)} 张", "改 ref 的张数，或者在 assets/gen.json 里给有参考图的写 with_refs（换 workflow 和 map）")
    v, _ = values(p, it, cfg, job)
    v["refs"] = []
    for r in it.refs:
        data = ref_file(job.root, r).read_bytes()
        name = f"gen_{hashlib.sha256(data).hexdigest()[:16]}{Path(r).suffix.lower()}"
        up = net.ask("POST", f"{url}/upload/image", head, net.multipart({"overwrite": "true"}, [("image", name, data)]), 120, job.log)
        v["refs"].append(f"{up['subfolder']}/{up['name']}" if up.get("subfolder") else up["name"])
    flow = fill(flow, v)
    puts = [(slots[k], v[k]) for k in ("prompt", "w", "h", "seed") if slots.get(k) and v[k] is not None] + list(zip(want, v["refs"], strict=True))
    for slot, value in puts:
        for s in [slot] if isinstance(slot, str) else slot:
            node, _, key = s.partition(".")
            if node not in flow or not key:
                have = "、".join(f"{n} {x['class_type']}" for n, x in list(flow.items())[:12])
                raise GenError("local", f"map 里的 {s} 在工作流里找不到", f"写成「节点号.输入名」，这个工作流的节点有 {have}")
            flow[node].setdefault("inputs", {})[key] = value
    x = net.ask("POST", f"{url}/prompt", head, {"prompt": flow, "client_id": uuid.uuid4().hex}, 60, job.log)
    pid, lost = x.get("prompt_id"), 0
    if not pid:
        raise GenError("server", f"ComfyUI 没收下：{net.message(json.dumps(x))}")
    end = time.monotonic() + cfg.get("timeout", 3600)
    while time.monotonic() < end:
        time.sleep(cfg.get("every", 2))                                       # 有意的：查询间隔
        done = net.ask("GET", f"{url}/history/{pid}", head, None, 60, job.log).get(pid)
        if done is None:
            q = net.ask("GET", f"{url}/queue", head, None, 60, job.log)
            lost = 0 if pid in json.dumps(q) else lost + 1                     # 刚画完、还没进历史的那一下两边都没有，连着三次才算丢了
            if lost > 2:
                raise GenError("server", "ComfyUI 的队列和历史里都没有这个任务了，多半是重启过", "再跑一遍")
            continue
        status = done.get("status") or {}
        if status.get("status_str") == "error":
            why = [m[1] for m in status.get("messages", []) if m[0] == "execution_error"]
            raise GenError("server", f"工作流跑到一半出错：{why[0].get('node_type', '')} {why[0].get('exception_message', '')}" if why else "工作流出错", "看 ComfyUI 的窗口：多半是缺模型、缺节点或者显存不够")
        return _comfy_file(done.get("outputs") or {}, url, head, it, cfg, job)
    raise GenError("timeout", f"等了 {cfg.get('timeout', 3600)} 秒还没好", "看 ComfyUI 是不是卡住了；要更久就改 timeout")


def _comfy_file(outputs: dict, url: str, head: dict, it: Item, cfg: dict, job: Job) -> Path:
    """从历史里挑出结果文件下载：先看指定的节点，再挑正式输出、后缀对得上的。"""
    nodes = [outputs.get(str(cfg["output"]), {})] if cfg.get("output") else outputs.values()
    files = [f for n in nodes for v in n.values() if isinstance(v, list) for f in v if isinstance(f, dict) and f.get("filename")]
    files = [f for f in files if Path(f["filename"]).suffix.lower() in spec.EXT[it.kind]] or files
    files.sort(key=lambda f: f.get("type") != "output")
    if not files:
        raise GenError("result", "跑完了，但没有存出文件", "工作流最后要有保存节点（SaveImage 一类），或者在 map 旁边写 output")
    q = urllib.parse.urlencode({k: files[0].get(k, "") for k in ("filename", "subfolder", "type")})
    dst = job.work / "tmp" / f"{job.slug}.{uuid.uuid4().hex[:8]}"
    dst.parent.mkdir(parents=True, exist_ok=True)
    net.fetch("GET", f"{url}/view?{q}", head, timeout=120, log=job.log, sink=dst, cap=int(cfg.get("max_mb", CAP[it.kind])) << 20)
    return dst


# ---------------------------------------------------------------- 4 命令行
def command_line(p: Provider, it: Item, cfg: dict, job: Job) -> tuple[list[str], str | None, Path]:
    _, words = alpha_plan(it, cfg)
    tmpdir = job.work / "tmp" / job.slug
    w, h = sized(it, cfg)
    v = {"prompt": it.codex(words), "text": it.words(words, size=True), "out": it.out, "tmpdir": str(tmpdir), "w": w, "h": h, "size": f"{w}x{h}", "ratio": spec.ratio(w, h, None) if w else ""}
    argv = [*(locate(cfg["argv"][0]) or [cfg["argv"][0]]), *(fill(a, v) for a in cfg["argv"][1:])]
    for r in it.refs:
        argv += [a.replace("{ref}", r) for a in cfg.get("refs_argv", [])]
    return [str(a) for a in argv], fill(cfg["stdin"], v) if cfg.get("stdin") else None, tmpdir


def command(p: Provider, it: Item, job: Job) -> Path:
    cfg = p.view(it)
    for r in it.refs:
        ref_file(job.root, r)
    argv, feed, tmpdir = command_line(p, it, cfg, job)
    own = any("{tmpdir}" in a for a in cfg["argv"])
    if own:
        shutil.rmtree(tmpdir, ignore_errors=True)
        tmpdir.mkdir(parents=True)
    it.path.parent.mkdir(parents=True, exist_ok=True)
    out = job.work / f"{job.slug}.log"
    try:
        with open(out, "a", encoding="utf-8", errors="replace") as f:
            q = subprocess.Popen(argv, cwd=job.root, stdin=subprocess.PIPE if feed else subprocess.DEVNULL, stdout=f, stderr=subprocess.STDOUT, start_new_session=os.name != "nt")
            LIVE.add(q)
            try:
                q.communicate(feed.encode() if feed else None, timeout=cfg.get("timeout", 1800))
            except BaseException as e:
                kill(q)
                if isinstance(e, subprocess.TimeoutExpired):
                    raise GenError("timeout", f"命令跑了 {cfg.get('timeout', 1800)} 秒还没完，停掉了", "看日志卡在哪") from None
                raise
            finally:
                LIVE.discard(q)
    except OSError as e:
        raise GenError("local", f"命令启动不了：{Path(argv[0]).name}（{e}）") from None
    said = out.read_text(encoding="utf-8", errors="replace")
    if net.clean(said) != said:
        out.write_text(net.clean(said), encoding="utf-8")
    made = sorted((f for f in tmpdir.rglob("*") if f.is_file() and f.suffix.lower() in spec.EXT[it.kind]), key=lambda f: f.stat().st_mtime) if own else [it.path] if it.path.exists() else []
    if made:
        got = job.work / "tmp" / f"{job.slug}.{uuid.uuid4().hex[:8]}"        # 先挪开，验过了才放回 out：坏图留在 out 会让下次以为已经有了
        got.parent.mkdir(parents=True, exist_ok=True)
        os.replace(made[-1], got)
        return got
    tail = " / ".join(x.strip() for x in said.splitlines()[-3:] if x.strip())
    kind = "refused" if net.REFUSED.search(tail) else "quota" if net.QUOTA.search(tail) or "usage limit" in tail.lower() else "result"
    raise GenError(kind, f"命令结束了（退出码 {q.returncode}），但没有存出 {it.out}：{tail[-200:] or '没有输出'}")


LIVE: set[subprocess.Popen] = set()                      # 正在跑的命令：Ctrl+C 时由 cli.py 一起停掉


def kill(q: subprocess.Popen) -> None:
    """连它启动的子进程一起停。"""
    if os.name == "nt":
        subprocess.run(["taskkill", "/PID", str(q.pid), "/T", "/F"], capture_output=True, check=False)
    else:
        with contextlib.suppress(ProcessLookupError):                         # 刚好自己结束了
            os.killpg(q.pid, signal.SIGKILL)
    q.wait(10)


def run(p: Provider, it: Item, job: Job) -> Path:
    try:
        return {"openai_images": openai_images, "http_task": http_task, "comfyui": comfyui, "command": command}[p.type](p, it, job)
    except GenError as e:
        if p.type == "comfyui" and e.kind == "network":
            e.todo = f"先把 ComfyUI 开起来（{p.cfg['base_url']}），再跑一遍"
        raise
