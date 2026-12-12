// What the chat understands, the same on every transport. It runs fixed factory.sh commands
// (argument lists, no shell; issue numbers validated) and returns {text, buttons} to send back.
// Click first: a menu, buttons under every answer, and pickers that list the tickets to choose from.
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, openSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ENGINE } from "./secrets.mjs";
import * as plan from "./plan.mjs";
import { conversation } from "./threads.mjs";

const FACTORY = join(ENGINE, "factory.sh");
const SIMPLE = new Set(["status", "queue", "report", "limits", "agents", "pause", "resume", "digest"]);
const NUM = /^\d{1,5}$/;
export const HELP =
  "Tap ☰ Menu for everything. You can also type: status, queue, agents, limits, report, run [N], refine, plan <idea>, approve N, unstack N, revert N, merge N, digest, pause, resume, stop.\n" +
  "Reply to a brief, a questions message or a stuck alert to send changes or an answer.\n" +
  "Anything else goes to the coding agent, with read and write access: ask a question, or ask for a fix (name #N to work on that ticket's branch). Changes come back as a PR for you to merge. Reply in the thread to continue.";

const MENU_BTN = ["☰ Menu", "menu"];
export const MENU = [
  [["📊 Status", "cmd:status"], ["📋 Queue", "cmd:queue"], ["📰 Digest", "cmd:digest"]],
  [["▶️ Run all", "cmd:run"], ["🎯 Run one…", "pick:run"], ["📝 Refine", "cmd:refine"]],
  [["✅ Approve…", "pick:approve"], ["❓ Answer…", "pick:answer"], ["🧯 Stuck…", "pick:unstack"]],
  [["🔀 Merge PR…", "pick:merge"], ["↩️ Revert…", "pick:revert"], ["🗺 Plan…", "plan:start"]],
  [["⏸ Pause", "cmd:pause"], ["⏯ Resume", "cmd:resume"], ["⏹ Stop", "cmd:stop"]],
  [["🤖 Agents", "cmd:agents"], ["⏱ Limits", "cmd:limits"], ["📈 Report", "cmd:report"]],
];
/** Telegram's keyboard under the text box (sent on /start or "keyboard"): its buttons send their text, which handle() understands. */
export const KEYBOARD = [["☰ Menu", "📊 Status"], ["▶️ Run", "⏸ Pause"]];
// what to offer after each command
const NEXT = {
  status: [["📋 Queue", "cmd:queue"], ["▶️ Run all", "cmd:run"]],
  queue: [["🎯 Run one…", "pick:run"], ["✅ Approve…", "pick:approve"]],
  digest: [["📋 Queue", "cmd:queue"], ["▶️ Run all", "cmd:run"]],
  pause: [["⏯ Resume", "cmd:resume"]],
  resume: [["▶️ Run all", "cmd:run"], ["📊 Status", "cmd:status"]],
  run: [["📊 Status", "cmd:status"]],
  stop: [["📊 Status", "cmd:status"]],
  approve: [["✅ Approve…", "pick:approve"], ["🎯 Run one…", "pick:run"]],
  unstack: [["📊 Status", "cmd:status"]],
  mergepr: [["🔀 Merge PR…", "pick:merge"]],
};
const PICK = {
  run: ["Which ticket should run next?", "run", "No ticket is ready to build."],
  approve: ["Which brief do you approve?", "approve", "No brief is waiting for you."],
  answer: ["Which questions?", "q", "No questions are waiting for you."],
  unstack: ["Which stuck ticket?", "s", "Nothing is stuck."],
  merge: ["Which PR?", "pr", "No PR is waiting for you."],
  revert: ["Revert which merged ticket?", "revert", "No merged factory PR found."],
};
const state = () => process.env.FACTORY_STATE ?? join(ENGINE, "..", "..", ".factory");
const gh = (kind, n) => (process.env.REPO ? [[kind === "pr" ? `🔗 Open PR #${n}` : `🔗 Open #${n}`, `https://github.com/${process.env.REPO}/${kind === "pr" ? "pull" : "issues"}/${n}`]] : []);
const reply = (text, buttons = [], extra = {}) => ({ text, buttons: [...buttons, MENU_BTN], ...extra });

export function runner(factory = FACTORY) {
  return {
    run(args, stdin) {
      const r = spawnSync("bash", [factory, ...args], { input: stdin, encoding: "utf8", timeout: 120000 });
      return { rc: r.status ?? 1, out: `${r.stdout ?? ""}${r.stderr ?? ""}`.trim() };
    },
    detach(args) {
      const logs = join(state(), "logs");
      mkdirSync(logs, { recursive: true });
      const fd = openSync(join(logs, "chat-detached.log"), "a");
      spawn("bash", [factory, ...args], { stdio: ["ignore", fd, fd], detached: true }).unref();
    },
  };
}

/** msg: {text, replied?} for a message or a reply, {button} for a tap. Returns {text, buttons, keyboard?}, or null for nothing. */
export function handle(msg, f = runner()) {
  const out = (args, stdin) => reply(f.run(args, stdin).out || "(no output)", NEXT[args[0]] ?? []);
  if (msg.button) return tap(msg, f, out);
  const text = msg.text.trim();
  if (msg.replied) {
    const p = plan.replied(msg, f);
    if (p) return p;
    let m = /(BRIEF READY|QUESTIONS) #(\d+)/.exec(msg.replied);
    if (m && NUM.test(m[2])) return out([m[1] === "BRIEF READY" ? "changes" : "answer", m[2]], text);
    m = /#(\d+) stuck/.exec(msg.replied);
    if (m && NUM.test(m[1])) return out(["unstack", m[1]], text);
  }
  // a keyboard button's emoji, a leading slash and a bot mention are not part of the command
  const parts = text.replace(/^[^\p{L}\p{N}]+/u, "").split(/\s+/).filter(Boolean);
  if (!parts.length) return null;
  const cmd = parts[0].split("@")[0].toLowerCase();
  const rest = parts.slice(1);
  if (["menu", "start", "keyboard"].includes(cmd) && rest.length === 0) return { text: "What next?", buttons: MENU, ...(cmd === "menu" ? {} : { keyboard: KEYBOARD }) };
  if (cmd === "plan") return plan.typed(msg, f, rest);
  if (cmd === "help" && rest.length === 0) return { text: HELP, buttons: MENU };
  if (SIMPLE.has(cmd) && rest.length === 0) return out([cmd]);
  if (cmd === "run" && rest.length <= 1 && (!rest[0] || NUM.test(rest[0]))) return run(f, rest[0]);
  if (cmd === "refine" && rest.length === 0) return refine(f);
  if (cmd === "stop" && rest.length === 0) return confirm("Stop after the current ticket?", "⏹ Yes, stop", "yes:stop");
  if (cmd === "approve" && rest.length === 1 && NUM.test(rest[0])) return out(["approve", rest[0]]);
  if (cmd === "revert" && rest.length === 1 && NUM.test(rest[0])) return confirm(`Revert the merged PR of #${rest[0]} and reopen it?`, "↩️ Yes, revert", `yes:revert:${rest[0]}`);
  if (cmd === "unstack" && NUM.test(rest[0] ?? "")) return out(["unstack", rest[0]], rest.slice(1).join(" "));
  if (cmd === "merge" && rest.length === 1 && NUM.test(rest[0])) return out(["mergepr", rest[0]]);
  return ask(msg, text, f);
}

function tap(msg, f, out) {
  const [action, a = "", b = ""] = msg.button.split(":");
  if (action === "plan") return plan.tap(msg.button.split(":"), f);
  if (action === "menu") return { text: "What next?", buttons: MENU };
  if (action === "cmd") {
    if (SIMPLE.has(a)) return out([a]);
    if (a === "run") return run(f);
    if (a === "refine") return refine(f);
    if (a === "stop") return confirm("Stop after the current ticket?", "⏹ Yes, stop", "yes:stop");
    return null;
  }
  if (action === "pick" && PICK[a]) return picker(f, a);
  if (action === "yes" && a === "stop") return out(["stop"]);
  if (action === "no") return reply("Cancelled.");
  const n = action === "yes" ? b : a;
  if (!NUM.test(n)) return null;
  if (action === "yes" && a === "revert") return out(["revert", n]);
  switch (action) {
    case "approve": return out(["approve", n]);
    case "ok": return out(["answer", n], "ok");
    case "run": return run(f, n);
    case "mergepr": return out(["mergepr", n]);
    case "unstack": return out(["unstack", n]);
    case "revert": return confirm(`Revert the merged PR of #${n} and reopen it?`, "↩️ Yes, revert", `yes:revert:${n}`);
    case "fix": return ask(msg, `Ticket #${n} is stuck. Find out why from its issue, its branch agent/${n} and the factory logs, fix it on that branch, and tell me what you changed.`, f);
    case "answer": return reply(`Reply to the questions message for #${n} with your answers (typing or dictating), or accept the Refiner's proposals.`, [["👍 Accept all proposals", `ok:${n}`], ...gh("issue", n)]);
    case "changes": return reply(`Reply to the brief message for #${n} with what should change (typing or dictating).`, gh("issue", n));
    case "q": return reply(`Questions on #${n}:`, [["👍 Accept all proposals", `ok:${n}`], ["✍️ Answer myself", `answer:${n}`], ...gh("issue", n)]);
    case "s": return reply(`#${n} is stuck. What now?`, [["🔁 Retry", `unstack:${n}`], ["🛠 Ask the agent to fix it", `fix:${n}`], ...gh("issue", n)]);
    case "pr": return reply(`PR #${n}: it merges only when every check is green.`, [["🔀 Merge", `mergepr:${n}`], ...gh("pr", n)]);
    default: return null;
  }
}

function run(f, n) {
  const { rc, out: why } = f.run(["canrun"]); // 1 = already running, 2 = paused (the run is saved), 0 = can start
  if (rc === 1) return reply(why, NEXT.run);
  f.detach(n ? ["run", "--issue", n] : ["run"]);
  if (rc === 2) return reply(why, [["⏯ Resume", "cmd:resume"]]);
  return reply(n ? `Run started for #${n}.` : "Factory run started.", NEXT.run);
}

function refine(f) {
  f.detach(["refine"]);
  return reply("Refining the next briefs. They come here with Approve buttons.");
}

const confirm = (text, yes, data) => ({ text, buttons: [[[yes, data], ["Cancel", "no"]]] });

/** A list of tickets to tap, one per row. */
function picker(f, kind) {
  const [title, action, none] = PICK[kind];
  const { rc, out } = f.run(["pick", kind]);
  const rows = (rc === 0 ? out : "").split("\n").map((l) => l.split("\t")).filter(([n]) => NUM.test(n ?? ""));
  if (!rows.length) return reply(rc === 0 ? none : out || none);
  return reply(title, rows.map(([n, t]) => [[`#${n} ${t ?? ""}`.trim().slice(0, 60), `${action}:${n}`]]));
}

/** Free text: the coding agent works on it in the background and answers in the same conversation. */
function ask(msg, text, f) {
  const key = String(conversation(msg.thread ?? msg.id ?? Date.now())).replace(/[^A-Za-z0-9._-]/g, "_");
  const dir = join(state(), "chat", "inbox");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${key}-${String(Date.now())}.txt`);
  writeFileSync(file, text, { mode: 0o600 });
  f.detach(["ask", "--thread", key, "--file", file]);
  return { text: "On it. I'll answer in this thread.", buttons: [] };
}
