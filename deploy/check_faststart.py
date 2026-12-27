#!/usr/bin/env python3
# 检查 mp4 的 moov atom 是否在 mdat 之前（faststart）。
# moov 在文件末尾时，浏览器必须下载完整个文件才能开始播放。
import struct
import sys

path = sys.argv[1]

with open(path, "rb") as f:
    offset = 0
    order = []
    while True:
        f.seek(offset)
        header = f.read(8)
        if len(header) < 8:
            break
        size = struct.unpack(">I", header[:4])[0]
        atom = header[4:8].decode("latin-1")
        if size == 1:                      # 64 位长度
            size = struct.unpack(">Q", f.read(8))[0]
        elif size == 0:                    # 延伸到文件末尾
            order.append((atom, offset, "到文件末尾"))
            break
        order.append((atom, offset, size))
        if size < 8:
            break
        offset += size

for atom, off, size in order:
    print("  atom=%-6s offset=%-12d size=%s" % (atom, off, size))

names = [a for a, _, _ in order]
print()
if "moov" not in names:
    print("RESULT: 未找到 moov atom，文件可能不是标准 mp4")
elif "mdat" not in names:
    print("RESULT: 未找到 mdat atom")
elif names.index("moov") < names.index("mdat"):
    print("RESULT: FASTSTART OK —— moov 在 mdat 之前，可以边下边播，秒开")
else:
    print("RESULT: NEEDS FASTSTART —— moov 在文件末尾，浏览器必须下完整个文件才能开播")
