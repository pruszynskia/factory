#!/usr/bin/env node
// notify.mjs [--buttons '[["Approve","approve:12"]]'] text...   (or the text on stdin)
// Sends to the chat in FACTORY_CHAT; without one, a desktop notification. Never fails the caller.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { remember } from "./threads.mjs";
import { pick } from "./transports.mjs";

// --thread KEY answers in that conversation (a Slack thread, a Telegram reply chain)
let args = process.argv.slice(2);
let buttons;
let thread;
for (;;) {
  if (args[0] === "--buttons") (buttons = JSON.parse(args[1])), (args = args.slice(2));
  else if (args[0] === "--thread") (thread = args[1]), (args = args.slice(2));
  else break;
}
const text = args.length ? args.join(" ") : readFileSync(0, "utf8");
const chat = pick();
try {
  if (!chat) throw new Error("no chat");
  const id = await chat.send(text, buttons, thread);
  if (thread && id) remember(id, thread);
} catch {
  if (process.platform === "darwin") spawnSync("osascript", ["-e", `display notification ${JSON.stringify(text.slice(0, 200))} with title "Factory"`]);
  else spawnSync("notify-send", ["Factory", text.slice(0, 200)]);
}
