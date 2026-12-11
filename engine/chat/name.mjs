// The chat bot's name: "<Project> Factory" from the project name (recruiter-os → "Recruiter OS Factory"),
// or FACTORY_CHAT_NAME when set. Each project gets its own Slack app under this name.
import { projectName } from "./secrets.mjs";

const UPPER = new Set(["os", "ai", "api", "ui", "ux", "crm", "erp", "hr", "it", "cv", "cms", "sdk", "cli", "db", "qa", "io"]);

export function botName(env = process.env, project = projectName()) {
  if (env.FACTORY_CHAT_NAME) return env.FACTORY_CHAT_NAME.trim();
  const words = String(project)
    .split(/[-_.\s]+/)
    .filter(Boolean)
    .map((w) => (UPPER.has(w.toLowerCase()) ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1)));
  const base = words.join(" ");
  return /factory$/i.test(base) ? base : `${base} Factory`.trim();
}

/** Slack's handle for the bot user and a suggested channel: "recruiter-os-factory". */
export const handle = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 80);

/** The Slack app manifest for one project's bot (app names are capped at 35 characters). */
export function slackManifest(name = botName()) {
  return {
    display_information: { name: name.slice(0, 35), description: `Runs and reports the issue factory for ${name.replace(/ Factory$/, "")}` },
    features: {
      bot_user: { display_name: handle(name), always_online: true },
      // /<handle> opens the menu; /<handle> status runs a command
      slash_commands: [{ command: `/${handle(name).slice(0, 31)}`, description: "Open the factory menu", usage_hint: "[status | queue | run | …]", should_escape: false }],
    },
    oauth_config: { scopes: { bot: ["chat:write", "channels:history", "groups:history", "im:history", "commands"] } },
    settings: {
      event_subscriptions: { bot_events: ["message.channels", "message.groups", "message.im"] },
      interactivity: { is_enabled: true },
      socket_mode_enabled: true,
      org_deploy_enabled: false,
      token_rotation_enabled: false,
    },
  };
}
