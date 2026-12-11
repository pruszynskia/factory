#!/usr/bin/env node
// factory chat slack | telegram: stores the tokens in the OS keychain, sends a test message, and says
// what to put in factory.env. Tokens are typed without echo and never written to a file.
import { stdin, stdout } from "node:process";
import { createInterface } from "node:readline/promises";
import { getSecret, setSecret } from "./secrets.mjs";
import { slack, telegram } from "./transports.mjs";

const which = process.argv[2];
const log = (s) => stdout.write(`${s}\n`);

export const SLACK_MANIFEST = {
  display_information: { name: "Factory", description: "Runs and reports the issue factory" },
  features: { bot_user: { display_name: "factory", always_online: true } },
  oauth_config: { scopes: { bot: ["chat:write", "channels:history", "groups:history", "im:history"] } },
  settings: {
    event_subscriptions: { bot_events: ["message.channels", "message.groups", "message.im"] },
    interactivity: { is_enabled: true },
    socket_mode_enabled: true,
    org_deploy_enabled: false,
    token_rotation_enabled: false,
  },
};

async function ask(rl, q, { secret = false, def = "" } = {}) {
  if (!secret) return (await rl.question(`${q}${def ? ` [${def}]` : ""}: `)).trim() || def;
  stdout.write(`${q} (hidden): `);
  const write = rl._writeToOutput;
  rl._writeToOutput = () => {};
  const a = (await rl.question("")).trim();
  rl._writeToOutput = write;
  stdout.write("\n");
  return a;
}

async function main() {
  if (which !== "slack" && which !== "telegram") {
    log("Usage: factory chat slack | telegram");
    process.exit(2);
  }
  if (!stdin.isTTY) {
    log("Run this in a terminal: it asks for the tokens.");
    process.exit(2);
  }
  const rl = createInterface({ input: stdin, output: stdout });
  try {
    if (which === "slack") {
      log("1. https://api.slack.com/apps > Create New App > From a manifest, pick the workspace, paste:\n");
      log(JSON.stringify(SLACK_MANIFEST, null, 2));
      log("\n2. Install it to the workspace. Copy the Bot User OAuth Token (xoxb-...) from OAuth & Permissions.");
      log("3. Basic Information > App-Level Tokens > Generate, scope connections:write. Copy it (xapp-...).");
      log("4. Invite the bot to a channel (/invite @factory), or use its DM. Channel id: channel details, at the bottom.");
      log("5. Your member id: your profile > ... > Copy member ID.\n");
      for (const [key, q, secret, re] of [
        ["slack-bot-token", "Bot token (xoxb-...)", true, /^xoxb-/],
        ["slack-app-token", "App-level token (xapp-...)", true, /^xapp-/],
        ["slack-channel", "Channel id (C..., G... or D...)", false, /^[CGD][A-Z0-9]+$/],
        ["slack-user", "Your member id (U...)", false, /^[UW][A-Z0-9]+$/],
      ]) {
        const v = await ask(rl, q, { secret, def: secret ? "" : (getSecret(key) ?? "") });
        if (!re.test(v)) throw new Error(`that does not look like a ${q.toLowerCase()}`);
        log(`saved as ${setSecret(key, v)}`);
      }
    } else {
      log("1. In Telegram, message @BotFather: /newbot, pick a name, copy the token.");
      const token = await ask(rl, "Bot token", { secret: true });
      if (!/^\d+:[\w-]+$/.test(token)) throw new Error("that does not look like a bot token");
      log(`saved as ${setSecret("telegram-token", token)}`);
      log("2. Now send any message to your bot. Waiting...");
      const base = process.env.FACTORY_TELEGRAM_API ?? "https://api.telegram.org";
      let chat;
      while (!chat) {
        const r = await (await fetch(`${base}/bot${token}/getUpdates?timeout=50`)).json();
        chat = r.result?.find((u) => u.message)?.message.chat.id;
      }
      log(`saved as ${setSecret("telegram-chat", String(chat))}`);
    }
  } finally {
    rl.close();
  }
  const t = which === "slack" ? slack() : telegram();
  if (!t) throw new Error("the keychain did not return the tokens just saved");
  await t.send(`✅ The factory can reach you on ${which}. Send help for the commands.`);
  log(`\nSent a test message. Set FACTORY_CHAT=${which} in .factory/config/factory.env, then:`);
  const pm = (process.env.npm_config_user_agent ?? "").split("/")[0];
  const run = { pnpm: "pnpm dlx", yarn: "yarn dlx", bun: "bunx" }[pm] ?? "npx";
  log(`  ${run} @pruszynskia/factory service install   (runs the chat bot in the background with the factory)`);
}

main().catch((e) => {
  process.stderr.write(`factory chat: ${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});
