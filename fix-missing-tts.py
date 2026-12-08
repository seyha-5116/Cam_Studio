# -*- coding: utf-8 -*-
"""CamDub - Find and fix sentences missing Khmer TTS audio.
Finds every dialogue segment with Khmer text but no usable TTS audio,
then regenerates TTS for each one via the backend API.
Shows the real error if a line keeps failing.

Usage: fix-missing-tts.py [project_id]
Default project: prj_951721d289
Requires: CamDub backend running on http://127.0.0.1:8000
"""
import json
import sys
import urllib.request
import urllib.error

BASE = "http://127.0.0.1:8000"
PROJECT_ID = sys.argv[1] if len(sys.argv) > 1 else "prj_951721d289"


def api(method, path, body=None):
    url = BASE + path
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(url, data=data, method=method)
    req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=120) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        try:
            detail = json.loads(e.read().decode("utf-8"))
        except Exception:
            detail = {}
        return e.code, detail
    except Exception as e:
        return 0, {"detail": str(e)}


def main():
    print("=" * 64)
    print("CamDub - Fix missing Khmer TTS audio")
    print("Project:", PROJECT_ID)
    print("=" * 64)
    print()

    # 1. Check backend is up
    status, data = api("GET", "/api/projects/%s/segments" % PROJECT_ID)
    if status != 200:
        print("[ERROR] Cannot reach backend or project not found.")
        print("  HTTP status:", status)
        print("  Detail:", data.get("detail", data))
        print()
        print("Make sure CamDub backend is running (start.cmd) and try again.")
        return 1

    segments = data.get("segments", [])
    print("Total segments:", len(segments))

    # 2. Find dialogue segments missing usable TTS audio.
    # Same rule as the export gate: dialogue + has Khmer text + no tts_path
    # or tts_status not "ready".
    missing = []
    for seg in segments:
        if seg.get("non_dialogue"):
            continue
        km = (seg.get("text_km_final") or "").strip()
        if not km:
            continue
        if seg.get("tts_status") == "ready" and seg.get("tts_path"):
            continue
        missing.append(seg)

    print("Dialogue with Khmer text:", sum(
        1 for s in segments
        if not s.get("non_dialogue") and (s.get("text_km_final") or "").strip()
    ))
    print("Missing TTS audio:", len(missing))
    print()

    if not missing:
        print("OK - No segment is missing TTS audio.")
        print("If Export still warns about 1 sentence, refresh the Export page (F5).")
        return 0

    # 3. Show each missing segment, then regenerate its TTS.
    fixed = 0
    still_broken = []
    for seg in missing:
        sid = seg.get("id")
        start = seg.get("start")
        end = seg.get("end")
        km = (seg.get("text_km_final") or "")[:80]
        print("-" * 64)
        print("Segment #%s  (%.3f - %.3f)" % (sid, float(start or 0), float(end or 0)))
        print("  Khmer: %s" % km)
        print("  tts_status: %s  tts_path: %s" % (seg.get("tts_status"), seg.get("tts_path")))
        print("  Regenerating TTS...")
        status, result = api("POST", "/api/segments/%s/tts" % sid, {})
        if status == 200:
            print("  OK - audio ready. duration=%s" % result.get("tts_duration"))
            fixed += 1
        else:
            detail = result.get("detail", result) if isinstance(result, dict) else result
            print("  FAILED - HTTP %s" % status)
            print("  Reason: %s" % detail)
            still_broken.append((sid, detail))

    print()
    print("=" * 64)
    print("Fixed: %d / %d" % (fixed, len(missing)))
    if still_broken:
        print("Still failing:")
        for sid, detail in still_broken:
            print("  - Segment #%s: %s" % (sid, detail))
        print()
        print("Send this whole output to Muse - it shows the real error.")
    else:
        print("All missing audio is now generated.")
        print("Go back to CamDub Export, press F5, then export MP4 + Khmer audio.")
    print("=" * 64)
    return 0 if not still_broken else 2


if __name__ == "__main__":
    sys.exit(main())
