"""用 Codex 内置生图批量出图。现在只是 tools/gen.py 的一个入口，等于 gen.py --provider codex --jobs 5，清单格式一样；新项目直接用 gen.py，能换别家。

  python tools/codex_gen.py [names...] [--file assets/prompts.json] [--list] [--jobs 5]

已存在的 out 会跳过（重出就先删掉）。每张图的完整提示词和 Codex 日志写在 prompts 文件旁边的 _codex/<name>.txt / .log。
本机没装 Codex 时不报错，改成打印一份待生成清单，让正在用的 Agent 自己出。

道具贴纸：_style 写明单个物体、居中、四周留足空白、纯白（#ffffff）底，out 写 art/raw/<名>.png；
出完跑 tools/assets/props.py <名> 抠成透明贴纸 + 轮廓（assets/props/<名>.png / .json）。
"""
import sys

from gen.cli import main

if __name__ == "__main__":
    main(["--provider", "codex", "--jobs", "5", *sys.argv[1:]], __doc__, "_codex")
