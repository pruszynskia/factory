# Chat

Run and answer the factory from your phone. Slack is the main chat, Telegram the backup; both sit behind
one interface (`engine/chat/`), so the commands, buttons and replies work the same on each.

```sh
npx @pruszynskia/factory chat slack       # or: chat telegram
```

It walks you through creating the bot, asks for the tokens without echoing them, stores them in the OS
keychain (macOS Keychain, or `secret-tool` on Linux) as `<PROJECT_NAME>-slack-bot-token` and so on, and sends
a test message. Then set `FACTORY_CHAT=slack` in `.factory/config/factory.env` and run
`npx @pruszynskia/factory service install`: it adds the chat bot next to the 15-minute tick.

## More than one project

Give each project its own Slack app, in the same workspace: Slack hands each message to only one bot connected
to an app, so a shared app could answer from the wrong project. `factory chat slack` names the app after the
project, `recruiter-os` becomes **Recruiter OS Factory** with the handle `@recruiter-os-factory`, and suggests a
channel of the same name. Set `FACTORY_CHAT_NAME` in `.factory/config/factory.env` for another name. Each
project keeps its own tokens (`<PROJECT_NAME>-slack-...` in the keychain). A free Slack plan allows 10 apps.

In CI or a container, env vars win over the keychain: `FACTORY_SLACK_BOT_TOKEN`, `FACTORY_SLACK_APP_TOKEN`,
`FACTORY_SLACK_CHANNEL`, `FACTORY_SLACK_USER`, `FACTORY_TELEGRAM_TOKEN`, `FACTORY_TELEGRAM_CHAT`.

## What you can send

| Message | Does |
|---|---|
| `status`, `queue`, `agents`, `limits`, `report`, `digest` | shows it |
| `run` / `run 12` | starts a run (or one ticket) in the background |
| `refine` | writes the next briefs |
| `approve 12`, `revert 12`, `unstack 12 <hint>` | as the engine commands |
| `pause`, `resume`, `stop` | as the engine commands |
| a reply to a brief | sends your changes to that brief |
| a reply to a questions message | sends your answers |
| a reply to a stuck alert | gives the ticket your hint and retries it |

Buttons on briefs and questions (Approve, Needs changes, Accept all proposals) do the same with one tap.
On Slack, reply in the message's thread.

## Safety

- The bot answers one person only: the Slack member id or Telegram chat id you set up. Everyone else is ignored.
- It runs fixed `factory.sh` commands with argument lists, never a shell; issue numbers must be digits.
- Slack uses Socket Mode: no public URL, nothing to host. Telegram uses long polling.
- `FACTORY_CHAT=none` turns chat off; without a chat, alerts become desktop notifications.
