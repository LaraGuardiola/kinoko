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

VERSION = "v2"
def main():
    req = read_request()
    if req is None:
        return
    op = req.get("op")
    if op == "register":
        respond(True, {
            "events": ["session_start", "tool_result"],
            "tools": [{"name": "tool_v2", "description": "", "schema": {}}],
            "commands": [{"name": "mode"}],
            "renderers": ["demo"],
        })
    elif op == "hook" and req.get("event") == "session_start":
        mode = str((req.get("payload") or {}).get("mode", ""))
        action("log", text="session_start:" + mode + ":" + VERSION)
        respond(True, None)
    elif op == "hook" and req.get("event") == "tool_result":
        out = str((req.get("payload") or {}).get("output", ""))
        respond(True, {"output": out + " [" + VERSION + "]"})
    elif op == "command" and req.get("command") == "mode":
        sess = req.get("session") or {}
        mode = str(sess.get("mode", ""))
        respond(True, mode + " " + VERSION)
    elif op == "renderer":
        source = str(req.get("source", ""))
        width = str(req.get("width", ""))
        respond(True, [VERSION + " " + source + " " + width])
    elif op == "tool":
        respond(True, "tool:" + VERSION + ":" + str(req.get("tool", "")))
    else:
        respond(True, None)
main()
