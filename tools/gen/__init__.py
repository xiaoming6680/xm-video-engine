"""素材生成入口 tools/gen.py 的零件。用法看 tools/gen.py 开头。

  spec.py      读 prompts.json：要什么、存哪、先后、尺寸
  config.py    厂商预设（tools/gen_providers.json）加项目的 assets/gen.json，选哪一家
  adapters.py  五种适配器：openai_images、http_task、comfyui、command、agent
  net.py       发请求、下载、重试、给错误分类、密钥打码
  image.py     验图、转格式、抠掉纯色底
  cli.py       命令行：排先后、并发、最后的报告
"""
