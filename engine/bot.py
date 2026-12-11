#!/usr/bin/env python3
"""Telegram control bot for the factory. Standard library only.
Answers ONLY your chat id. Runs fixed factory.sh subcommands (argv list, no shell, numbers validated).
  bot.py            run the bot
  bot.py --whoami   print the chat id of the next message sent to the bot (for the Keychain setup)"""
import json, os, re, subprocess, sys, time, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from notify import PROJECT, keychain  # noqa: E402

FACTORY = os.path.join(HERE, "factory.sh")
TOKEN, CHAT = keychain(f"{PROJECT}-telegram-token"), keychain(f"{PROJECT}-telegram-chat")
LOGDIR = os.path.join(os.environ.get("FACTORY_ROOT", os.path.abspath(os.path.join(HERE, "..", ".."))), ".factory", "logs")
SIMPLE = {"status", "queue", "report", "limits", "pause", "resume", "stop", "digest"}
NUM = re.compile(r"\d{1,5}")


def api(method, **params):
    req = urllib.request.Request(f"https://api.telegram.org/bot{TOKEN}/{method}", data=json.dumps(params).encode(),
                                 headers={"Content-Type": "application/json"})
    return json.load(urllib.request.urlopen(req, timeout=70))


def say(text):
    api("sendMessage", chat_id=CHAT, text=text[:3900] or "(no output)")


def factory(args, stdin=None):
    r = subprocess.run([FACTORY, *args], input=stdin, capture_output=True, text=True, timeout=120)
    return (r.stdout + r.stderr).strip()


def factory_rc(args):
    r = subprocess.run([FACTORY, *args], capture_output=True, text=True, timeout=120)
    return r.returncode, (r.stdout + r.stderr).strip()


def detach(args):
    os.makedirs(LOGDIR, exist_ok=True)
    log = open(os.path.join(LOGDIR, "bot-detached.log"), "a")
    subprocess.Popen([FACTORY, *args], stdout=log, stderr=log, start_new_session=True)


def handle_text(text, replied=None):
    text = text.strip()
    if replied:                                   # reply to a brief or a question message
        m = re.search(r"(BRIEF READY|QUESTIONS) #(\d+)", replied)
        if m and NUM.fullmatch(m.group(2)):
            sub = "changes" if m.group(1) == "BRIEF READY" else "answer"
            return say(factory([sub, m.group(2)], stdin=text))
        m = re.search(r"#(\d+) stuck", replied)       # reply to a stuck alert: your answer goes to the ticket, it retries
        if m and NUM.fullmatch(m.group(1)):
            return say(factory(["unstack", m.group(1)], stdin=text))
    parts = text.lstrip("/").split()
    if not parts:
        return
    cmd, rest = parts[0].split("@")[0].lower(), parts[1:]
    if cmd in SIMPLE:
        return say(factory([cmd]))
    if cmd == "run":
        args = ["run"]
        if rest and NUM.fullmatch(rest[0]):
            args += ["--issue", rest[0]]
        rc, why = factory_rc(["canrun"])          # 1 = already running, 2 = paused (the run is saved), 0 = can start
        if rc == 1:
            return say(why)
        detach(args)                              # also when paused: the run is saved and the tick starts it
        return say(why if rc == 2 else "Factory run started. /status to follow.")
    if cmd == "refine":
        detach(["refine"]); return say("Refining the next briefs.")
    if cmd == "approve" and rest and NUM.fullmatch(rest[0]):
        return say(factory(["approve", rest[0]]))
    if cmd == "revert" and rest and NUM.fullmatch(rest[0]):
        return say(factory(["revert", rest[0]]))
    if cmd == "unstack" and rest and NUM.fullmatch(rest[0]):
        return say(factory(["unstack", rest[0]], stdin=" ".join(rest[1:])))
    say("Commands: /status /queue /limits /report /run [N] /refine /approve N /unstack N /revert N /digest /pause /resume /stop\n"
        "Reply to a brief, question or stuck alert to send feedback or an answer.")


def handle(u):
    if "message" in u:
        m = u["message"]
        if str(m["chat"]["id"]) != CHAT or "text" not in m:
            return
        handle_text(m["text"], (m.get("reply_to_message") or {}).get("text"))
    elif "callback_query" in u:
        q = u["callback_query"]
        api("answerCallbackQuery", callback_query_id=q["id"])
        if str(q["from"]["id"]) != CHAT:
            return
        action, _, n = q["data"].partition(":")
        if action == "approve" and NUM.fullmatch(n):
            say(factory(["approve", n]))
        elif action == "ok" and NUM.fullmatch(n):    # questions message: accept every Proposal
            say(factory(["answer", n], stdin="ok"))
        elif action == "answer":
            say(f"Reply to the questions message for #{n} with your answers.")
        elif action == "changes":
            say(f"Reply to the brief message for #{n} with what should change.")


def main():
    if "--whoami" in sys.argv:
        while True:
            for u in api("getUpdates", timeout=50)["result"]:
                if "message" in u:
                    print("chat id:", u["message"]["chat"]["id"]); return
    if not TOKEN or not CHAT:
        sys.exit(f"Keychain items {PROJECT}-telegram-token / -chat missing")
    offset = 0
    while True:
        try:
            for u in api("getUpdates", offset=offset, timeout=50)["result"]:
                offset = u["update_id"] + 1
                try:
                    handle(u)
                except Exception as e:
                    say(f"error: {e}")
        except Exception:
            time.sleep(5)


if __name__ == "__main__":
    main()
