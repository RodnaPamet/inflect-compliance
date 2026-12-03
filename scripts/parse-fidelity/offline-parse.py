# One parse, inside a docling container started with NO network
# (ragflow.md 1.3: production's `parser` network is internal, so the models a
# parse needs must already be in the image). Run by the Parse fidelity workflow:
#
#   docker exec -i docling-offline python -c "$(cat offline-parse.py)" < scan.png
#
# The document arrives on stdin; the request is the app client's v1 shape
# (src/lib/ai/parsing/docling-provider.ts). Prints the HTTP status and whether
# a document came back, never its text. Exits non-zero unless it did.
import base64
import json
import sys
import urllib.request

body = json.dumps({
    "options": {"to_formats": ["json"]},
    "sources": [{"kind": "file", "base64_string": base64.b64encode(sys.stdin.buffer.read()).decode(), "filename": "document.png"}],
    "target": {"kind": "inbody"},
}).encode()
req = urllib.request.Request("http://127.0.0.1:5001/v1/convert/source", data=body, headers={"Content-Type": "application/json"})
with urllib.request.urlopen(req, timeout=600) as res:
    status = res.status
    doc = json.load(res)
ok = status == 200 and doc.get("status") == "success" and bool((doc.get("document") or {}).get("json_content"))
print(f"offline parse: HTTP {status}, status {doc.get('status')}, document {'returned' if ok else 'missing'}")
sys.exit(0 if ok else 1)
