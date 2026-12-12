#!/usr/bin/env python3
"""Builds the Chrome Web Store upload.

    python scripts/package.py

Writes dist/fillup-<version>.zip (upload this) and dist/fillup-<version>/ (the same files,
unpacked, for testing). Fails if the manifest is invalid for the store, a referenced file is
missing, or something that should not ship (tests, node_modules, remote code) would be included.
"""
import hashlib
import json
import re
import shutil
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RUNTIME = ["manifest.json", "background.js", "content.js", "lib", "popup", "icons"]
ALLOWED_SUFFIXES = {".json", ".js", ".html", ".css", ".png"}
FIXED_TIME = (2026, 1, 1, 0, 0, 0)  # reproducible zips


def fail(msg):
    print(f"ERROR: {msg}", file=sys.stderr)
    sys.exit(1)


def collect_files():
    files = []
    for entry in RUNTIME:
        p = ROOT / entry
        if p.is_dir():
            files += sorted(f for f in p.rglob("*") if f.is_file())
        elif p.is_file():
            files.append(p)
        else:
            fail(f"missing {entry}")
    for f in files:
        if f.suffix not in ALLOWED_SUFFIXES:
            fail(f"unexpected file type in package: {f.relative_to(ROOT).as_posix()}")
    return files


def check_manifest(m):
    if m.get("manifest_version") != 3:
        fail("manifest_version must be 3")
    if not re.fullmatch(r"\d+(\.\d+){0,3}", m.get("version", "")):
        fail("version must be 1-4 dot-separated integers")
    if not 0 < len(m.get("name", "")) <= 75:
        fail("name must be 1-75 characters")
    if len(m.get("description", "")) > 132:
        fail("description must be at most 132 characters")
    if "128" not in m.get("icons", {}):
        fail("a 128px icon is required")


def check_references(manifest, files):
    shipped = {f.relative_to(ROOT).as_posix() for f in files}
    refs = [manifest["background"]["service_worker"], manifest["action"]["default_popup"]]
    refs += list(manifest["icons"].values()) + list(manifest["action"].get("default_icon", {}).values())
    for cs in manifest.get("content_scripts", []):
        refs += cs.get("js", []) + cs.get("css", [])
    missing = [r for r in refs if r not in shipped]

    pattern = re.compile(r"""(?:src|href)="([^"#?]+)"|\bfrom\s+'([^']+)'|\bimport\s+'([^']+)'|files:\s*\[\s*'([^']+)'""")
    for f in files:
        if f.suffix not in (".html", ".js"):
            continue
        text = f.read_text(encoding="utf-8")
        for bad in ("eval(", "new Function(", "<script src=\"http"):
            if bad in text:
                fail(f"{f.relative_to(ROOT).as_posix()} contains '{bad}' (remote or dynamic code is not allowed)")
        for m in pattern.finditer(text):
            target = next(g for g in m.groups() if g)
            if re.match(r"^[a-z]+:", target):
                fail(f"{f.relative_to(ROOT).as_posix()} references an external resource: {target}")
            if target.startswith("/_favicon"):
                continue  # served by Chrome
            if m.group(4):  # chrome.scripting files are relative to the extension root
                resolved = target.lstrip("/")
            else:
                resolved = (f.parent / target).resolve().relative_to(ROOT).as_posix()
            if resolved not in shipped:
                missing.append(f"{resolved} (from {f.relative_to(ROOT).as_posix()})")
    if missing:
        fail("referenced files are missing from the package:\n  " + "\n  ".join(missing))


def main():
    manifest = json.loads((ROOT / "manifest.json").read_text(encoding="utf-8"))
    check_manifest(manifest)
    version = manifest["version"]

    pkg = ROOT / "package.json"
    if pkg.exists():
        pkg_version = json.loads(pkg.read_text(encoding="utf-8")).get("version")
        if pkg_version != version:
            fail(f"package.json version {pkg_version} != manifest version {version}")

    files = collect_files()
    check_references(manifest, files)

    dist = ROOT / "dist"
    dist.mkdir(exist_ok=True)
    unpacked = dist / f"fillup-{version}"
    if unpacked.exists():
        shutil.rmtree(unpacked)
    zip_path = dist / f"fillup-{version}.zip"

    with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for f in sorted(files, key=lambda p: p.relative_to(ROOT).as_posix()):
            arc = f.relative_to(ROOT).as_posix()  # forward slashes, manifest at the root
            info = zipfile.ZipInfo(arc, date_time=FIXED_TIME)
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            data = f.read_bytes()
            z.writestr(info, data)
            target = unpacked / arc
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)

    with zipfile.ZipFile(zip_path) as z:
        names = z.namelist()
        if "manifest.json" not in names or any("\\" in n for n in names):
            fail("zip layout is wrong")
        if z.testzip() is not None:
            fail("zip is corrupt")

    digest = hashlib.sha256(zip_path.read_bytes()).hexdigest()
    total = sum(f.stat().st_size for f in files)
    print(f"Packaged {len(files)} files ({total / 1024:.0f} KB) for FillUp {version}")
    print(f"  upload:   {zip_path.relative_to(ROOT).as_posix()}  ({zip_path.stat().st_size / 1024:.0f} KB)")
    print(f"  unpacked: {unpacked.relative_to(ROOT).as_posix()}/")
    print(f"  sha256:   {digest}")


if __name__ == "__main__":
    main()
