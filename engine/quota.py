#!/usr/bin/env python3
"""Plan-quota guard for the factory (Claude Pro, no API key).

  quota.py check --cap5 80 --cap7 90 --day-budget 13 --state DIR
                                                   exit 0 ok | 10 5-hour window over cap | 11 weekly over cap
                                                   | 12 today's budget of weekly points used
                                                   (stdout on 10/11/12: epoch seconds when to retry)
  quota.py show                                    human-readable usage
  quota.py parse-limit < text                      stdout: epoch when a "limit reached" message says it resets

Layers: (1) the usage endpoint that community tools use (UNOFFICIAL, verify in phase 6),
(2) fallback: count implement runs in runs.jsonl, (3) the caller parses limit messages from claude itself.
"""
import argparse, json, os, re, subprocess, sys, time, urllib.request
from datetime import datetime

USAGE_URL = "https://api.anthropic.com/api/oauth/usage"   # unofficial, unverified
GRACE = 300                      # seconds to wait after a reset before resuming
FALLBACK_PER_5H = 2              # tickets per 5 hours when the endpoint is unavailable
FALLBACK_BACKOFF = 1800
CACHE_TTL = 1800                 # reuse the last good usage reading this long when the endpoint fails (HTTP 429)


def keychain_token():
    try:
        raw = subprocess.run(["security", "find-generic-password", "-s", "Claude Code-credentials", "-w"],
                             capture_output=True, text=True, timeout=10).stdout.strip()
        return json.loads(raw)["claudeAiOauth"]["accessToken"]
    except Exception:
        return None


def fetch_usage():
    tok = keychain_token()
    if not tok:
        return None
    req = urllib.request.Request(USAGE_URL, headers={
        "Authorization": f"Bearer {tok}", "anthropic-beta": "oauth-2025-04-20", "User-Agent": "issue-factory"})
    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            return json.load(r)
    except Exception as e:
        print(f"usage endpoint failed: {e}", file=sys.stderr)
        return None


def get_usage(state):
    """fetch_usage, falling back to the last good reading for CACHE_TTL seconds."""
    path = os.path.join(state, "usage-cache.json")
    u = fetch_usage()
    if u:
        try:
            os.makedirs(state, exist_ok=True)
            json.dump({"ts": time.time(), "usage": u}, open(path, "w"))
        except OSError:
            pass
        return u
    try:
        c = json.load(open(path))
        if time.time() - c["ts"] < CACHE_TTL:
            print("usage endpoint failed: using the last good reading", file=sys.stderr)
            return c["usage"]
    except (OSError, ValueError, KeyError):
        pass
    return None


def day_budget_used(state, p7):
    """Points of the weekly limit used since the first reading today (the baseline resets on a new date or a weekly reset)."""
    path, today = os.path.join(state, "quota-day.json"), datetime.now().date().isoformat()
    try:
        d = json.load(open(path))
    except (OSError, ValueError):
        d = {}
    if d.get("day") != today or p7 < d.get("start", p7):
        d = {"day": today, "start": p7}
        try:
            os.makedirs(state, exist_ok=True)
            json.dump(d, open(path, "w"))
        except OSError:
            pass
    return p7 - d["start"]


def next_midnight():
    n = datetime.now()
    return int(n.replace(hour=0, minute=0, second=0, microsecond=0).timestamp()) + 86400


def iso_to_epoch(s):
    if not s:
        return None
    try:
        return int(datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp())
    except Exception:
        return None


def window(u, key):
    w = (u or {}).get(key) or {}
    pct = w.get("utilization")
    return (float(pct) if pct is not None else None), iso_to_epoch(w.get("resets_at"))


def fallback_count(state):
    """Return (count_in_last_5h, earliest_ts) from runs.jsonl."""
    path = os.path.join(state, "runs.jsonl")
    cutoff, stamps = time.time() - 5 * 3600, []
    try:
        for line in open(path):
            r = json.loads(line)
            if r.get("stage") == "implement" and r.get("ts", 0) >= cutoff:
                stamps.append(r["ts"])
    except FileNotFoundError:
        pass
    return len(stamps), (min(stamps) if stamps else None)


def cmd_check(a):
    u = get_usage(a.state)
    if u:
        p5, r5 = window(u, "five_hour")
        p7, r7 = window(u, "seven_day")
        used = day_budget_used(a.state, p7) if p7 is not None else 0
        print(f"5h={p5} 7d={p7} today={used}", file=sys.stderr)
        if p7 is not None and p7 >= a.cap7:
            print((r7 or int(time.time()) + 6 * 3600) + GRACE); return 11
        if a.day_budget > 0 and used >= a.day_budget:
            print(min(next_midnight(), r7 or next_midnight()) + GRACE); return 12
        if p5 is not None and p5 >= a.cap5:
            print((r5 or int(time.time()) + 3600) + GRACE); return 10
        return 0
    n, first = fallback_count(a.state)
    print(f"endpoint unavailable; fallback count={n}", file=sys.stderr)
    if n >= FALLBACK_PER_5H and first:
        print(int(first + 5 * 3600 + GRACE)); return 10
    return 0


def cmd_show(a):
    state = os.environ.get("FACTORY_STATE", ".factory")
    u = get_usage(state)
    if not u:
        n, first = fallback_count(state)
        print(f"usage endpoint unavailable. Implement runs in the last 5h: {n} (fallback cap {FALLBACK_PER_5H})")
        return 0
    for key, label in (("five_hour", "5-hour"), ("seven_day", "weekly")):
        p, r = window(u, key)
        when = datetime.fromtimestamp(r).strftime("%a %d %b %H:%M") if r else "?"
        print(f"{label}: {p}% used, resets {when}")
    return 0


def parse_limit(text, now=None):
    now = now or time.time()
    t = text.lower()
    m = re.search(r'resets?_?at"?\D{0,4}(\d{10})\b', t)
    if m:
        return int(m.group(1)) + GRACE
    m = re.search(r'(?:try again|resets?)\s+(?:in|after)\s+([^.\n"]{0,40})', t)
    if m:
        seg = m.group(1)
        h = re.search(r'(\d+)\s*(?:hours?|hrs?|h)\b', seg)
        mi = re.search(r'(\d+)\s*(?:minutes?|mins?|m)\b', seg)
        if h or mi:
            secs = (int(h.group(1)) * 3600 if h else 0) + (int(mi.group(1)) * 60 if mi else 0)
            return int(now + secs + GRACE)
    m = re.search(r'resets?\s*(?:at\s*)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?', t)
    if m:
        hh, mm, ap = int(m.group(1)), int(m.group(2) or 0), m.group(3)
        if ap == "pm" and hh < 12: hh += 12
        if ap == "am" and hh == 12: hh = 0
        if hh < 24:
            dt = datetime.fromtimestamp(now).replace(hour=hh, minute=mm, second=0, microsecond=0)
            ts = dt.timestamp()
            if ts <= now:
                ts += 86400
            return int(ts + GRACE)
    return int(now + FALLBACK_BACKOFF)


def main():
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    c = sub.add_parser("check"); c.add_argument("--cap5", type=float, default=80); c.add_argument("--cap7", type=float, default=90); c.add_argument("--day-budget", type=float, default=0); c.add_argument("--state", default=".factory")
    sub.add_parser("show"); sub.add_parser("parse-limit")
    a = ap.parse_args()
    if a.cmd == "check": sys.exit(cmd_check(a))
    if a.cmd == "show": sys.exit(cmd_show(a))
    print(parse_limit(sys.stdin.read()))


if __name__ == "__main__":
    main()
