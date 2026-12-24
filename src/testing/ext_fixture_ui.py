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
        respond(True, {
            "commands": [{"name": "sendtest", "description": "test send/status"}],
            "keys": [{"key": "ctrl-space", "description": "Talk to kinoko"}],
            "renderers": ["demo"],
        })
    elif op == "command" and req.get("command") == "sendtest":
        ok1 = action("send", text="mira el test", **{"as": "prompt"})
        ok2 = action("send", text="para", **{"as": "steer_now"})
        action("status", text="● listening")
        action("status", text=None)
        action("log", text="from-ui")
        respond(True, "sent:" + ("1" if ok1 else "0") + ":" + ("1" if ok2 else "0"))
    elif op == "key":
        action("log", text="key:" + str(req.get("key", "")))
        respond(True, None)
    elif op == "renderer":
        src = str(req.get("source", ""))
        width = str(req.get("width", ""))
        respond(True, ["ui " + src + " " + width])
    else:
        respond(True, None)
main()
