#!/usr/bin/env python3
# nginx 的 static 模块本来就会输出 Accept-Ranges: bytes，
# 手动再加一次会让响应里出现重复的头，这里去掉手动那行。
import io

CONF = "/www/server/panel/vhost/nginx/node_AI_debate.conf"
DROP = [
    "        # 支持 Range 请求，播放器拖动进度条时只取需要的片段\n",
    "        add_header Accept-Ranges bytes;\n",
]

with io.open(CONF, "r", encoding="utf-8") as f:
    lines = f.readlines()

out = [ln for ln in lines if ln not in DROP]

if len(out) == len(lines):
    print("SKIP: 没有找到需要删除的行")
else:
    with io.open(CONF, "w", encoding="utf-8") as f:
        f.writelines(out)
    print("OK: 已移除 %d 行重复的 add_header" % (len(lines) - len(out)))
