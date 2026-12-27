#!/usr/bin/env python3
# 在 AI_debate 站点配置中插入 /video/ 静态托管 location。
# 幂等：重复执行不会重复插入。
import io
import sys

CONF = "/www/server/panel/vhost/nginx/node_AI_debate.conf"
MARK = "# VIDEO-HOSTING-START"
ANCHOR = "# HTTP反向代理相关配置开始 >>>"

BLOCK = """    # VIDEO-HOSTING-START 视频托管（静态文件，sendfile 零拷贝）
    location /video/ {
        alias /www/wwwroot/video_hosting/;
        index index.html;

        sendfile on;
        tcp_nopush on;

        # 支持 Range 请求，播放器拖动进度条时只取需要的片段
        add_header Accept-Ranges bytes;
        # location 内的 add_header 会屏蔽 server 级的，这里补回 HSTS
        add_header Strict-Transport-Security "max-age=31536000";

        access_log /www/wwwlogs/video_hosting.log;
    }
    # VIDEO-HOSTING-END

"""

with io.open(CONF, "r", encoding="utf-8") as f:
    conf = f.read()

if MARK in conf:
    print("SKIP: 配置已存在，无需重复插入")
    sys.exit(0)

if ANCHOR not in conf:
    print("ERROR: 找不到插入锚点，配置未修改")
    sys.exit(1)

idx = conf.index(ANCHOR)
# 回退到该行的行首，保证插入的块独立成行
line_start = conf.rfind("\n", 0, idx) + 1
patched = conf[:line_start] + BLOCK + conf[line_start:]

with io.open(CONF, "w", encoding="utf-8") as f:
    f.write(patched)

print("OK: 已插入 /video/ location")
