#!/usr/bin/env python3
# 从 mp4 的 moov/mvhd/tkhd/stsd 中提取时长、分辨率、编码格式，并算出平均码率。
import os
import struct
import sys

path = sys.argv[1]
size_bytes = os.path.getsize(path)
data = open(path, "rb").read(4 * 1024 * 1024)   # moov 已在头部，读前 4MB 足够

duration = None
timescale = None
width = height = 0
codecs = []


def walk(buf, start, end, depth=0):
    global duration, timescale, width, height
    off = start
    while off + 8 <= end:
        size = struct.unpack(">I", buf[off:off + 4])[0]
        atom = buf[off + 4:off + 8].decode("latin-1", "replace")
        body = off + 8
        if size == 1:
            size = struct.unpack(">Q", buf[off + 8:off + 16])[0]
            body = off + 16
        if size < 8:
            break
        stop = min(off + size, end)

        if atom == "mvhd":
            ver = buf[body]
            if ver == 0:
                timescale = struct.unpack(">I", buf[body + 12:body + 16])[0]
                duration = struct.unpack(">I", buf[body + 16:body + 20])[0]
            else:
                timescale = struct.unpack(">I", buf[body + 20:body + 24])[0]
                duration = struct.unpack(">Q", buf[body + 24:body + 32])[0]

        elif atom == "tkhd":
            # body 指向 version 字节；width/height 是该 atom 的最后 8 字节
            ver = buf[body]
            base = body + (88 if ver == 1 else 76)
            w = struct.unpack(">I", buf[base:base + 4])[0] >> 16
            h = struct.unpack(">I", buf[base + 4:base + 8])[0] >> 16
            if w * h > width * height:
                width, height = w, h

        elif atom == "stsd":
            n = struct.unpack(">I", buf[body + 4:body + 8])[0]
            p = body + 8
            for _ in range(n):
                esize = struct.unpack(">I", buf[p:p + 4])[0]
                codecs.append(buf[p + 4:p + 8].decode("latin-1", "replace"))
                p += esize

        # 这些是容器型 atom，需要递归进去
        if atom in ("moov", "trak", "mdia", "minf", "stbl", "edts", "udta"):
            walk(buf, body, stop, depth + 1)

        off += size


walk(data, 0, len(data))

secs = (duration / timescale) if duration and timescale else 0
print("文件大小   : %.1f MB (%d 字节)" % (size_bytes / 1024 / 1024, size_bytes))
if secs:
    print("时长       : %d 分 %02d 秒 (%.1f 秒)" % (secs // 60, secs % 60, secs))
print("分辨率     : %d x %d" % (width, height))
print("编码        : %s" % ", ".join(sorted(set(codecs))))
if secs:
    mbps = size_bytes * 8 / secs / 1_000_000
    print("平均码率   : %.2f Mbps" % mbps)
    print()
    print("服务器出口带宽 10 Mbps，按此码率估算：")
    print("  可支撑约 %.1f 人同时流畅播放" % (9.5 / mbps))
    print("  单人完整下载耗时约 %.1f 分钟" % (size_bytes * 8 / 9_500_000 / 60))
