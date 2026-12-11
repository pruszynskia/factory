#!/usr/bin/env python3
"""Send a Telegram message (token + chat id in macOS Keychain); fall back to a macOS notification.
Usage: notify.py [--buttons '[["Approve","approve:12"]]'] text..."""
import json, os, re, subprocess, sys, urllib.request


def project_name():
    """Keychain items are named <PROJECT_NAME>-telegram-token / -chat; the name comes from the env or project/project.env."""
    if os.environ.get("PROJECT_NAME"):
        return os.environ["PROJECT_NAME"]
    try:
        with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "project", "project.env")) as f:
            m = re.search(r'PROJECT_NAME:=([^}"]+)', f.read())
            return m.group(1) if m else "factory"
    except OSError:
        return "factory"


PROJECT = project_name()


def keychain(name):
    r = subprocess.run(["security", "find-generic-password", "-s", name, "-w"], capture_output=True, text=True)
    return r.stdout.strip() if r.returncode == 0 else None


def send(text, buttons=None):
    token, chat = keychain(f"{PROJECT}-telegram-token"), keychain(f"{PROJECT}-telegram-chat")
    if not token or not chat:
        subprocess.run(["osascript", "-e", f'display notification {json.dumps(text[:200])} with title "Factory"'])
        return
    payload = {"chat_id": chat, "text": text[:4000]}
    if buttons:
        payload["reply_markup"] = {"inline_keyboard": [[{"text": t, "callback_data": d} for t, d in buttons]]}
    req = urllib.request.Request(f"https://api.telegram.org/bot{token}/sendMessage", data=json.dumps(payload).encode(),
                                 headers={"Content-Type": "application/json"})
    urllib.request.urlopen(req, timeout=20).read()


if __name__ == "__main__":
    args, buttons = sys.argv[1:], None
    if args and args[0] == "--buttons":
        buttons, args = json.loads(args[1]), args[2:]
    send(" ".join(args) if args else sys.stdin.read(), buttons)
