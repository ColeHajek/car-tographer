"""Pre-publish scan: secrets, env files, personal info. Exit 1 on any finding.
Run: py -I scripts/privacy_scan.py   (scans tracked + untracked files, skips node_modules/dist/.git)"""
import os, re, sys
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SKIP_DIRS = {".git", "node_modules", "dist", ".venv", "__pycache__", "runs"}
BIN = {".png", ".jpg", ".jpeg", ".gif", ".ico", ".woff", ".woff2", ".ttf", ".pdf", ".zip", ".webp"}
PERSONAL_FILE = os.path.join(ROOT, "scripts", ".personal_terms.local.txt")  # gitignored; one term per line
SECRET = [
    (r"sk-ant-[A-Za-z0-9_\-]{10,}", "Anthropic key"), (r"sk-[A-Za-z0-9]{20,}", "OpenAI-style key"),
    (r"AKIA[0-9A-Z]{16}", "AWS key"), (r"gh[pousr]_[A-Za-z0-9]{30,}", "GitHub token"),
    (r"xox[abprs]-[A-Za-z0-9-]{10,}", "Slack token"), (r"AIza[0-9A-Za-z_\-]{30,}", "Google API key"),
    (r"-----BEGIN [A-Z ]*PRIVATE KEY-----", "private key"),
    (r"(?i)(api[_-]?key|secret|token|password)\s*[:=]\s*['\"][^'\"\s]{12,}['\"]", "hard-coded secret"),
]
PII = [
    (r"[A-Za-z0-9._%+-]+@(?!example\.(com|org)|users\.noreply\.github\.com|anthropic\.com)[A-Za-z0-9.-]+\.[a-z]{2,}", "email address"),
    (r"(?i)[A-Z]:[\\/]+Users[\\/]+[^\\/\s\"']+", "Windows user path"), (r"/home/[a-z][a-z0-9_-]+/", "home path"),
    (r"/Users/[A-Za-z][^/\s]+/", "mac user path"),
    (r"\(?\b[2-9]\d{2}\)?[-. ]?(?!555)\d{3}[-. ]?\d{4}\b", "phone number (non-555)"),
    (r"(?i)claude\.ai/code/session_|claude-session:", "session link"),
]
terms = []
if os.path.exists(PERSONAL_FILE):
    terms = [t.strip() for t in open(PERSONAL_FILE, encoding="utf-8") if t.strip() and not t.startswith("#")]
hits = 0
ONLY = {os.path.normcase(os.path.abspath(a)) for a in sys.argv[1:]}  # optional: scan only these files (pre-commit)
for dp, dns, fns in os.walk(ROOT):
    dns[:] = [d for d in dns if d not in SKIP_DIRS]
    for fn in fns:
        p = os.path.join(dp, fn); rel = os.path.relpath(p, ROOT)
        if ONLY and os.path.normcase(os.path.abspath(p)) not in ONLY:
            continue
        if rel.replace("\\", "/") in ("scripts/.personal_terms.local.txt", "scripts/privacy_scan.py"):
            continue
        if re.match(r"\.env(\..*)?$", fn) or fn.endswith((".pem", ".key")):
            print(f"FILE  {rel}: secret-type file"); hits += 1; continue
        if os.path.splitext(fn)[1].lower() in BIN:
            continue
        try:
            text = open(p, encoding="utf-8", errors="ignore").read()
        except OSError:
            continue
        for i, line in enumerate(text.splitlines(), 1):
            for pat, what in SECRET + PII:
                if re.search(pat, line):
                    if what == "phone number (non-555)" and re.search(r"(?i)(vin|msrp|seed|\d{5,}\.\d|lat|lng|\"id\"|localhost|ipv4|127\.|0x7f|privacy-scan: ignore)", line):
                        continue
                    print(f"{what:22s} {rel}:{i}: {line.strip()[:120]}"); hits += 1
            # directory/*.json: public business facts from open data; personal-terms check would just punch a revealing hole
            _r = rel.replace("\\", "/")
            if _r.endswith(".json") and (_r.startswith("directory/") or _r.startswith("engine/geo/") or _r.startswith("web/public/data/")):
                continue
            for t in terms:
                if re.search(r"(?<![A-Za-z0-9])" + re.escape(t) + r"(?![A-Za-z0-9])", line, re.I):
                    print(f"{'PERSONAL TERM':22s} {rel}:{i}: matches a personal term"); hits += 1
print(f"\n{hits} finding(s)." if hits else "\nclean: no secrets or personal info found.")
sys.exit(1 if hits else 0)
