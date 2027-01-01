#!/usr/bin/env python3
"""Fail-closed candidate distribution gate; no override or publish code."""
import json
import pathlib
import sys

status = pathlib.Path(__file__).with_name("STATUS.json")
data = json.loads(status.read_text())
if data.get("schema") != 1 or data.get("redistribution_ready") is not False:
    raise SystemExit("REFUSED: uncertain or changed gate; independent review needed")
blockers = data.get("blockers")
if not isinstance(blockers, list) or not blockers:
    raise SystemExit("REFUSED: missing independently reviewed correspondence evidence")
print("BLOCKED: binary publication/redistribution NOT authorized by source audit", file=sys.stderr)
for b in blockers:
    print("- " + b, file=sys.stderr)
raise SystemExit(3)
