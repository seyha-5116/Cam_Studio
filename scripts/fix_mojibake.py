# One-off utility: repaired mojibake in frontend text files and wrote .bak copies; needed only for the old corrupted source tree.
import pathlib, re

ROOT = pathlib.Path(r"D:\Cam_Studio\frontend")
EXT = {".ts", ".tsx", ".js", ".jsx", ".json", ".css", ".md"}
SKIP = {"node_modules", ".next"}
BAD = re.compile(r"[áâ][žŸ]")

def fix(s):
    out = bytearray()
    for ch in s:
        try:
            out += ch.encode("cp1252")
        except UnicodeEncodeError:
            out += bytes([ord(ch)]) if ord(ch) < 256 else ch.encode("utf-8")
    return out.decode("utf-8", errors="replace")

for p in ROOT.rglob("*"):
    if not p.is_file() or p.suffix not in EXT or SKIP & set(p.parts):
        continue
    try:
        lines = p.read_text(encoding="utf-8").split("\n")
    except Exception:
        continue
    changed = False
    for i, line in enumerate(lines):
        if BAD.search(line):
            new = fix(line)
            if "\ufffd" not in new:
                lines[i] = new
                changed = True
            else:
                print("SKIPPED (fix by hand):", p, i + 1)
    if changed:
        p.with_suffix(p.suffix + ".bak").write_text("\n".join(lines), encoding="utf-8")  # backup of fixed copy
        p.write_text("\n".join(lines), encoding="utf-8")
        print("Fixed:", p)