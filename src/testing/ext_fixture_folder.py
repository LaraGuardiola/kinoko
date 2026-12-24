#!/usr/bin/env python3
import sys, json, time, os

_next = [0]
def write(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\n")
    sys.stdout.flush()
def action(op, **kw):
    _next[0] += 1
    msg = {"type": "action", "id": _next[0], "op": op}
    msg.update(kw)
    write(msg)
    line = sys.stdin.readline()
    try:
        return bool(json.loads(line).get("ok", False))
    except Exception:
        return False
def respond(ok=True, result=None, error=None):
    msg = {"type": "response", "ok": ok, "result": result}
    if error is not None:
        msg["error"] = error
    write(msg)
def read_request():
    line = sys.stdin.readline()
    if not line:
        return None
    return json.loads(line)

def main():
    req = read_request()
    if req is None:
        return
    op = req.get("op")
    if op == "register":
        respond(True, {"commands": [{"name": "folder", "description": "from a folder"}]})
    elif op == "command":
        if req.get("command") == "folder":
            respond(True, "from a folder")
        else:
            respond(False, None, "unknown command")
    else:
        respond(False, None, "unsupported op")
main()
