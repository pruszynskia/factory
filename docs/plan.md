# Plan: from an idea to GitHub issues

Describe what you want, a new app, a feature or a bug fix, and the factory turns it into a roadmap, a GitHub
Project and issues in the factory's ticket format. The issues start as `needs-triage`, so the Refiner writes the
full briefs and you approve them as usual.

```sh
factory plan "a habit tracker for people with ADHD" --kind app
factory plan "export the report as PDF" --kind feature
factory plan "the invoice total ignores discounts" --kind bug
```

It works the same from the terminal, from Slack or Telegram (🗺 Plan, then buttons) and from a coding agent that
has the `plan` skill. One rule holds everywhere: **nothing is created on GitHub until you approve the plan.**

## The questions

Each question is a prompt in the terminal, a row of buttons in the chat and a JSON object for an agent
(`--json`). You answer only what applies.

| Question | When | Choices |
|---|---|---|
| What do you want to plan? | `--kind` not given | New app, Feature, Bug fix |
| Where should the app live? | new app | new private repo, new public repo, this project's repo |
| Which boilerplate? | new repo | Plain repo, Next.js + Supabase |
| Run deep competitor research? | new app, nothing saved | Yes, Skip |
| Which business model? | new app | the models the research found (or freemium, subscription, one-time, pay per use) |
| Pricing? | new app | the pricing options of that model |
| Create this on GitHub? | always, last | Create, Needs changes (you say what), Cancel. Features and bugs can also add a new Project |

## What the research does

Deep research searches the web (about 12 searches, `PLAN_RESEARCH_SEARCHES`), finds the best-selling or most used
similar apps, what they charge and how they earn, what their users complain about, the gaps, and the features that
would let your app stand out. It proposes three to five business models with pricing options for you to choose from.
The roadmap then turns the gaps into issues labelled `differentiator`.

It is the expensive step, so: you are asked first, the result is saved in `.factory/plan-cache` and reused for the
same idea for 30 days, and only this step gets web access. Everything else is a cheap run on `MODEL_PLAN`
(`MODEL_RESEARCH` for the research; both default to the implementer's model, and `AGENT_PLAN` picks another agent).

## What gets created

After you approve, in this order, and a failed run resumes where it stopped (`factory plan next ID`):

1. For a new app: the repo, cloned beside the current project, with a README, `.gitignore` and the factory set up
   for the chosen stack. The first issue is the scaffold, which the factory builds like any other ticket.
2. A GitHub Project linked to the repo (new apps, or when you choose it). Needs `gh auth refresh -s project` once.
3. The labels, one milestone per roadmap stage, and the issues in dependency order with `Blocked by` filled in.
4. A `Roadmap: <title>` issue with a checklist of every issue.

At most 40 issues per plan (`PLAN_MAX_ISSUES`), each sized for one pull request.

## Commands

| Command | |
|---|---|
| `plan "idea" [--kind K] [--repo private\|public\|existing] [--stack S] [--research yes\|no] [--model ID] [--pricing ID]` | Start; flags answer questions in advance |
| `plan ... --yes` | Take the recommended answer to every question except the last |
| `plan ... --create` | Also approve the plan (only when you have already decided) |
| `plan answer ID GATE VALUE [--text "..."]` | Answer the question a plan waits on |
| `plan next ID`, `show ID`, `list`, `cancel ID` | Resume, look, list, drop |
| `plan prompt ID research\|roadmap`, `schema research\|plan`, `import ID research\|plan FILE` | For an agent that does the research or roadmap itself and hands the JSON in |

## In a coding agent

The `plan` skill (installed with `init`, or from the Claude Code plugin) tells the agent to run the flow above, put
each question to you, and never answer one for you. Without the engine installed it does the research and roadmap
itself and imports the result, so the command still validates it and does the creating.

Settings (`.factory/config/factory.env`): `MODEL_PLAN`, `MODEL_RESEARCH`, `AGENT_PLAN`, `PLAN_TIMEOUT` (1800 s),
`PLAN_RESEARCH_SEARCHES`, `PLAN_MAX_ISSUES`.
