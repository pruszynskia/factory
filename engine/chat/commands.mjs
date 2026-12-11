// What the chat understands, the same on every transport. It runs fixed factory.sh commands
// (argument lists, no shell; issue numbers validated) and returns the text to send back.
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, openSync } from "node:fs";
import { join } from "node:path";
import { ENGINE } from "./secrets.mjs";

const FACTORY = join(ENGINE, "factory.sh");
const SIMPLE = new Set(["status", "queue", "report", "limits", "agents", "pause", "resume", "stop", "digest"]);
const NUM = /^\d{1,5}$/;
export const HELP =
  "Commands: status, queue, agents, limits, report, run [N], refine, approve N, unstack N, revert N, digest, pause, resume, stop.\n" +
  "Reply to a brief, a questions message or a stuck alert to send changes or an answer.";

export function runner(factory = FACTORY) {
  return {
    run(args, stdin) {
      const r = spawnSync("bash", [factory, ...args], { input: stdin, encoding: "utf8", timeout: 120000 });
      return { rc: r.status ?? 1, out: `${r.stdout ?? ""}${r.stderr ?? ""}`.trim() };
    },
    detach(args) {
      const logs = join(process.env.FACTORY_STATE ?? join(ENGINE, "..", "..", ".factory"), "logs");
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
  return HELP;
}
