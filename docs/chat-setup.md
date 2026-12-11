# Setting up Slack or Telegram

Step by step, from nothing to a bot that answers you. About 10 minutes for Slack, 3 for Telegram. You need the
factory installed in the project (`npx @pruszynskia/factory init`) and a terminal in the project's folder.

Until the npm package is published, run `node <your factory clone>/bin/factory.mjs` wherever this page says
`npx @pruszynskia/factory`.

What the chat does once it runs: [chat.md](chat.md). Which one to pick: Slack is the main chat (threads, slash
command, buttons, one app per project). Telegram is the quick backup (one bot, buttons and a keyboard under the
text box). You can set up both and switch with one line.

## Slack

### 1. Create the app

```sh
npx @pruszynskia/factory chat slack
```

It prints a Slack app manifest named after the project (`recruiter-os` → **Recruiter OS Factory**). Then:

1. Open <https://api.slack.com/apps> → **Create New App** → **From a manifest** → pick the workspace.
2. Switch to **JSON**, paste the manifest, **Next**, **Create**.

The manifest already turns on everything the factory needs, so there is nothing to click through:

| Setting | Value | Why |
|---|---|---|
| Bot scopes | `chat:write`, `channels:history`, `groups:history`, `im:history`, `commands` | post, read your messages, the slash command |
| Events | `message.channels`, `message.groups`, `message.im` | your messages reach the bot |
| Interactivity | on | buttons |
| Socket Mode | on | no public URL, nothing to host |
| Slash command | `/<app-handle>`, e.g. `/recruiter-os-factory` | opens the menu from any channel |

### 2. Two tokens

The terminal asks for them one after the other. They are different tokens from different pages:

| It asks for | Starts with | Where in the app's settings |
|---|---|---|
| Bot token | `xoxb-` | **Install App** (or OAuth & Permissions) → **Install to Workspace** → Bot User OAuth Token |
| App-level token | `xapp-` | **Basic Information** → **App-Level Tokens** → **Generate Token and Scopes**, any name, scope `connections:write` |

Paste each one when asked; nothing shows while you paste. The prompt refuses a token with the wrong prefix.

### 3. Channel and your member id

1. Make a channel, e.g. `#recruiter-os-factory`, and add the bot: type `/invite @recruiter-os-factory` there.
   A private channel or a DM with the bot works too.
2. **Channel id**: open the channel name → the bottom of the **About** tab (`C…`, `G…` for private, `D…` for a DM).
3. **Your member id**: your profile picture → **Profile** → **⋮** → **Copy member ID** (`U…`).

The bot answers only that member, only in that channel. Everyone else is ignored.

### 4. Turn it on

The terminal sends a test message (✅ … can reach you on slack). Then:

```sh
echo 'FACTORY_CHAT=slack' >> .factory/config/factory.env
npx @pruszynskia/factory service install
```

`service install` runs the bot in the background next to the 15-minute tick (launchd on macOS, a systemd user
service on Linux), and starts it again after a reboot. In Slack, send `menu`.

### An app you made before the slash command existed

Buttons work as they are. For `/<app-handle>`: run `npx @pruszynskia/factory chat manifest`, then in the app's
settings open **App Manifest**, replace it with the output, **Save**, and **reinstall** the app when Slack asks
(it adds the `commands` scope). The tokens stay the same.

### More than one project

One Slack app per project, each in its own channel: Slack hands a message to only one connection per app, so a
shared app could answer from the wrong project. Run `chat slack` in each project; each gets its own name, handle,
slash command and keychain items. Set `FACTORY_CHAT_NAME="Other Name"` in `factory.env` before running it to
choose another name.

Free Slack plan: up to 10 apps per workspace, and messages older than 90 days are hidden. Neither matters to the
factory: it keeps its own state, and the digest comes every day.

## Telegram

```sh
npx @pruszynskia/factory chat telegram
```

1. In Telegram, open **@BotFather** → `/newbot` → give it a name (e.g. *Recruiter OS Factory*) and a username
   ending in `bot`. BotFather replies with a token like `123456789:AA…`.
2. Paste the token when the terminal asks (nothing shows while you paste).
3. The terminal waits: send any message to your new bot. It reads your chat id from that message and saves it.
   Only that chat is answered from then on.
4. It sends a test message. Then:

```sh
echo 'FACTORY_CHAT=telegram' >> .factory/config/factory.env
npx @pruszynskia/factory service install
```

Send `/start` to the bot: you get the menu and the ☰ Menu, 📊 Status, ▶️ Run, ⏸ Pause keys under the text box.

## Where the tokens live

Never in a file or the repo. `chat slack|telegram` stores them in the OS keychain, named `<PROJECT_NAME>-<key>`:

| Key | Holds |
|---|---|
| `slack-bot-token`, `slack-app-token` | the two Slack tokens |
| `slack-channel`, `slack-user` | the channel id and your member id |
| `telegram-token`, `telegram-chat` | the bot token and your chat id |

- **macOS**: Keychain Access, login keychain, search for the project name. Delete an item there to remove it.
- **Linux**: libsecret's `secret-tool` (install `libsecret-tools`); it needs a desktop session or a running
  keyring. On a server without one, use env vars instead.
- **CI or a container**: env vars win over the keychain: `FACTORY_SLACK_BOT_TOKEN`, `FACTORY_SLACK_APP_TOKEN`,
  `FACTORY_SLACK_CHANNEL`, `FACTORY_SLACK_USER`, `FACTORY_TELEGRAM_TOKEN`, `FACTORY_TELEGRAM_CHAT`.

To change a token, run `chat slack` or `chat telegram` again: it overwrites the items (channel and member id are
offered as defaults).

## Switching or turning off

In `.factory/config/factory.env`:

```sh
FACTORY_CHAT=slack      # or telegram; auto = whichever has its tokens (Slack first); none = off
```

Then `npx @pruszynskia/factory service install` again, so the bot restarts on the new chat. With `none`, alerts
become desktop notifications.

## Troubleshooting

| What you see | Cause and fix |
|---|---|
| `that does not look like a bot token (xoxb-...)` | You pasted the app-level token (`xapp-`) or the signing secret. The bot token is on **Install App**. |
| `that does not look like a app-level token (xapp-...)` | You pasted the bot token. Generate the app-level one on **Basic Information**. |
| `that does not look like …` although you pasted the right token | The paste was empty: some terminals drop a paste into a hidden prompt. Run it again, paste with ⌘V / Ctrl+Shift+V, wait a second, then Enter. |
| The bot connects but never gets messages | The app-level token lacks the `connections:write` scope: generate a new one with it and run `chat slack` again. |
| `secret-tool` errors, or `the keychain did not return the tokens just saved` | Linux without a keyring: use the env vars above. macOS: unlock the login keychain. |
| No test message in Slack | The bot is not in the channel: `/invite @<app-handle>` there, then run `chat slack` again. |
| The bot does not answer | `npx @pruszynskia/factory service status`; the bot's log is `.factory/logs/factory-chat.<folder>.log`. Check `FACTORY_CHAT` in `factory.env`, and that you write in the set-up channel as the set-up member. |
| `not_in_channel`, `channel_not_found` | Wrong channel id, or the bot was removed from it. |
| `invalid_auth` or `token_revoked` | The app was reinstalled or deleted: run `chat slack` again with the new tokens. |
| Buttons do nothing on Slack | Interactivity is off: paste the manifest again (see above). |
| `/<app-handle>` says it is not a valid command | The app predates the slash command: update the manifest and reinstall. |
| Telegram stays at "Waiting..." | Send the message to the bot you just made (its username from BotFather), not to BotFather. |
| Telegram bot answers nobody | The chat id belongs to another chat: run `chat telegram` again and message the bot from your own account. |

## From the terminal

Everything the chat does also works in a terminal in the project's folder, without any chat set up:

```sh
npx @pruszynskia/factory status          # what is running, stuck, waiting
npx @pruszynskia/factory queue           # what comes next
npx @pruszynskia/factory run             # work the queue now (or: run --issue 12)
npx @pruszynskia/factory approve 12      # approve a brief
echo "use the v2 API" | npx @pruszynskia/factory unstack 12   # retry a stuck ticket with a hint
npx @pruszynskia/factory digest          # today's summary
```

Every engine command is listed in the [README](../README.md#commands). `bash .factory/engine/factory.sh <command>`
does the same without npx.
