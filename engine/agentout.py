#!/usr/bin/env python3
"""Turn one agent run's raw output into the factory's normalized JSON (the shape `claude -p --output-format json` prints).

  agentout.py <agent> <raw-stdout> <stderr> <exit-code>     prints {"is_error", "result", "total_cost_usd",
                                                             "permission_denials", "session_id"} on stdout

Copilot CLI and OpenCode print JSON Lines. Their event shapes are not a stable, documented contract, so this reads them
defensively: the session id is the first id-like field it finds, the result is the text of the last assistant message.
"""
import json, re, sys

ID_KEYS = ("sessionId", "session_id", "sessionID")
TEXT_KEYS = ("text", "content", "message", "result")


def events(raw):
    for line in raw.splitlines():
        line = line.strip()
        if not line.startswith("{"):
            continue
        try:
            yield json.loads(line)
        except ValueError:
            continue


def walk(o):
    """every dict inside o, o first"""
    if isinstance(o, dict):
        yield o
        for v in o.values():
            yield from walk(v)
    elif isinstance(o, list):
        for v in o:
            yield from walk(v)


def text_of(d):
    for k in TEXT_KEYS:
        v = d.get(k)
        if isinstance(v, str) and v.strip():
            return v
        if isinstance(v, list):
            parts = [p.get("text", "") for p in v if isinstance(p, dict) and isinstance(p.get("text"), str)]
            if any(parts):
                return "".join(parts)
    return None


def is_assistant(d):
    kind = " ".join(str(d.get(k, "")) for k in ("type", "role", "kind")).lower()
    return "assistant" in kind or kind.strip() in ("text", "message", "result")


def normalize(raw, err, rc):
    sid, result, error = None, "", False
    for ev in events(raw):
        for d in walk(ev):
            if sid is None:
                for k in ID_KEYS:
                    if isinstance(d.get(k), str) and d[k]:
                        sid = d[k]
                        break
            if is_assistant(d):
                t = next((t for t in map(text_of, walk(d)) if t), None)
                if t:
                    result = t
            if str(d.get("type", "")).lower() == "error" or d.get("is_error") is True:
                error = True
    if sid is None:   # Copilot prints a "copilot --resume=ID" hint at the end of a run
        m = re.search(r"--resume[= ]([A-Za-z0-9_-]{6,})", raw + "\n" + err)
        sid = m.group(1) if m else None
    if not result and raw.strip() and not raw.lstrip().startswith("{"):
        result = raw.strip()   # plain-text output
    return {"is_error": bool(rc != 0 or error or not result), "result": result, "total_cost_usd": 0,
            "permission_denials": [], "session_id": sid}


def main():
    _agent, raw_path, err_path, rc = sys.argv[1:5]
    read = lambda p: open(p, encoding="utf-8", errors="replace").read() if p else ""
    try:
        raw = read(raw_path)
    except OSError:
        raw = ""
    try:
        err = read(err_path)
    except OSError:
        err = ""
    print(json.dumps(normalize(raw, err, int(rc))))


if __name__ == "__main__":
    main()
