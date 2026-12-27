"""Package only the compiled application and deployment templates, even on Windows."""
from pathlib import Path
import tarfile

root = Path(__file__).resolve().parent.parent
files = [
    "package.json", "package-lock.json", "dist/index.html",
    "deploy/README.md", "deploy/debate.env.example",
    "deploy/debate.service", "deploy/nginx-api.conf",
]
for ext in ("css", "js"):
    asset, = (root / "dist" / "assets").glob(f"index-*.{ext}")
    files.append(asset.relative_to(root).as_posix())

modules = [
    "account", "auth", "config", "database", "dashscope", "index", "ipv4Fetch",
    "limits", "password", "paths", "speech", "debates/store", "kb/decision",
    "kb/grepRetrieval", "kb/keyword", "kb/llmKeyword", "kb/store", "ocr/paddleOcrClient",
]
files.extend(f"server/dist/{name}.js" for name in modules)
for name in files:
    source = root / name
    if not source.is_file() or source.resolve() != source:
        raise ValueError(name)

archive = root / "debate-release.tar.gz"
with tarfile.open(archive, "w:gz", format=tarfile.USTAR_FORMAT) as tar:
    for name in files:
        source = root / name
        info = tarfile.TarInfo(name)
        info.mode = 0o644
        info.size = source.stat().st_size
        info.mtime = int(source.stat().st_mtime)
        with source.open("rb") as data:
            tar.addfile(info, data)
with tarfile.open(archive, "r:gz") as tar:
    assert tar.getnames() == files
    for info in tar:
        assert info.isfile() and info.mode == 0o644
        assert tar.extractfile(info).read() == (root / info.name).read_bytes()
print(f"{archive.name} - verified {len(files)} files")
