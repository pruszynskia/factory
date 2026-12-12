// Planning from the chat: tap Plan, pick what you are planning, dictate or type the idea as a reply, then answer
// each question with a button. The questions and the work are in engine/plan; the chat only starts it and relays the taps.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ENGINE } from "./secrets.mjs";
import { conversation } from "./threads.mjs";

const KIND = ["app", "feature", "bug"];
const ID = /^[0-9a-f]{6}$/;
const state = () => process.env.FACTORY_STATE ?? join(ENGINE, "..", "..", ".factory");
const DESCRIBE = {
  app: "🆕 PLAN app: describe the new app. Who is it for, what does it do? Reply to this message (type or dictate).",
  feature: "✨ PLAN feature: describe the feature. Reply to this message (type or dictate).",
  bug: "🐞 PLAN bug: describe the bug and what should happen instead. Reply to this message (type or dictate).",
};
export const PLAN_KINDS = [["🆕 New app", "plan:kind:app"], ["✨ Feature", "plan:kind:feature"], ["🐞 Bug fix", "plan:kind:bug"]];
const menu = ["☰ Menu", "menu"];

/** Start a plan from an idea: the planner writes to this conversation and asks its questions as buttons. */
export function start(msg, f, kind, idea) {
  const key = String(conversation(msg.thread ?? msg.id ?? Date.now())).replace(/[^A-Za-z0-9._-]/g, "_");
  const dir = join(state(), "chat", "inbox");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `plan-${key}-${String(Date.now())}.txt`);
  writeFileSync(file, idea, { mode: 0o600 });
  f.detach(["plan", "--idea-file", file, "--notify", "--thread", key, ...(kind ? ["--kind", kind] : [])]);
  return { text: "On it. The questions come here as buttons.", buttons: [] };
}

/** "plan", "plan app a habit tracker": the picker, or a plan. */
export function typed(msg, f, rest) {
  if (!rest.length) return { text: "What do you want to plan?", buttons: [PLAN_KINDS, [menu]] };
  const kind = KIND.includes(rest[0].toLowerCase()) ? rest[0].toLowerCase() : undefined;
  const idea = (kind ? rest.slice(1) : rest).join(" ");
  if (!idea) return { text: DESCRIBE[kind], buttons: [] };
  return start(msg, f, kind, idea);
}

/** A reply to a "PLAN <kind>:" prompt is the idea; a reply to a plan summary asks for changes. null when it is neither. */
export function replied(msg, f) {
  let m = /\(PLAN ([0-9a-f]{6}):/.exec(msg.replied);
  if (m) {
    const file = join(state(), "chat", "inbox", `plan-${m[1]}-${String(Date.now())}.txt`);
    mkdirSync(join(state(), "chat", "inbox"), { recursive: true });
    writeFileSync(file, msg.text, { mode: 0o600 });
    f.detach(["plan", "answer", m[1], "approve", "changes", "--text-file", file, "--notify"]);
    return { text: "Got it. Updating the plan…", buttons: [] };
  }
  m = /PLAN (app|feature|bug):/.exec(msg.replied);
  return m ? start(msg, f, m[1], msg.text) : null;
}

/** Taps: plan:start, plan:kind:K, plan:<id>:<gate>:<value>, plan:<id>:next. */
export function tap(parts, f) {
  const [, a = "", b = "", c = ""] = parts;
  if (a === "start") return { text: "What do you want to plan?", buttons: [PLAN_KINDS, [menu]] };
  if (a === "kind" && KIND.includes(b)) return { text: DESCRIBE[b], buttons: [] };
  if (!ID.test(a)) return null;
  if (b === "next") {
    f.detach(["plan", "next", a, "--notify"]);
    return { text: "Trying again…", buttons: [] };
  }
  if (!/^[a-z]{3,10}$/.test(b) || !/^[a-z0-9-]{1,24}$/.test(c)) return null;
  if (b === "approve" && c === "changes") return { text: `Reply to the plan message (PLAN ${a}) with what should change, typing or dictating.`, buttons: [] };
  f.detach(["plan", "answer", a, b, c, "--notify"]);
  return { text: c === "cancel" ? "Cancelling." : b === "approve" ? "Creating on GitHub…" : "👍", buttons: [] };
}
