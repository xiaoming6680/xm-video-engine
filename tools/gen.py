"""按一份清单批量出素材（图为主，视频、声音、三维也能接）。用哪家的生图都行：国内外的接口、本机 ComfyUI、Codex，都没有就让正在用的 Agent 自己出。

要什么写在一个 JSON 里（默认 assets/prompts.json），每张图一项：
  {
    "_style": "统一风格描述，拼在每条新图提示词后面（画风、光线……），视频、声音不拼",
    "bg_city":  {"out": "assets/bg/city.png", "prompt": "A night city seen from above ...", "size": "Wide 16:9, 1920x1080."},
    "ch_front": {"out": "assets/char/front.png", "prompt": "...", "ref": "assets/char/sheet.png", "transparent": true},
    "ch_jump":  {"out": "assets/char/jump.png", "edit": "Edit the attached image: ...", "ref": "assets/char/front.png"}
  }
  prompt = 新图（拼上 _style）；edit = 改图（原样发送，要有 ref）。ref 是一张参考图或几张的列表（提示词里写明哪张管什么）。
  size 里写上宽x高，会按这家的规则换算。参考图是清单里别的项要出的，自动排在它后面；另有先后用 after 写名字。
  transparent = 要透明底：能直接出的直接要，不能的自动画在纯绿底上再抠（角色身上有绿色就写 "#ff00ff" 换品红底）。
  provider = 这一项用哪家。kind = image（默认）、video、audio、model3d。options = 原样加进请求的字段，如 {"duration": 6}。

  python tools/gen.py [名字…] [--file assets/prompts.json] [--provider ark] [--jobs 3]
  python tools/gen.py --providers     # 有哪些厂商、现在哪些能用、差什么
  python tools/gen.py --dry-run       # 只看会用哪家、发什么，不联网
  python tools/gen.py --list          # 哪些已经有了

用哪家：--provider > 这一项的 provider > assets/gen.json 的 default > 自动。自动是环境变量里有哪家的密钥就用哪家，再是 Codex，再没有就写一份
待生成清单打印出来：Agent 用自带的生图工具逐张出、存到写明的路径，再跑一遍同一个命令验收。挑了谁、为什么会说一句。
密钥只从环境变量读，不进文件和日志。换型号、改地址、加一家：写 assets/gen.json，字段说明在 tools/gen_providers.json 开头。

已存在的 out 会跳过（重出就先删掉）。提示词全文、日志、抠底前的原图在清单旁边的 _gen/ 里。一张没出成不影响别的，最后列出哪几张、为什么、怎么办。
退出码：0 都齐了，1 有没出成的，3 在等 Agent 自己出。
"""
from gen.cli import main

if __name__ == "__main__":
    main(doc=__doc__)
