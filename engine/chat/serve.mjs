#!/usr/bin/env node
// The chat bot: answers only the person it is set up for, on the chat in FACTORY_CHAT. `factory.sh chat-serve` runs it.
import { handle } from "./commands.mjs";
import { remember } from "./threads.mjs";
import { pick } from "./transports.mjs";

const chat = pick();
if (!chat) {
  process.stderr.write("No chat set up: run `factory chat slack` or `factory chat telegram` first.\n");
  process.exit(1);
}
process.stdout.write(`factory chat: listening on ${chat.name}\n`);
await chat.listen(async (msg) => {
  let answer;
  try {
    answer = handle(msg);
  } catch (e) {
    answer = { text: `error: ${e instanceof Error ? e.message : String(e)}`, buttons: [["☰ Menu", "menu"]] };
  }
  if (!answer) return;
  if (typeof answer === "string") answer = { text: answer };
  const id = await chat.send(answer.text, answer.buttons, msg.replyTo ?? msg.thread, { keyboard: answer.keyboard }).catch(() => "");
  if (id && msg.thread) remember(id, msg.thread);
});
