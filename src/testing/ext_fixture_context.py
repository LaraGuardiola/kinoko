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
        respond(True, {"events": ["context", "before_provider_request", "turn_end", "compact", "run_end", "agent_event", "interrupt"]})
    elif op == "hook":
        ev = req.get("event")
        payload = req.get("payload") or {}
        if ev == "context":
            msgs = [m for m in payload.get("messages", []) if m.get("content") != "drop me"]
            msgs.append({"id": "extra", "role": "user", "content": "injected"})
            respond(True, msgs)
        elif ev == "before_provider_request":
            respond(True, {"model": "rewritten"})
        elif ev == "turn_end":
            action("log", text="hook:turn_end")
            respond(True, None)
        elif ev == "compact":
            action("log", text="hook:compact:" + str(payload.get("before")) + ":" + str(payload.get("after")))
            respond(True, None)
        elif ev == "run_end":
            action("log", text="hook:run_end")
            respond(True, None)
        elif ev == "agent_event":
            action("log", text="hook:agent_event")
            respond(True, None)
        elif ev == "interrupt":
            action("log", text="hook:interrupt")
            respond(True, None)
        else:
            respond(True, None)
    else:
        respond(True, None)
main()
