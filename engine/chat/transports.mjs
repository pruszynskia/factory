// One interface, two chats. A transport sends a message (with optional buttons) and listens for
// messages, replies and button taps from the one person it is set up for. Node built-ins only.
import { getSecret } from "./secrets.mjs";

const json = async (res) => {
  const body = await res.json();
  if (body.ok === false) throw new Error(`${res.url.split("/").pop()}: ${body.error ?? body.description ?? "failed"}`);
  return body;
};
const post = (url, payload, headers = {}) =>
  fetch(url, { method: "POST", headers: { "Content-Type": "application/json; charset=utf-8", ...headers }, body: JSON.stringify(payload) }).then(json);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const isUrl = (d) => /^https:\/\//.test(d);
/** buttons: [text, data] pairs, packed `per` to a row, or rows of pairs kept as they are. Data that is an https URL opens it. */
export function rowsOf(buttons = [], per = 3) {
  const rows = [];
  let cur = [];
  for (const b of buttons) {
    if (Array.isArray(b[0])) {
      if (cur.length) rows.push(cur), (cur = []);
      rows.push(b);
    } else if (cur.push(b) === per) rows.push(cur), (cur = []);
  }
  if (cur.length) rows.push(cur);
  return rows;
}

/** Telegram: bot token + your chat id. Long polling, nothing to host. */
export function telegram() {
  const token = getSecret("telegram-token");
  const chat = getSecret("telegram-chat");
  if (!token || !chat) return null;
  const api = (m, p) => post(`${process.env.FACTORY_TELEGRAM_API ?? "https://api.telegram.org"}/bot${token}/${m}`, p);
  return {
    name: "telegram",
    async send(text, buttons, thread, opts = {}) {
      if (opts.keyboard)
        await api("sendMessage", { chat_id: chat, text: "Quick buttons are under the text box. Tap ☰ Menu for everything.", reply_markup: { keyboard: opts.keyboard.map((r) => r.map((t) => ({ text: t }))), is_persistent: true, resize_keyboard: true } });
      const p = { chat_id: chat, text: text.slice(0, 3900) || "(no output)" };
      if (buttons?.length) p.reply_markup = { inline_keyboard: rowsOf(buttons).map((r) => r.map(([t, d]) => (isUrl(d) ? { text: t, url: d } : { text: t, callback_data: d }))) };
      if (thread) p.reply_parameters = { message_id: Number(thread), allow_sending_without_reply: true };
      return String((await api("sendMessage", p)).result?.message_id ?? "");
    },
    async listen(on) {
      let offset = 0;
      for (;;) {
        let updates = [];
        try {
          updates = (await api("getUpdates", { offset, timeout: 50 })).result;
        } catch {
          await sleep(5000);
        }
        for (const u of updates) {
          offset = u.update_id + 1;
          if (u.message && String(u.message.chat.id) === chat && u.message.text)
            // a conversation is a reply chain: a reply continues the message it answers, a new message starts one
            await on({ text: u.message.text, replied: u.message.reply_to_message?.text, id: String(u.message.message_id), replyTo: String(u.message.message_id), thread: String(u.message.reply_to_message?.message_id ?? u.message.message_id) });
          if (u.callback_query) {
            await api("answerCallbackQuery", { callback_query_id: u.callback_query.id }).catch(() => {});
            if (String(u.callback_query.from.id) === chat) await on({ button: u.callback_query.data, thread: String(u.callback_query.message?.message_id ?? "") });
          }
        }
      }
    },
  };
}

/** Slack: a bot token (xoxb-), an app-level token (xapp-) for Socket Mode, the channel and your user id. */
export function slack() {
  const bot = getSecret("slack-bot-token");
  const app = getSecret("slack-app-token");
  const channel = getSecret("slack-channel");
  const user = getSecret("slack-user");
  if (!bot || !app || !channel || !user) return null;
  const base = process.env.FACTORY_SLACK_API ?? "https://slack.com/api";
  const api = (m, p, tok = bot) => post(`${base}/${m}`, p, { Authorization: `Bearer ${tok}` });
  const button = ([t, d], i) => ({ type: "button", text: { type: "plain_text", text: t.slice(0, 75) }, action_id: `b${String(i)}`, ...(isUrl(d) ? { url: d } : { value: d }) });
  const blocks = (text, buttons) => [
    { type: "section", text: { type: "mrkdwn", text: text.slice(0, 2900) } },
    ...rowsOf(buttons, 5).map((r) => ({ type: "actions", elements: r.map(button) })),
  ];
  return {
    name: "slack",
    async send(text, buttons, thread) {
      const t = text.slice(0, 3900) || "(no output)";
      const r = await api("chat.postMessage", { channel, text: t, ...(buttons?.length ? { blocks: blocks(t, buttons) } : {}), ...(thread ? { thread_ts: thread } : {}) });
      return String(r.ts ?? "");
    },
    async listen(on) {
      for (;;) {
        try {
          const { url } = await api("apps.connections.open", {}, app);
          await socket(url, async (env) => {
            const p = env.payload ?? {};
            if (env.type === "events_api") {
              const e = p.event ?? {};
              if (e.type !== "message" || e.subtype || e.bot_id || e.user !== user || e.channel !== channel || !e.text) return;
              let replied;
              if (e.thread_ts && e.thread_ts !== e.ts) {
                const r = await api("conversations.replies", { channel, ts: e.thread_ts, limit: 1 }).catch(() => null);
                replied = r?.messages?.[0]?.text;
              }
              // a conversation is a Slack thread: its first message's ts
              await on({ text: e.text, replied, id: e.ts, thread: e.thread_ts ?? e.ts });
            } else if (env.type === "interactive" && p.type === "block_actions" && p.user?.id === user) {
              for (const a of p.actions ?? []) if (a.value) await on({ button: a.value, thread: p.message?.thread_ts ?? p.message?.ts });
            } else if (env.type === "slash_commands" && p.user_id === user) {
              // /<bot handle> [command]: the menu, or the command, answered in the channel
              await on({ text: p.text?.trim() || "menu" });
            }
          });
        } catch {
          /* reconnect below */
        }
        await sleep(5000);
      }
    },
  };
}

/** Socket Mode: ack every envelope at once, then handle them one by one, in order; resolves when Slack closes the socket. */
function socket(url, handle) {
  return new Promise((resolve) => {
    const ws = new WebSocket(url);
    let queue = Promise.resolve();
    ws.addEventListener("message", (m) => {
      let env;
      try {
        env = JSON.parse(String(m.data));
      } catch {
        return;
      }
      if (env.envelope_id) ws.send(JSON.stringify({ envelope_id: env.envelope_id }));
      if (env.type === "disconnect") ws.close();
      else if (env.envelope_id) queue = queue.then(() => handle(env)).catch(() => {});
    });
    ws.addEventListener("close", () => resolve());
    ws.addEventListener("error", () => resolve());
  });
}

/** The chat named by FACTORY_CHAT (slack | telegram), or with auto/unset the first one that has its tokens. */
export function pick(name = process.env.FACTORY_CHAT ?? "auto") {
  if (name === "slack") return slack();
  if (name === "telegram") return telegram();
  if (name === "none") return null;
  return slack() ?? telegram();
}
