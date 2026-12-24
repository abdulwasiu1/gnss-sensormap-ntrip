"""Build the two extension packages and verify the contents before release."""
import base64
import hashlib
import json
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED

root = Path(__file__).resolve().parent
source = root / "extension"
out = root / "downloads"
out.mkdir(exist_ok=True)
manifest = json.loads((source / "manifest.json").read_text(encoding="utf-8"))
version = manifest["version"]
installer = out / "GNSS-NTRIP-Companion-Setup.exe"
if not installer.is_file():
    raise SystemExit("Run build.ps1 first.")

key = (root / "tests/unpacked-public-key.txt").read_text().strip()
digest = hashlib.sha256(base64.b64decode(key, validate=True)).hexdigest()
local_id = "".join(chr(97 + int(c, 16)) for c in digest[:32])
for file in ("Setup.cs", "Bridge.cs"):
    if local_id not in (root / "companion" / file).read_text(encoding="utf-8"):
        raise ValueError("Local extension ID does not match the companion")

files = [p for p in sorted(source.rglob("*")) if p.is_file()]
for p in files:
    if p.suffix.lower() in {".exe", ".zip", ".pyc", ".dat", ".key", ".pem", ".pfx", ".log", ".csv", ".rtcm3"}:
        raise ValueError(f"Unexpected extension file {p.name}")
assets = [installer]
for variant in ("Unpacked", "WebStore"):
    path = out / f"GNSS-CORS-SensorMap-{version}-{variant}.zip"
    metadata = manifest.copy()
    if variant == "Unpacked":
        metadata["key"] = key
    with ZipFile(path, "w", ZIP_DEFLATED, compresslevel=9) as archive:
        for file in files:
            name = file.relative_to(source).as_posix()
            content = file.read_bytes()
            if name == "manifest.json":
                content = json.dumps(metadata, indent=2).encode()
            archive.writestr(name, content)
    with ZipFile(path) as archive:
        if archive.testzip() or json.loads(archive.read("manifest.json")) != metadata:
            raise ValueError(f"Cannot verify {path.name}")
        for name in [metadata["background"]["service_worker"], metadata["action"]["default_popup"],
                     *metadata["icons"].values(), "ntrip/index.html", "ntrip/quality.js", "ntrip/series.js"]:
            archive.getinfo(name)
    assets.append(path)
    print(path.name, len(files), "files verified")
(out / "SHA256SUMS.txt").write_text(
    "".join(f"{hashlib.sha256(p.read_bytes()).hexdigest()}  {p.name}\n" for p in assets),
    encoding="ascii", newline="\n")
