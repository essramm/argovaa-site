"""Rebrand the site from Argovaa to Skale Labs (for the skalelabs.ai copy).

Run from the repo root on the `skalelabs` branch after merging changes from main:
    python3 scripts/rebrand_skalelabs.py
It is safe to run more than once.

Kept on purpose (they point at things that still live under argovaa.com or are
internal keys that must not change): the support/bot email addresses, API key
names, browser storage keys, the Firebase project, and the FinOps and LLM gateway hosts.
"""
import pathlib
import re
import sys

ROOT = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else ".")
SKIP_DIRS = {".git", "node_modules"}
EXTS = {".html", ".js", ".mjs", ".css", ".json", ".md", ".txt", ".py", ".yml", ".yaml", ".xml", ".svg"}

# Things that must stay exactly as they are.
PROTECT = [
    r"[A-Za-z0-9._%+-]+@argovaa\.com",          # working mailboxes
    r"argovaa_[a-z_]+",                          # localStorage keys
    r"argovaa-3df53[A-Za-z0-9._-]*",             # Firebase project
    r"finops\.argovaa\.com", r"llm\.argovaa\.com",  # services that run on argovaa.com
    r"ARGOVAA_[A-Z0-9_]+",                       # API key / env var names stay as is
    r"rebrand_skalelabs\.py",
]

# Ordered replacements, applied to everything else.
REPLACE = [
    (r"https?://(?:www\.)?argovaa\.com/api/", "/api/"),   # call this site's own API
    (r"www\.argovaa\.com", "www.skalelabs.ai"),
    (r"argovaa\.com", "skalelabs.ai"),
    (r"argovaa dot com", "skale labs dot A I"),
    (r"Argovaa AI\b", "Skale Labs"),
    (r"ARGOVAA AI\b", "SKALE LABS"),
    (r"Argovaa(?:'|’)s\b", "Skale Labs’"),
    (r"Argovaa", "Skale Labs"),
    (r"ARGOVAA", "SKALE LABS"),
    (r"com\.argovaa\.", "com.skalelabs."),
    (r"argovaa", "skalelabs"),
]
# Code-style identifiers produced by the generic rules above.
FIXUPS = [
    (r"Skale LabsConfig", "SkaleLabsConfig"),
    (r"Skale LabsPatientAssistant", "SkaleLabsPatientAssistant"),
    (r"new Skale Labs\(", "new SkaleLabs("),
    (r"\{ Skale Labs \}", "{ SkaleLabs }"),
    (r"import Skale Labs\b", "import SkaleLabs"),
    (r"class Skale Labs\b", "class SkaleLabs"),
    (r"from skalelabs import Skale Labs", "from skalelabs import SkaleLabs"),
    (r"= Skale Labs\(", "= SkaleLabs("),
]


def rebrand(text):
    held = []

    def hold(m):
        held.append(m.group(0))
        return f"\x00{len(held) - 1}\x00"

    for pat in PROTECT:
        text = re.sub(pat, hold, text)
    for pat, rep in REPLACE + FIXUPS:
        text = re.sub(pat, rep, text)
    return re.sub(r"\x00(\d+)\x00", lambda m: held[int(m.group(1))], text)


changed = 0
for path in ROOT.rglob("*"):
    if not path.is_file() or path.suffix not in EXTS or SKIP_DIRS & set(path.parts):
        continue
    if path.name == "rebrand_skalelabs.py":
        continue
    old = path.read_text(encoding="utf-8", errors="surrogateescape")
    new = rebrand(old)
    if new != old:
        path.write_text(new, encoding="utf-8", errors="surrogateescape")
        changed += 1
        print("rebranded", path.relative_to(ROOT))
print(f"{changed} files changed")
