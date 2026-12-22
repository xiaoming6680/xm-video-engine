"""agy：通过 Antigravity 插件 claude-bridge 使用 Antigravity 的 agent（走用户的 Antigravity 订阅）。只用 Python 标准库。

前提：Antigravity 正在运行，且插件 ~/.gemini/config/plugins/claude-bridge 已启用（其 sidecar 会把端口和
访问口令写入 ~/.claude-bridge/endpoint.json，本脚本从那里读取，口令不打印）。

一次问答（类似 gemini -p）：
  python agy.py ask -m gemini-4-neon-high -p "这段视频哪里乱" -a D:/x/clip.mp4 -o 回答.md
  python agy.py ask -m flash -f 提问.md            # 提示来自文件
  type 提问.md | python agy.py ask -m pro          # 提示来自标准输入
多轮：
  python agy.py new  -m flash -p "记住数字 42" --no-wait   # 只打印对话 id
  python agy.py send <id> -p "刚才的数字是多少"            # 追加消息并等回答
  python agy.py answer <id>        # 最后一条回答        python agy.py transcript <id> [--all]
  python agy.py get <id>           # 元数据与运行状态    python agy.py list [-n 20] [--tag claude-bridge]
  python agy.py archive|pin|star <id> [--off]          python agy.py title <id> 新标题
其他：
  python agy.py models            # 列出可用模型（含 model id）
  python agy.py health

额度：Gemini 各模型共用一个额度池，carbon-high、neon-xhigh 消耗最快；日常先用 -low / -medium，
不够准再升档。用 models 查看余量和重置时间。
通用参数：--json 输出 JSON；--timeout 秒（默认 900）；-o 把回答写入文件。
模型：flash_lite / flash / pro（简称实际对应哪个模型不固定，正式用请写具体 id）或具体 id（如 gemini-4-neon-high、gemini-4-carbon-high，须带档位后缀，以 models 列出的为准）。
默认不加任何限制，agent 可使用全部工具，权限由 Antigravity 自身的权限设置管控；
需要时可加 --read-only，在提示里要求它只读（仅为提示层面的约束）。
附件 -a 可多次，传本地文件路径（视频、图片、PDF、代码），agent 用自己的工具打开它们。
"""
import argparse
import json
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

ENDPOINT = Path.home() / ".claude-bridge" / "endpoint.json"
POLL_SEC = 2.0  # 轮询对话状态的间隔（有意的限速，不是等结果的固定延时）
START_GRACE = 60  # 发消息后对话迟迟不进入 RUNNING 的容忍时间（秒）

try:
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
except AttributeError:
    pass


class BridgeError(Exception):
    pass


def call(path: str, body: dict | None = None, timeout: float = 150) -> dict:
    if not ENDPOINT.exists():
        raise BridgeError(f"找不到 {ENDPOINT}：Antigravity 未运行，或 claude-bridge 插件未启用。")
    ep = json.loads(ENDPOINT.read_text(encoding="utf-8"))
    req = urllib.request.Request(
        f"http://{ep['host']}:{ep['port']}{path}",
        data=json.dumps(body or {}).encode("utf-8"),
        headers={"Content-Type": "application/json", "x-bridge-token": ep["token"]},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read().decode("utf-8") or "{}")
    except urllib.error.HTTPError as e:
        try:
            msg = json.loads(e.read().decode("utf-8")).get("error", "")
        except ValueError:
            msg = ""
        raise BridgeError(f"bridge 返回 {e.code}：{msg or e.reason}") from e
    except urllib.error.URLError as e:
        raise BridgeError(f"连不上 bridge（{e.reason}）：请确认 Antigravity 正在运行、插件已启用。") from e


def read_prompt(a) -> str:
    if a.prompt:
        text = a.prompt
    elif a.file:
        text = Path(a.file).read_text(encoding="utf-8")
    elif not sys.stdin.isatty():
        text = sys.stdin.read()
    else:
        raise BridgeError("缺少提示：用 -p 文本、-f 文件或标准输入提供。")
    if not text.strip():
        raise BridgeError("提示为空。")
    return text


def build_prompt(text: str, attachments: list[str], mode: str) -> str:
    parts = []
    if mode == "read":
        parts.append("【只读模式】本次只回答问题：可读取文件、查看附件、运行只读命令；"
                     "不得创建、修改、删除任何文件，不得运行会改变系统状态的命令。")
    if attachments:
        paths = []
        for p in attachments:
            ap = Path(p).resolve()
            if not ap.is_file():
                raise BridgeError(f"附件不存在：{p}")
            paths.append(f"- {ap}")
        parts.append("附件（本地绝对路径）。须亲自打开并查看每个附件再回答；无法查看的须在回答开头说明是哪一个、原因，"
                     "不得凭文件名推测内容。视频若只能看到首帧，须用 ffmpeg 逐帧导出图片后再看：\n" + "\n".join(paths))
    parts.append(text)
    parts.append("最终回答直接写在回复正文里。")
    return "\n\n".join(parts)


def steps(cid: str, since: int = -1) -> list[dict]:
    return call("/conv/transcript", {"conversationId": cid, "since": since}).get("steps", [])


def last_index(cid: str) -> int:
    s = steps(cid)
    return max((x.get("step_index", -1) for x in s), default=-1)


def run_state(cid: str) -> str:
    c = call("/conv/get", {"conversationId": cid})
    return (c.get("state") or {}).get("runState", "")


def wait_answer(cid: str, since: int, timeout: float) -> dict:
    """等对话回到 IDLE 且 since 之后出现模型回答；返回最后一条 PLANNER_RESPONSE。"""
    started = time.monotonic()
    deadline = started + timeout
    seen_running = False
    while True:
        state = run_state(cid)
        seen_running |= state == "RUN_STATE_RUNNING"
        fresh = steps(cid, since)
        new = [x for x in fresh if x.get("type") == "PLANNER_RESPONSE" and x.get("content")]
        if state == "RUN_STATE_IDLE":
            # 跑完：最后一步须是带正文的回答；否则是 agent 中途出错终止（界面显示「智能体因错误而终止」）
            if new and fresh and fresh[-1] is new[-1]:
                return new[-1]
            # 刚发出的消息可能还没开始跑：见过 RUNNING 或已等满 START_GRACE 秒才判为出错
            if seen_running or time.monotonic() - started > START_GRACE:
                raise BridgeError(f"对话 {cid} 已停止但没有最终回答，通常是 agent 因错误终止；"
                                  f"可在 Antigravity 里查看并重试，或 send {cid} -p \"继续\"。")
        if time.monotonic() > deadline:
            raise BridgeError(f"等待超时（{timeout:.0f} 秒），对话 {cid} 状态 {state}；可稍后用 answer 取回。")
        time.sleep(POLL_SEC)


def emit(a, cid: str, step: dict | None, extra: dict | None = None):
    text = (step or {}).get("content", "")
    if a.output:
        Path(a.output).write_text(text, encoding="utf-8")
    if a.json:
        print(json.dumps({"conversationId": cid, "model": (step or {}).get("model"), "answer": text, **(extra or {})},
                         ensure_ascii=False, indent=2))
    elif not a.output:
        print(text)
    else:
        print(f"回答已写入 {a.output}（对话 {cid}）", file=sys.stderr)


def create(a) -> str:
    body = {"model": a.model, "prompt": build_prompt(read_prompt(a), a.attach or [], a.mode)}
    if a.title:
        body["title"] = a.title
    conv = call("/conv/create", body).get("conversation") or {}
    cid = conv.get("id")
    if not cid:
        raise BridgeError(f"新建对话未返回 id：{conv}")
    return cid


def cmd_ask(a):
    cid = create(a)
    if getattr(a, "no_wait", False):
        print(json.dumps({"conversationId": cid}) if a.json else cid)
        return
    emit(a, cid, wait_answer(cid, -1, a.timeout))


def cmd_send(a):
    since = last_index(a.id)
    msg = build_prompt(read_prompt(a), a.attach or [], a.mode)
    call("/conv/send", {"conversationId": a.id, "message": msg, **({"model": a.model} if a.model else {})})
    if a.no_wait:
        return
    emit(a, a.id, wait_answer(a.id, since, a.timeout))


def cmd_answer(a):
    resp = [x for x in steps(a.id) if x.get("type") == "PLANNER_RESPONSE" and x.get("content")]
    emit(a, a.id, resp[-1] if resp else None)


def cmd_transcript(a):
    s = steps(a.id)
    if not a.all:
        s = [x for x in s if x.get("type") in ("USER_INPUT", "PLANNER_RESPONSE") or x.get("source") == "USER"]
    if a.json:
        print(json.dumps(s, ensure_ascii=False, indent=2))
        return
    for x in s:
        print(f"--- #{x.get('step_index')} {x.get('source')} {x.get('type')} {x.get('model', '')}")
        print(x.get("content", ""))


def cmd_get(a):
    print(json.dumps(call("/conv/get", {"conversationId": a.id}), ensure_ascii=False, indent=2))


def cmd_list(a):
    body = {"pageSize": a.n, "includeArchived": a.archived}
    if a.tag:
        body["tags"] = a.tag
    r = call("/conv/list", body)
    if a.json:
        print(json.dumps(r, ensure_ascii=False, indent=2))
        return
    for c in r.get("conversations", []):
        st = c.get("state") or {}
        title = (c.get("annotations") or {}).get("title") or st.get("summary", "")
        print(f"{c['id']}  {st.get('updateTime', '')[:19]}  {st.get('runState', '').replace('RUN_STATE_', '')}  {title}")


def annotate(a, **ann):
    print(json.dumps(call("/conv/update", {"conversationId": a.id, "annotations": ann}), ensure_ascii=False, indent=2))


def cmd_models(a):
    r = call("/rpc", {"method": "GetAvailableModels"})
    models = ((r.get("response") or {}).get("models")) or {}
    if a.json:
        print(json.dumps(r, ensure_ascii=False, indent=2))
        return
    for mid, m in models.items():
        q = (m.get("quotaInfo") or {}).get("remainingFraction")
        mimes = m.get("supportedMimeTypes") or {}
        video = "视频" if any(k.startswith("video/") and "jpeg2000" not in k for k in mimes) else ""
        img = "图片" if m.get("supportsImages") else ""
        quota = "" if q is None else f"余量 {q:.0%}"
        print(f"{mid:32s} {m.get('displayName', ''):34s} {quota:9s} {img} {video}")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--json", action="store_true", help="输出 JSON")
    sub = ap.add_subparsers(dest="cmd", required=True)

    def prompt_args(p, model_default="flash"):
        p.add_argument("-m", "--model", default=model_default)
        p.add_argument("-p", "--prompt")
        p.add_argument("-f", "--file", help="从文件读提示（UTF-8）")
        p.add_argument("-a", "--attach", action="append", help="附件路径，可多次")
        p.add_argument("-o", "--output", help="把回答写入此文件")
        p.add_argument("--read-only", dest="mode", action="store_const", const="read", default="full",
                       help="在提示里要求 agent 只读（默认不限制）")
        p.add_argument("--timeout", type=float, default=900)
        p.add_argument("--no-wait", action="store_true", help="不等回答，只返回对话 id")
        p.add_argument("--json", action="store_true", default=argparse.SUPPRESS)

    p = sub.add_parser("ask", help="新建对话并等回答"); prompt_args(p); p.add_argument("--title")
    p.set_defaults(fn=cmd_ask)
    p = sub.add_parser("new", help="同 ask，常配 --no-wait"); prompt_args(p); p.add_argument("--title")
    p.set_defaults(fn=cmd_ask)
    p = sub.add_parser("send", help="往已有对话追加消息"); p.add_argument("id"); prompt_args(p, None)
    p.set_defaults(fn=cmd_send)
    for name, fn in (("answer", cmd_answer), ("transcript", cmd_transcript), ("get", cmd_get)):
        p = sub.add_parser(name); p.add_argument("id"); p.add_argument("-o", "--output")
        p.add_argument("--all", action="store_true", help="transcript 含工具步骤")
        p.add_argument("--json", action="store_true", default=argparse.SUPPRESS); p.set_defaults(fn=fn)
    p = sub.add_parser("list"); p.add_argument("-n", type=int, default=20)
    p.add_argument("--tag", action="append"); p.add_argument("--archived", action="store_true")
    p.add_argument("--json", action="store_true", default=argparse.SUPPRESS); p.set_defaults(fn=cmd_list)
    for name, key in (("archive", "archived"), ("pin", "pinned"), ("star", "starred")):
        p = sub.add_parser(name); p.add_argument("id"); p.add_argument("--off", action="store_true")
        p.set_defaults(fn=lambda a, k=key: annotate(a, **{k: not a.off}))
    p = sub.add_parser("title"); p.add_argument("id"); p.add_argument("text")
    p.set_defaults(fn=lambda a: annotate(a, title=a.text))
    p = sub.add_parser("models"); p.add_argument("--json", action="store_true", default=argparse.SUPPRESS); p.set_defaults(fn=cmd_models)
    p = sub.add_parser("health"); p.set_defaults(fn=lambda a: print(json.dumps(call("/health"))))

    a = ap.parse_args()
    try:
        a.fn(a)
    except BridgeError as e:
        print(f"错误：{e}", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
