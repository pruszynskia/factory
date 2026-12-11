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
| `merge 12` | merges PR 12 once its checks are green |
| anything else | goes to the project's agent (below) |

Buttons on briefs and questions (Approve, Needs changes, Accept all proposals) do the same with one tap.
On Slack, reply in the message's thread.

## Talk to the agent

Any message that is not a command goes to the project's agent, with read and write access to the repo.

- **One thread, one conversation.** The answer comes in the same thread (on Telegram, as a reply). Write again in
  that thread and the agent resumes the same session, in the same folder.
- **Questions** ("why is #12 stuck?") get an answer. Nothing is pushed.
- **Changes** ("fix the failing lint on main") are made in a fresh worktree on a `chat/<time>` branch from
  `origin/main`. When the agent commits, the factory pushes the branch, runs the gates, opens a PR labelled
  `needs-human-review` and sends a **Merge PR** button. The button (or `merge N`) merges only when every check is
  green. Nothing merges on its own.
- **A stuck ticket**: name it (`fix #12: the test needs the seed data`) and the agent works on that ticket's
  worktree and `agent/12` branch. It refuses while the factory is working on that ticket. When it has pushed,
  send `unstack 12` and the factory carries on.
- One message at a time per thread: while the agent works, a new message in that thread gets "Still working".

Settings in `factory.env`:

| Setting | Default | |
|---|---|---|
| `AGENT_CHAT` | `FACTORY_AGENT` | which agent talks to you |
| `MODEL_CHAT` | `MODEL_IMPL` | its model |
| `CHAT_TIMEOUT` | `1800` | seconds per message |

Chat sessions count toward `MAX_AGENT_MINUTES_DAY` and the plan limits, like every other role.

## Safety

- The bot answers one person only: the Slack member id or Telegram chat id you set up. Everyone else is ignored.
- It runs fixed `factory.sh` commands with argument lists, never a shell; issue numbers must be digits.
- Free text reaches the agent through a private file (mode 600), never a command line. The agent has the
  implementer's tools and guardrail hooks, plus read-only `gh` look-ups (issues, PRs, checks, runs). It cannot
  merge, close issues, push or call `gh api`; the factory pushes and opens the PR for it.
- Agent changes always go through a branch and a PR; the gates run before the PR opens and CI runs on it.
- Replies and PR bodies are scrubbed of token shapes (Slack, GitHub, OpenAI-style, AWS, Telegram, private keys)
  and of the project's own `PROJECT_SECRET_RE` before they are sent.
- Slack uses Socket Mode: no public URL, nothing to host. Telegram uses long polling.
- `FACTORY_CHAT=none` turns chat off; without a chat, alerts become desktop notifications.
