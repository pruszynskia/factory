// Which conversation a chat message belongs to. Slack threads carry their root on every reply; in Telegram a
// reply only names the message it answers, so each answer the bot sends is mapped back to its conversation.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ENGINE } from "./secrets.mjs";

const FILE = () => join(process.env.FACTORY_STATE ?? join(ENGINE, "..", "..", ".factory"), "chat", "threads.json");
const load = () => (existsSync(FILE()) ? JSON.parse(readFileSync(FILE(), "utf8")) : {});

/** The conversation a message or reply belongs to (its root). */
export const conversation = (thread) => load()[thread] ?? thread;

/** A message the bot sent in a conversation: replies to it continue that conversation. Keeps the last 500. */
export function remember(id, thread) {
  const m = load();
  m[id] = m[thread] ?? thread;
  const keys = Object.keys(m);
  for (const k of keys.slice(0, Math.max(0, keys.length - 500))) delete m[k];
  mkdirSync(dirname(FILE()), { recursive: true });
  writeFileSync(FILE(), JSON.stringify(m));
}
