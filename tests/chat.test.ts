import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain ESM module without types
import { handle, HELP, MENU } from "../engine/chat/commands.mjs";
// @ts-expect-error plain ESM module without types
import { rowsOf } from "../engine/chat/transports.mjs";

// The chat layer: one set of commands, two transports (Slack, Telegram), tokens from the keychain or env.
type Call = { args: string[]; stdin?: string };
function fake(rc = 0) {
  const calls: Call[] = [];
  const detached: string[][] = [];
  return {
    calls,
    detached,
    run: (args: string[], stdin?: string) => (calls.push({ args, stdin }), { rc: args[0] === "canrun" ? rc : 0, out: `ran ${args.join(" ")}` }),
    detach: (args: string[]) => detached.push(args),
  };
}
type Reply = { text: string; buttons: (string[] | string[][])[]; keyboard?: string[][] } | null;
const r = (msg: object, f = fake()) => handle(msg, f) as Reply;
const h = (msg: object, f = fake()) => r(msg, f)?.text ?? "";
const data = (x: Reply) => (x?.buttons ?? []).flatMap((b) => (Array.isArray(b[0]) ? (b as string[][]).map((p) => p[1]) : [b[1] as string]));

describe("chat commands", () => {
  it("runs simple commands, with or without a slash or a bot mention", () => {
    const f = fake();
    expect(h({ text: "status" }, f)).toBe("ran status");
    expect(h({ text: "/queue@factory_bot" }, f)).toBe("ran queue");
    expect(f.calls.map((c) => c.args[0])).toEqual(["status", "queue"]);
  });
  it("validates issue numbers and never passes free text as an argument", () => {
    const f = fake();
    expect(h({ text: "approve 12" }, f)).toBe("ran approve 12");
    expect(h({ text: "approve 12;rm -rf /", thread: "t1" }, f)).toContain("On it");
    expect(h({ text: "revert abc", thread: "t2" }, f)).toContain("On it");
    expect(f.calls.map((c) => c.args[0])).toEqual(["approve"]);   // the malformed ones went to the agent as text, never as arguments
    expect(h({ text: "help" }, f)).toBe(HELP);
    expect(h({ text: "unstack 7 use the old API" }, f)).toBe("ran unstack 7");
    expect(f.calls.at(-1)).toEqual({ args: ["unstack", "7"], stdin: "use the old API" });
  });
  it("starts a run in the background unless one is running", () => {
    const f = fake(0);
    expect(h({ text: "run 5" }, f)).toContain("started");
    expect(f.detached).toEqual([["run", "--issue", "5"]]);
    const busy = fake(1);
    expect(h({ text: "run" }, busy)).toBe("ran canrun");
    expect(busy.detached).toEqual([]);
  });
  it("routes replies to briefs, questions and stuck alerts with the reply as stdin", () => {
    const f = fake();
    h({ text: "drop AC3", replied: "📝 BRIEF READY #12 Logo" }, f);
    h({ text: "yes, monthly", replied: "❓ QUESTIONS #13\n1. ..." }, f);
    h({ text: "use v2", replied: "⚠️ #14 stuck: tests red" }, f);
    expect(f.calls).toEqual([
      { args: ["changes", "12"], stdin: "drop AC3" },
      { args: ["answer", "13"], stdin: "yes, monthly" },
      { args: ["unstack", "14"], stdin: "use v2" },
    ]);
  });
  it("handles button taps", () => {
    const f = fake();
    expect(h({ button: "approve:12" }, f)).toBe("ran approve 12");
    expect(h({ button: "ok:13" }, f)).toBe("ran answer 13");
    expect(f.calls.at(-1)?.stdin).toBe("ok");
    expect(h({ button: "changes:12" }, f)).toContain("Reply to the brief");
    expect(h({ button: "approve:x" }, f)).toBe("");
  });
});

describe("click first", () => {
  const picks = (out: string) => {
    const f = fake();
    f.run = (args: string[], stdin?: string) => (f.calls.push({ args, stdin }), { rc: 0, out: args[0] === "pick" ? out : `ran ${args.join(" ")}` });
    return f;
  };
  it("menu, /start and the keyboard's emoji buttons open the menu; /start also sets the keyboard", () => {
    expect(data(r({ text: "menu" }))).toContain("cmd:status");
    expect(r({ text: "menu" })?.keyboard).toBeUndefined();
    expect(r({ text: "/start" })?.keyboard?.flat()).toContain("☰ Menu");
    expect(r({ text: "☰ Menu" })?.buttons).toEqual(MENU);
    expect(r({ button: "menu" })?.buttons).toEqual(MENU);
    const f = fake();
    expect(h({ text: "📊 Status" }, f)).toBe("ran status");
    expect(h({ text: "⏸ Pause" }, f)).toBe("ran pause");
  });
  it("every menu button does something, and every answer offers the menu", () => {
    for (const d of (MENU as string[][][]).flat().map((b) => b[1])) expect(r({ button: d }, picks("")), d).not.toBeNull();
    expect(data(r({ text: "status" }))).toEqual(["cmd:queue", "cmd:run", "menu"]);
    expect(data(r({ button: "approve:3" }))).toContain("menu");
  });
  it("pickers list the tickets as buttons, one per row, and say so when there are none", () => {
    const f = picks("12\tAdd logo\n13\tFix login\nbad line");
    const x = r({ button: "pick:approve" }, f);
    expect(f.calls[0].args).toEqual(["pick", "approve"]);
    expect(x?.buttons.slice(0, 2)).toEqual([[["#12 Add logo", "approve:12"]], [["#13 Fix login", "approve:13"]]]);
    expect(data(r({ button: "pick:unstack" }, picks("7\tX")))).toEqual(["s:7", "menu"]);
    expect(data(r({ button: "pick:merge" }, picks("40\tY")))).toEqual(["pr:40", "menu"]);
    expect(h({ button: "pick:run" }, picks(""))).toBe("No ticket is ready to build.");
    expect(r({ button: "pick:nope" }, picks(""))).toBeNull();
  });
  it("a stuck ticket offers Retry and Ask the agent; the agent gets a fix request in the background", () => {
    process.env.FACTORY_STATE = mkdtempSync(join(tmpdir(), "chat-"));
    expect(data(r({ button: "s:7" }))).toEqual(["unstack:7", "fix:7", "menu"]);
    const f = fake();
    expect(h({ button: "fix:7", thread: "55" }, f)).toContain("On it");
    expect(readFileSync(f.detached[0][4], "utf8")).toContain("Ticket #7 is stuck");
  });
  it("revert and stop ask first; Cancel does nothing", () => {
    const f = fake();
    expect(data(r({ text: "revert 12" }, f))).toEqual(["yes:revert:12", "no"]);
    expect(data(r({ button: "revert:12" }, f))).toEqual(["yes:revert:12", "no"]);
    expect(data(r({ text: "stop" }, f))).toEqual(["yes:stop", "no"]);
    expect(f.calls).toEqual([]);
    h({ button: "yes:revert:12" }, f);
    h({ button: "yes:stop" }, f);
    expect(h({ button: "no" }, f)).toBe("Cancelled.");
    expect(f.calls.map((c) => c.args)).toEqual([["revert", "12"], ["stop"]]);
    expect(r({ button: "yes:revert:x" }, f)).toBeNull();
  });
  it("links open GitHub when REPO is known", () => {
    process.env.REPO = "o/r";
    expect(data(r({ button: "pr:40" }))).toEqual(["mergepr:40", "https://github.com/o/r/pull/40", "menu"]);
    delete process.env.REPO;
  });
  it("buttons pack into rows; explicit rows stay as they are", () => {
    expect(rowsOf([["a", "1"], ["b", "2"], ["c", "3"], ["d", "4"]])).toEqual([[["a", "1"], ["b", "2"], ["c", "3"]], [["d", "4"]]]);
    expect(rowsOf([["a", "1"], [["b", "2"]], ["c", "3"]])).toEqual([[["a", "1"]], [["b", "2"]], [["c", "3"]]]);
  });
});

/** A local stand-in for the Slack and Telegram APIs that records each request. */
async function api(): Promise<{ url: string; got: { path: string; auth?: string; body: Record<string, unknown> }[]; close: () => void }> {
  const got: { path: string; auth?: string; body: Record<string, unknown> }[] = [];
  const server = createServer((req: IncomingMessage, res) => {
    let data = "";
    req.on("data", (c: Buffer) => (data += c.toString()));
    req.on("end", () => {
      got.push({ path: req.url ?? "", auth: req.headers.authorization, body: data ? (JSON.parse(data) as Record<string, unknown>) : {} });
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ ok: true, result: [] }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`, got, close: () => server.close() };
}
function notify(env: Record<string, string>, ...args: string[]): Promise<number> {
  return new Promise((r) => {
    const p = spawn("node", [resolve("engine/chat/notify.mjs"), ...args], { env: { PATH: process.env.PATH ?? "", HOME: "/nonexistent", PROJECT_NAME: "t", ...env }, stdio: "ignore" });
    p.on("exit", (code) => r(code ?? 1));
  });
}

describe("chat transports", () => {
  it("telegram: sends the text and the buttons to the set-up chat", async () => {
    const s = await api();
    const rc = await notify(
      { FACTORY_CHAT: "telegram", FACTORY_TELEGRAM_API: s.url, FACTORY_TELEGRAM_TOKEN: "1:abc", FACTORY_TELEGRAM_CHAT: "42" },
      "--buttons", '[["Approve","approve:12"]]', "📝 BRIEF READY #12",
    );
    s.close();
    expect(rc).toBe(0);
    expect(s.got[0].path).toBe("/bot1:abc/sendMessage");
    expect(s.got[0].body).toEqual({ chat_id: "42", text: "📝 BRIEF READY #12", reply_markup: { inline_keyboard: [[{ text: "Approve", callback_data: "approve:12" }]] } });
  });
  it("slack: posts with the bot token, and buttons as Block Kit actions", async () => {
    const s = await api();
    await notify(
      { FACTORY_CHAT: "slack", FACTORY_SLACK_API: s.url, FACTORY_SLACK_BOT_TOKEN: "xoxb-1", FACTORY_SLACK_APP_TOKEN: "xapp-1", FACTORY_SLACK_CHANNEL: "C1", FACTORY_SLACK_USER: "U1" },
      "--buttons", '[["Approve","approve:12"],["Needs changes","changes:12"]]', "hello",
    );
    s.close();
    expect(s.got[0].path).toBe("/chat.postMessage");
    expect(s.got[0].auth).toBe("Bearer xoxb-1");
    const body = s.got[0].body as { channel: string; text: string; blocks: { elements?: { value: string }[] }[] };
    expect(body.channel).toBe("C1");
    expect(body.text).toBe("hello");
    expect(body.blocks[1].elements?.map((e) => e.value)).toEqual(["approve:12", "changes:12"]);
  });
  it("auto picks the chat that has its tokens, and with none never fails the caller", async () => {
    const s = await api();
    await notify({ FACTORY_TELEGRAM_API: s.url, FACTORY_TELEGRAM_TOKEN: "1:abc", FACTORY_TELEGRAM_CHAT: "42" }, "hi");
    s.close();
    expect(s.got.map((g) => g.path)).toEqual(["/bot1:abc/sendMessage"]);
    expect(await notify({ FACTORY_CHAT: "none" }, "hi")).toBe(0);
  });
  it("the engine's notify goes through the chat layer and the dispatcher knows chat", () => {
    const src = execFileSync("cat", [resolve("engine/modules/helpers.sh"), resolve("engine/factory.sh")], { encoding: "utf8" });
    expect(src).toContain('node "$SCRIPTS/chat/notify.mjs"');
    expect(src).toContain('chat) exec node "$SCRIPTS/chat/setup.mjs"');
    expect(src).toContain('chat-serve) exec node "$SCRIPTS/chat/serve.mjs"');
  });
});

/** The smallest WebSocket server that Socket Mode needs: a handshake, server text frames, masked client frames. */
function wsServer(onClientText: (t: string) => void) {
  const sockets: import("node:net").Socket[] = [];
  const server = createServer((req, res) => {
    // apps.connections.open
    res.setHeader("Content-Type", "application/json");
    let data = "";
    req.on("data", (c: Buffer) => (data += c.toString()));
    req.on("end", () => {
      const port = (server.address() as AddressInfo).port;
      if (req.url === "/apps.connections.open") res.end(JSON.stringify({ ok: true, url: `ws://127.0.0.1:${String(port)}/socket` }));
      else if (req.url === "/conversations.replies") res.end(JSON.stringify({ ok: true, messages: [{ text: "📝 BRIEF READY #12 Logo" }] }));
      else res.end(JSON.stringify({ ok: true }));
    });
  });
  server.on("upgrade", (req, socket) => {
    const key = req.headers["sec-websocket-key"] as string;
    const accept = createHash("sha1").update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    sockets.push(socket);
    let buf = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      for (;;) {
        if (buf.length < 6) return;
        let len = buf[1] & 0x7f;
        let off = 2;
        if (len === 126) (len = buf.readUInt16BE(2)), (off = 4);
        if (buf.length < off + 4 + len) return;
        const mask = buf.subarray(off, off + 4);
        const p = Buffer.from(buf.subarray(off + 4, off + 4 + len).map((x, i) => x ^ mask[i % 4]));
        if ((buf[0] & 0x0f) === 1) onClientText(p.toString());
        buf = buf.subarray(off + 4 + len);
      }
    });
  });
  const send = (obj: object) => {
    const p = Buffer.from(JSON.stringify(obj));
    const head = p.length < 126 ? Buffer.from([0x81, p.length]) : Buffer.from([0x81, 126, p.length >> 8, p.length & 255]);
    for (const s of sockets) s.write(Buffer.concat([head, p]));
  };
  return { server, send, sockets };
}

describe("slack socket mode", () => {
  it("acks every envelope, answers only the set-up person in the set-up channel, and resolves thread replies", async () => {
    const acks: string[] = [];
    const ws = wsServer((t) => acks.push((JSON.parse(t) as { envelope_id: string }).envelope_id));
    await new Promise<void>((r) => ws.server.listen(0, "127.0.0.1", r));
    Object.assign(process.env, {
      FACTORY_SLACK_API: `http://127.0.0.1:${String((ws.server.address() as AddressInfo).port)}`,
      FACTORY_SLACK_BOT_TOKEN: "xoxb-1", FACTORY_SLACK_APP_TOKEN: "xapp-1", FACTORY_SLACK_CHANNEL: "C1", FACTORY_SLACK_USER: "U1",
    });
    // @ts-expect-error plain ESM module without types
    const { slack } = (await import("../engine/chat/transports.mjs")) as { slack: () => { listen: (on: (m: object) => Promise<void>) => Promise<void> } };
    const seen: object[] = [];
    void slack().listen(async (m) => { seen.push(m); });
    for (let i = 0; i < 50 && !ws.sockets.length; i++) await new Promise((r) => setTimeout(r, 20));
    const msg = (id: string, event: object) => ws.send({ envelope_id: id, type: "events_api", payload: { event: { type: "message", channel: "C1", user: "U1", ts: "2", ...event } } });
    msg("e1", { text: "status" });
    msg("e2", { text: "status", user: "U2" });
    msg("e3", { text: "status", channel: "C9" });
    msg("e4", { text: "drop AC3", thread_ts: "1" });
    ws.send({ envelope_id: "e5", type: "interactive", payload: { type: "block_actions", user: { id: "U1" }, actions: [{ value: "approve:12" }] } });
    ws.send({ envelope_id: "e6", type: "interactive", payload: { type: "block_actions", user: { id: "U2" }, actions: [{ value: "approve:12" }] } });
    for (let i = 0; i < 100 && (acks.length < 6 || seen.length < 3); i++) await new Promise((r) => setTimeout(r, 20));
    for (const s of ws.sockets) s.destroy();
    ws.server.close();
    expect(acks).toEqual(["e1", "e2", "e3", "e4", "e5", "e6"]);
    expect(seen).toEqual([
      { text: "status", replied: undefined, id: "2", thread: "2" },
      { text: "drop AC3", replied: "📝 BRIEF READY #12 Logo", id: "2", thread: "1" },
      { button: "approve:12", thread: undefined },
    ]);
  });
});

describe("bot name", () => {
  // @ts-expect-error plain ESM module without types
  const load = async () => (await import("../engine/chat/name.mjs")) as { botName: (e: object, p: string) => string; handle: (n: string) => string; slackManifest: (n: string) => { display_information: { name: string }; features: { bot_user: { display_name: string } } } };
  it("is '<Project> Factory' from the project name, acronyms in capitals", async () => {
    const { botName } = await load();
    expect(botName({}, "recruiter-os")).toBe("Recruiter OS Factory");
    expect(botName({}, "my_shop")).toBe("My Shop Factory");
    expect(botName({}, "invoice-factory")).toBe("Invoice Factory");
  });
  it("FACTORY_CHAT_NAME wins", async () => {
    const { botName } = await load();
    expect(botName({ FACTORY_CHAT_NAME: "Shop Bot" }, "recruiter-os")).toBe("Shop Bot");
  });
  it("the Slack manifest carries the name and a matching handle, so two projects get two apps", async () => {
    const { slackManifest } = await load();
    const m = slackManifest("Recruiter OS Factory");
    expect(m.display_information.name).toBe("Recruiter OS Factory");
    expect(m.features.bot_user.display_name).toBe("recruiter-os-factory");
    expect(slackManifest("Other App Factory").features.bot_user.display_name).toBe("other-app-factory");
  });
});

describe("chat agent: free text", () => {
  it("goes to the agent in the background, in its conversation, with the text in a private file", () => {
    const state = mkdtempSync(join(tmpdir(), "chat-state-"));
    process.env.FACTORY_STATE = state;
    const f = fake();
    expect(h({ text: "why is #12 stuck? fix the flaky test", thread: "1700.0002" }, f)).toContain("On it");
    const [cmd, , key, , file] = f.detached[0];
    expect([cmd, key]).toEqual(["ask", "1700.0002"]);
    expect(readFileSync(file, "utf8")).toBe("why is #12 stuck? fix the flaky test");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    Reflect.deleteProperty(process.env, "FACTORY_STATE");
  });
  it("merge N and the Merge button merge a PR; unstack button unstacks", () => {
    const f = fake();
    expect(h({ text: "merge 34" }, f)).toBe("ran mergepr 34");
    expect(h({ button: "mergepr:34" }, f)).toBe("ran mergepr 34");
    expect(h({ button: "unstack:7" }, f)).toBe("ran unstack 7");
  });
});
