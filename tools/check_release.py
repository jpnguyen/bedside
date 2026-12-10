"""Release guard for bedside. Run before publishing (also installed as the git pre-commit hook).

Fails (exit 1) if the files that would be published:
  - include a file type that isn't on the allow-list (audio, video, images other than PNG, archives, documents...)
  - include private paths, or a data file other than the model's own files
  - contain any string from .private/never-publish.txt (one per line; that file is never committed, and must not be empty)
  - contain a personal folder path (C:\\Users\\..., /Users/..., /home/...) or an e-mail address other than GitHub's noreply ones
  - let the app or its test pages reference an outside address, or use innerHTML / eval-like calls
  - carry a Content Security Policy with any directive or source not on the allow-list below, or load anything before it
  - leave an app file out of the service worker's offline list, or let its cache version drift from the app version
With --staged (the pre-commit hook), staged files are checked as staged, not as they are on disk.
Usage: python tools/check_release.py [--staged]
"""
from __future__ import annotations

import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ALLOWED_EXT = {".html", ".js", ".css", ".md", ".py", ".json", ".webmanifest", ".png", ".bin", ".txt", ".csv"}
ALLOWED_NAMES = {".gitignore", ".gitattributes", ".nojekyll"}
ALLOWED_DATA = {"model/yamnet/yamnet_class_map.csv", "model/yamnet/model.json", "manifest.webmanifest"}
BINARY_EXT = {".png", ".bin"}
APP_FILES = ["index.html", "sw.js", "manifest.webmanifest", "app.css"]
CODE_BAN = [r"\.innerHTML\b", r"\.outerHTML\b", r"insertAdjacentHTML", r"document\.write", r"\beval\s*\(", r"new\s+Function\s*\("]
# Every CSP directive and source the pages may use (same list as the unit test in tests/tests.js).
CSP_ALLOWED = {
    "default-src": {"'none'"}, "script-src": {"'self'"}, "style-src": {"'self'"}, "img-src": {"'self'"},
    "media-src": {"'self'", "blob:"}, "connect-src": {"'self'"}, "worker-src": {"'self'"}, "manifest-src": {"'self'"},
    "base-uri": {"'none'"}, "form-action": {"'none'"}, "object-src": {"'none'"},
}
CSP_REQUIRED = {"default-src", "script-src", "connect-src", "base-uri", "form-action", "object-src"}
OK_URLS = {"http://www.w3.org/2000/svg"}


def git(*args: str) -> str:
    return subprocess.run(["git", *args], cwd=ROOT, capture_output=True, text=True, check=True).stdout


def published_files(staged: bool) -> tuple[list[str], set[str]]:
    """The files that would be published, and which of them should be read from the index (staged) rather than disk."""
    if staged:
        changed = set(git("diff", "--cached", "--name-only", "--diff-filter=ACMR").split("\n")) - {""}
        files = set(git("ls-files").split("\n")) - {""}
        files |= changed
        return sorted(files), changed
    files = set(git("ls-files", "--cached", "--others", "--exclude-standard").split("\n")) - {""}
    return sorted(f for f in files if (ROOT / f).is_file()), set()


def read_bytes(f: str, from_index: bool) -> bytes:
    if from_index:
        return subprocess.run(["git", "show", f":{f}"], cwd=ROOT, capture_output=True, check=True).stdout
    return (ROOT / f).read_bytes()


def check_csp(html_name: str, t: str, errors: list[str]) -> None:
    m = re.search(r'Content-Security-Policy" content="([^"]+)"', t)
    if not m:
        errors.append(f"no Content Security Policy in {html_name}")
        return
    seen = set()
    for part in [p.strip() for p in m.group(1).split(";") if p.strip()]:
        name, *srcs = part.split()
        if name not in CSP_ALLOWED:
            errors.append(f"CSP in {html_name}: directive not on the allow-list: {name}")
            continue
        seen.add(name)
        for s in srcs:
            if s not in CSP_ALLOWED[name]:
                errors.append(f"CSP in {html_name}: source not allowed in {name}: {s}")
    for d in CSP_REQUIRED - seen:
        errors.append(f"CSP in {html_name}: missing {d}")
    first_load = min([i for i in (t.find("<script"), t.find("<link")) if i >= 0] or [len(t)])
    if t.find("Content-Security-Policy") > first_load:
        errors.append(f"CSP in {html_name} comes after a script or stylesheet")
    if re.search(r"<script(?![^>]*\bsrc=)[^>]*>", t):
        errors.append(f"inline script in {html_name}")
    if re.search(r"\son[a-z]+=", t):
        errors.append(f"inline event handler in {html_name}")


def main() -> int:
    staged = "--staged" in sys.argv
    files, from_index = published_files(staged)
    errors: list[str] = []
    texts: dict[str, str] = {}

    for f in files:
        p = Path(f)
        if f.startswith(".private/") or "/.private/" in f or f.startswith(".claude/") or "/.claude/" in f:
            errors.append(f"private path would be published: {f}")
        ext = p.suffix.lower()
        if p.name not in ALLOWED_NAMES and ext not in ALLOWED_EXT:
            errors.append(f"file type not on the allow-list: {f}")
        if ext in {".csv", ".json"} and f not in ALLOWED_DATA:
            errors.append(f"data file not on the allow-list: {f}")
        if ext == ".bin" and not f.startswith("model/"):
            errors.append(f".bin file outside model/: {f}")
        try:
            data = read_bytes(f, f in from_index)
        except (OSError, subprocess.CalledProcessError):
            continue  # deleted in the index
        if len(data) > 5 * 1024 * 1024:
            errors.append(f"file over 5 MB: {f}")
        if ext not in BINARY_EXT:
            texts[f] = data.decode("utf-8", errors="replace")

    np_file = ROOT / ".private" / "never-publish.txt"
    never = []
    if np_file.exists():
        never = [ln.strip() for ln in np_file.read_text(encoding="utf-8").splitlines() if ln.strip() and not ln.startswith("#")]
    if not never:
        errors.append(".private/never-publish.txt is missing or empty (the list of personal strings to block)")

    home_path = re.compile(r"(?:[A-Za-z]:)?[\\/]+(?:Users|home)[\\/]+[A-Za-z0-9._ -]+[\\/]", re.I)
    email = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")
    for f, t in texts.items():
        for s in never:  # every text file, vendor and model included
            if re.search(r"(?<![A-Za-z0-9])" + re.escape(s) + r"(?![A-Za-z0-9])", t, re.I):
                errors.append(f"blocked personal string in {f}")
        if f.startswith(("vendor/", "LICENSES/")):
            continue  # third-party text: checked for personal strings only
        if home_path.search(t):
            errors.append(f"personal folder path in {f}")
        for m in email.findall(t):
            if not m.endswith("@users.noreply.github.com") and m != "noreply@anthropic.com":
                errors.append(f"e-mail address in {f}: {m}")

    pages = [f for f in texts if (f.startswith("js/") and f.endswith(".js")) or f in APP_FILES or (f.startswith("tests/") and f.endswith((".html", ".js", ".css")))]
    for f in pages:
        t = texts[f]
        for u in re.findall(r"(?:https?|wss?|ftp)://[^\s'\"`)]+", t):
            if u not in OK_URLS:
                errors.append(f"outside address in {f}: {u}")
        if re.search(r"""(?:src=|href=|url\(|['"`])\s*//[A-Za-z0-9]""", t):
            errors.append(f"protocol-relative (//host) address in {f}")
        if f.endswith(".js"):
            for pat in CODE_BAN:
                if re.search(pat, t):
                    errors.append(f"banned call {pat} in {f}")

    for f in [f for f in texts if f.endswith(".html")]:
        check_csp(f, texts[f], errors)

    sw = texts.get("sw.js", "")
    for f in files:
        if f.startswith(("js/", "icons/", "model/")) and not f.endswith(".py") and f"'{f}'" not in sw:
            errors.append(f"service worker does not cache {f}")
    swv = re.search(r"const VERSION = 'bedside-v([0-9.]+)'", sw)
    appv = re.search(r"export const VERSION = '([0-9.]+)'", texts.get("js/app.js", ""))
    if not swv or not appv or swv.group(1) != appv.group(1):
        errors.append("sw.js cache VERSION must be 'bedside-v' + the VERSION in js/app.js (bump both for every release)")

    email_cfg = subprocess.run(["git", "config", "user.email"], cwd=ROOT, capture_output=True, text=True).stdout.strip()
    if not email_cfg.endswith("@users.noreply.github.com"):
        errors.append("git user.email is not a GitHub noreply address")

    if errors:
        print("RELEASE CHECK FAILED:")
        for e in sorted(set(errors)):
            print("  -", e)
        return 1
    print(f"release check passed ({len(files)} files)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
