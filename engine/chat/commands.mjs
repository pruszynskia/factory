// What the chat understands, the same on every transport. It runs fixed factory.sh commands
// (argument lists, no shell; issue numbers validated) and returns the text to send back.
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, openSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ENGINE } from "./secrets.mjs";
import { conversation } from "./threads.mjs";

const FACTORY = join(ENGINE, "factory.sh");
const SIMPLE = new Set(["status", "queue", "report", "limits", "agents", "pause", "resume", "stop", "digest"]);
const NUM = /^\d{1,5}$/;
export const HELP =
  "Commands: status, queue, agents, limits, report, run [N], refine, approve N, unstack N, revert N, merge N, digest, pause, resume, stop.\n" +
  "Reply to a brief, a questions message or a stuck alert to send changes or an answer.\n" +
  "Anything else goes to the coding agent, with read and write access: ask a question, or ask for a fix (name #N to work on that ticket's branch). Changes come back as a PR for you to merge. Reply in the thread to continue.";
const state = () => process.env.FACTORY_STATE ?? join(ENGINE, "..", "..", ".factory");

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

/** msg: {text, replied?} for a message or a reply, {button} for a tap. Returns the answer, or "" for nothing. */
export function handle(msg, f = runner()) {
  const out = (args, stdin) => f.run(args, stdin).out || "(no output)";
  if (msg.button) {
    const [action, n] = msg.button.split(":");
    if (!NUM.test(n ?? "")) return "";
    if (action === "approve") return out(["approve", n]);
    if (action === "ok") return out(["answer", n], "ok");
    if (action === "answer") return `Reply to the questions message for #${n} with your answers.`;
    if (action === "changes") return `Reply to the brief message for #${n} with what should change.`;
    if (action === "mergepr") return out(["mergepr", n]);
    if (action === "unstack") return out(["unstack", n]);
    return "";
  }
  const text = msg.text.trim();
  if (msg.replied) {
    let m = /(BRIEF READY|QUESTIONS) #(\d+)/.exec(msg.replied);
    if (m && NUM.test(m[2])) return out([m[1] === "BRIEF READY" ? "changes" : "answer", m[2]], text);
    m = /#(\d+) stuck/.exec(msg.replied);
    if (m && NUM.test(m[1])) return out(["unstack", m[1]], text);
  }
  const parts = text.replace(/^\//, "").split(/\s+/).filter(Boolean);
  if (!parts.length) return "";
  const cmd = parts[0].split("@")[0].toLowerCase();
  const rest = parts.slice(1);
  if (SIMPLE.has(cmd)) return out([cmd]);
  if (cmd === "run") {
    const { rc, out: why } = f.run(["canrun"]); // 1 = already running, 2 = paused (the run is saved), 0 = can start
    if (rc === 1) return why;
    f.detach(rest[0] && NUM.test(rest[0]) ? ["run", "--issue", rest[0]] : ["run"]);
    return rc === 2 ? why : "Factory run started. Send status to follow.";
  }
  if (cmd === "refine") {
    f.detach(["refine"]);
    return "Refining the next briefs.";
  }
  if (["approve", "revert"].includes(cmd) && NUM.test(rest[0] ?? "")) return out([cmd, rest[0]]);
  if (cmd === "unstack" && NUM.test(rest[0] ?? "")) return out(["unstack", rest[0]], rest.slice(1).join(" "));
  if (cmd === "merge" && rest.length === 1 && NUM.test(rest[0])) return out(["mergepr", rest[0]]);
  if (cmd === "help" && rest.length === 0) return HELP;
  return ask(msg, text, f);
}

/** Free text: the coding agent works on it in the background and answers in the same conversation. */
function ask(msg, text, f) {
  const key = String(conversation(msg.thread ?? msg.id ?? Date.now())).replace(/[^A-Za-z0-9._-]/g, "_");
  const dir = join(state(), "chat", "inbox");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${key}-${String(Date.now())}.txt`);
  writeFileSync(file, text, { mode: 0o600 });
  f.detach(["ask", "--thread", key, "--file", file]);
  return "On it. I'll answer in this thread.";
}
