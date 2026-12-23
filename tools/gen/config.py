"""厂商预设（tools/gen_providers.json）叠上项目的 assets/gen.json，和挑哪一家。密钥只在环境变量里，配置里只有变量名。"""
import json
import os
import re
import shutil
import sys
import urllib.parse
from dataclasses import dataclass
from pathlib import Path

from .net import SECRETS, loopback
from .spec import EXT, Item

PRESETS = Path(__file__).resolve().parent.parent / "gen_providers.json"
TYPES = ("openai_images", "http_task", "comfyui", "command", "agent")
HTTP = TYPES[:3]


def merge(a: dict, b: dict) -> dict:
    """b 盖在 a 上：字典逐层合，null 是删掉，其他直接换。"""
    out = dict(a)
    for k, v in b.items():
        if v is None:
            out.pop(k, None)
        else:
            out[k] = merge(out[k], v) if isinstance(v, dict) and isinstance(out.get(k), dict) else v
    return out


@dataclass
class Provider:
    name: str
    cfg: dict

    @property
    def type(self) -> str:
        return self.cfg["type"]

    @property
    def title(self) -> str:
        return f"{self.name}（{self.cfg['name']}）" if self.cfg.get("name") else self.name

    @property
    def paid(self) -> bool:
        return self.type in HTTP and bool(self.cfg.get("key_env"))

    def missing(self) -> str:
        """还差什么才能用；空的就是能用。"""
        if self.type == "command":
            exe = self.cfg["argv"][0]
            return "" if locate(exe) else "没找到 Codex：装 Codex 桌面版或 CLI，或者把环境变量 CODEX_EXE 设成它的完整路径" if exe == "codex" else f"没找到命令 {exe}"
        if self.type == "comfyui" and not self.cfg.get("workflow"):
            return "assets/gen.json 里没写 comfyui 的 workflow（在 ComfyUI 里用「导出（API）」存一份）和 map"
        names = [self.cfg.get("key_env")] + re.findall(r"\{env:(\w+)\}", json.dumps(self.cfg))
        lack = [n for n in names if n and not os.environ.get(n)]
        return f"没有环境变量 {'、'.join(lack)}" if lack else ""

    def cannot(self, it: Item) -> str:
        """这一家出不了这一项的原因（和密钥无关）；空的就是能出。"""
        if self.type == "agent":
            return ""
        if it.kind not in self.cfg.get("kinds", ["image"]):
            return f"{self.name} 不出{it.kind}"
        if it.refs and self.type != "comfyui":
            most = (self.cfg.get("refs") or {}).get("max", 0)
            if len(it.refs) > most:
                return f"{self.name} " + (f"最多收 {most} 张参考图，这一项有 {len(it.refs)} 张" if most else "不收参考图")
        return ""

    def view(self, it: Item) -> dict:
        """这一项实际用的设置：有参考图时叠上 with_refs，{env:…} 换成真的值。"""
        cfg = merge(self.cfg, self.cfg.get("with_refs", {})) if it.refs else self.cfg

        def env(x):
            if isinstance(x, dict):
                return {k: env(v) for k, v in x.items()}
            if isinstance(x, list):
                return [env(v) for v in x]
            return re.sub(r"\{env:(\w+)\}", lambda m: urllib.parse.quote(os.environ.get(m[1], ""), safe=""), x) if isinstance(x, str) else x
        return env(cfg)

    def key(self) -> str:
        k = os.environ.get(self.cfg.get("key_env") or "", "").strip()
        if len(k) >= 6:
            SECRETS.add(k)
        return k


def locate(exe: str) -> list[str] | None:
    """命令的完整写法。Windows 上 npm 装的命令是 .cmd 壳，经过它时提示词里的引号、& 会被当成命令，所以直接找壳里面的程序。"""
    if exe == "codex":
        if given := os.environ.get("CODEX_EXE"):
            return [given] if Path(given).exists() else None
        base = Path(os.environ.get("LOCALAPPDATA", "")) / "OpenAI" / "Codex" / "bin"
        exes = sorted(base.glob("*/codex.exe"), key=lambda p: p.stat().st_mtime, reverse=True) if os.environ.get("LOCALAPPDATA") else []
        if exes:
            return [str(exes[0])]
    hit = shutil.which(exe)
    if not hit or Path(hit).suffix.lower() not in (".cmd", ".bat"):
        return [hit] if hit else None
    for rel in reversed(re.findall(r'"%~?dp0%?\\?([^"%]+\.(?:js|cjs|mjs|exe))"', Path(hit).read_text(encoding="utf-8", errors="replace"), re.I)):
        real = Path(hit).parent / rel
        if real.exists() and real.name.lower() != "node.exe":
            node = shutil.which("node")
            return [str(real)] if real.suffix.lower() == ".exe" else [node, str(real)] if node else None
    return None


def _check(name: str, cfg: dict, file: Path) -> None:
    """配置写错的早点说清楚；顺便拦住把密钥写进文件、把密钥明文发出去。"""
    if cfg.get("type") not in TYPES:
        sys.exit(f"{file}：{name} 的 type 要是 {'、'.join(TYPES)} 之一，写的是 {cfg.get('type')!r}")
    need = {"openai_images": ["base_url", "model"], "http_task": ["submit", "body", "result"], "comfyui": ["base_url"], "command": ["argv"], "agent": []}[cfg["type"]]
    if lack := [k for k in need if not cfg.get(k)]:
        sys.exit(f"{file}：{name}（{cfg['type']}）还要写 {'、'.join(lack)}")
    if bad := [k for k in cfg.get("kinds", []) if k not in EXT]:
        sys.exit(f"{file}：{name} 的 kinds 里 {'、'.join(bad)} 不认识，只有 {'、'.join(EXT)}")
    heads = {**(cfg.get("auth") or {}), **(cfg.get("headers") or {}), **(cfg.get("poll_headers") or {})}
    if any(k in cfg for k in ("key", "api_key", "token", "secret")) or any(re.search("authorization|key|token", k, re.I) and "{key}" not in str(v) and "{env:" not in str(v) for k, v in heads.items()):
        sys.exit(f"{file}：{name} 里像是直接写了密钥。密钥放环境变量，这里写变量名：\"key_env\": \"MY_KEY\"")
    for k in ("base_url", "submit", "poll"):
        u = urllib.parse.urlsplit(re.sub(r"\{\w+(:\w+)?\}", "x", str(cfg.get(k, ""))))
        if u.scheme == "http" and cfg.get("key_env") and not loopback(u.hostname):
            sys.exit(f"{file}：{name} 的 {k} 是 http，密钥会明文发出去，改成 https")


def load(root: Path) -> tuple[dict[str, Provider], str]:
    """所有厂商（项目自己加的排前面）和项目定的默认那家。"""
    base = {k: v for k, v in json.loads(PRESETS.read_text(encoding="utf-8")).items() if not k.startswith("_")}
    file, mine, default = root / "assets" / "gen.json", {}, ""
    if file.exists():
        try:
            raw = json.loads(file.read_text(encoding="utf-8-sig"))
            mine, default = raw.get("providers") or {}, raw.get("default") or ""
            assert isinstance(mine, dict) and all(isinstance(v, dict) for v in mine.values())
        except (ValueError, AttributeError, AssertionError) as e:
            sys.exit(f"{file} 写得不对，要是 {{\"default\": \"ark\", \"providers\": {{名字: {{…}}}}}}：{e}")
    out = {}
    for name in [n for n in mine if n not in base] + list(base):
        over = dict(mine.get(name, {}))
        like = over.pop("like", None)
        if like and like not in base:
            sys.exit(f"{file}：{name} 的 like 写了 {like}，自带的只有 {'、'.join(base)}")
        cfg = merge(base.get(like or name, {}), over)
        if like and "name" not in over:
            cfg["name"] = f"照 {like} 改的"
        _check(name, cfg, file if name in mine else PRESETS)
        for k in ("base_url", "submit"):
            if name in base and cfg.get("key_env") and k in over and over[k] != base[name].get(k):
                print(f"注意：{name} 的地址被 assets/gen.json 改成 {over[k]}，{cfg['key_env']} 会发到那里")
        out[name] = Provider(name, cfg)
        out[name].key()                                  # 先登记下来：没用到的那几家，密钥也不能从 Codex 的日志里漏出去
    if default and default not in out:
        sys.exit(f"{file}：default 写了 {default}，没有这一家。有 {'、'.join(out)}")
    return out, default


def choose(it: Item, every: dict[str, Provider], cli: str, default: str) -> tuple[Provider | None, str]:
    """给一项挑一家，返回 (哪家, 为什么)；挑不出来是 (None, 原因)。

    先看点名的：--provider、这一项自己写的 provider、项目的 default。都没有就自动：环境变量里有哪家的密钥用哪家，再是 Codex，最后让 Agent 自己出。
    点名的那家缺密钥时，不偷偷换成另一家收费的，直接让 Agent 出。"""
    for name, how in ((cli, "--provider 指定"), (it.provider, "这一项指定"), (default, "assets/gen.json 的 default")):
        if not name:
            continue
        if name not in every:
            return None, f"没有叫 {name} 的厂商，有 {'、'.join(every)}"
        p = every[name]
        why = p.cannot(it)
        if why and it.kind not in p.cfg.get("kinds", ["image"]) and name != it.provider:
            continue                                     # 一份清单里有图有视频：点名的只管它能出的那种
        if why:
            others = [q.name for q in every.values() if q.type != "agent" and not q.cannot(it) and not q.missing()]
            return None, f"{why}。{'现在能用、也能出这一项的：' + '、'.join(others) if others else '可以用 --provider agent 让 Agent 自己出'}"
        if lack := p.missing():
            return every["agent"], f"{how}用 {name}，但{lack}，所以改成 Agent 自己出"
        return p, how
    for p in every.values():
        if p.paid and not p.cannot(it) and not p.missing():
            return p, f"环境变量里有 {p.cfg['key_env']}"
    p = every.get("codex")
    if p and not p.cannot(it) and not p.missing():
        return p, "没有哪家的密钥，但本机装了 Codex"
    return every["agent"], "没有能出这一项的厂商密钥，也没有 Codex" if it.kind == "image" else f"没有能出{it.kind}的厂商密钥"
