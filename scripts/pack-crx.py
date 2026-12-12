#!/usr/bin/env python3
"""Packs the built extension into a signed CRX file for sideloading.

    npm run crx              (runs scripts/package.py first, then this script)

Writes dist/fillup-<version>.crx from dist/fillup-<version>/, signed with keys/fillup-crx.pem.
The first run creates that key. Keep it private and back it up: it fixes the extension's ID,
and a CRX signed with another key installs as a different extension, with an empty vault.

Chrome on Windows and macOS installs extensions only from the Chrome Web Store, and Edge's
documentation lists no way to install a local CRX on Windows. On those systems use
"Load unpacked" or the Chrome Web Store instead (see README.md).

The browser's own packer (--pack-extension) does the signing, so the file is a standard CRX3.
Set BROWSER=<path to chrome or msedge> to choose the browser.
"""
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
KEY = ROOT / "keys" / "fillup-crx.pem"
BROWSERS = [
    r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Google\Chrome\Application\chrome.exe",
    r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
    os.path.expandvars(r"%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe"),
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
]


def fail(message):
    sys.exit(f"pack-crx: {message}")


def varint(buf, i):
    value = shift = 0
    while True:
        byte = buf[i]
        i += 1
        value |= (byte & 0x7F) << shift
        shift += 7
        if not byte & 0x80:
            return value, i


def fields(buf):
    """Yields (field number, bytes) for each length-delimited field of a protobuf message."""
    i = 0
    while i < len(buf):
        key, i = varint(buf, i)
        if key & 7 == 2:
            size, i = varint(buf, i)
            yield key >> 3, buf[i:i + size]
            i += size
        elif key & 7 == 0:
            _, i = varint(buf, i)
        else:
            raise ValueError("unexpected protobuf wire type")


def extension_id(crx):
    """Checks the CRX3 header and returns the extension ID it declares."""
    if crx[:4] != b"Cr24" or int.from_bytes(crx[4:8], "little") != 3:
        fail("the output is not a CRX3 file")
    header = crx[12:12 + int.from_bytes(crx[8:12], "little")]
    public_keys, crx_id = [], None
    for number, value in fields(header):
        if number == 2:  # sha256_with_rsa proof: public key and signature
            public_keys += [v for n, v in fields(value) if n == 1]
        elif number == 10000:  # signed header data: the extension's crx_id
            crx_id = next((v for n, v in fields(value) if n == 1), None)
    if not crx_id or not any(hashlib.sha256(k).digest()[:16] == crx_id for k in public_keys):
        fail("the CRX header does not match its signing key")
    return "".join("abcdefghijklmnop"[int(c, 16)] for c in crx_id.hex())


def main():
    version = json.loads((ROOT / "manifest.json").read_text(encoding="utf-8"))["version"]
    src = ROOT / "dist" / f"fillup-{version}"
    crx_path = ROOT / "dist" / f"fillup-{version}.crx"
    generated_key = ROOT / "dist" / f"fillup-{version}.pem"  # where the browser writes a new key
    if not (src / "manifest.json").is_file():
        fail(f"{src} not found. Run python scripts/package.py first.")
    if generated_key.exists():
        fail(f"{generated_key} already exists. Move it to {KEY} to sign with it, or delete it.")
    browser = os.environ.get("BROWSER") or next((b for b in BROWSERS if Path(b).is_file()), None)
    if not browser:
        fail("no Chrome or Edge found. Set BROWSER to the browser's executable.")

    crx_path.unlink(missing_ok=True)
    new_key = not KEY.is_file()
    args = [browser, f"--pack-extension={src}", "--no-message-box", "--no-first-run"]
    if not new_key:
        args.append(f"--pack-extension-key={KEY}")
    # A throwaway profile keeps an already open browser from taking over the command.
    profile = tempfile.mkdtemp(prefix="fillup-pack-")
    try:
        result = subprocess.run(args + [f"--user-data-dir={profile}"], capture_output=True, timeout=120)
    except subprocess.TimeoutExpired:
        fail("the browser did not finish packing within 2 minutes")
    finally:
        shutil.rmtree(profile, ignore_errors=True)
    if result.returncode != 0 or not crx_path.is_file():
        detail = result.stderr.decode(errors="replace").strip()[-500:]
        fail(f"packing failed (exit code {result.returncode}). {detail}")
    if new_key:
        KEY.parent.mkdir(exist_ok=True)
        shutil.move(generated_key, KEY)

    crx = crx_path.read_bytes()
    ext_id = extension_id(crx)
    expected = {p.relative_to(src).as_posix(): p.read_bytes() for p in src.rglob("*") if p.is_file()}
    with zipfile.ZipFile(crx_path) as z:  # the zip follows the CRX header; zipfile skips the header
        packed = {n: z.read(n) for n in z.namelist() if not n.endswith("/")}
    if packed != expected:
        missing, extra = sorted(set(expected) - set(packed)), sorted(set(packed) - set(expected))
        changed = sorted(n for n in set(expected) & set(packed) if expected[n] != packed[n])
        fail(f"the CRX does not match {src}: missing {missing}, extra {extra}, changed {changed}")

    rel = lambda p: p.relative_to(ROOT).as_posix()
    print(f"  crx:      {rel(crx_path)} ({len(crx):,} bytes; same {len(expected)} files as {rel(src)}/)")
    print(f"  sha256:   {hashlib.sha256(crx).hexdigest()}")
    print(f"  id:       {ext_id}")
    print(f"  key:      {rel(KEY)}" + ("  (new: back it up and keep it private)" if new_key else ""))
    print("Note: Chrome on Windows and macOS installs extensions only from the Chrome Web Store. See README.md.")


if __name__ == "__main__":
    main()
