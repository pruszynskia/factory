---
name: plan
description: Turn an idea (a new app, a feature or a bug fix) into a roadmap and GitHub issues, with competitor research and a GitHub Project for a new app. Use when the user describes something they want to build or fix and wants it planned, broken into issues, or a new app started.
---

# Plan an idea into GitHub issues

The `factory plan` command does the bookkeeping: it keeps the plan's state, validates what is written, asks the
owner the questions and creates the repo, Project and issues. Run it with `npx @pruszynskia/factory plan` when
`factory` is not installed. Creating anything on GitHub is outward: **never create without the owner's yes**, and
never answer a question for them.

## Flow

1. Start: `factory plan "<the idea in the owner's words>" --kind app|feature|bug --json`
   (leave out `--kind` when it is unclear; the first question asks it). It prints a plan id and the next question
   as JSON: `{"id": "...", "gate": {"id", "question", "note", "options": [[value, label]], "recommended"}}`.
2. Ask the owner that question (a multiple-choice question tool if you have one, with the `note` as context and the
   `recommended` option first). Then send the answer: `factory plan answer <id> <gate> <value> --json`. Repeat
   until no question is left. For "Needs changes" add `--text "what to change"`.
3. The questions, in order, for a new app: where it lives (new private or public repo, or this one), the boilerplate,
   whether to run deep competitor research, the business model, the pricing. Features and bugs only get the final
   approval. The last question shows the whole plan: show it to the owner in full.
4. Only `factory plan answer <id> approve create` (or `createproject`) creates things.

## Research and the roadmap

If an agent is set up in the project (`.factory/engine`), `factory plan` runs the research and the roadmap itself.
Otherwise you are the agent, and the owner's session pays for it, so keep it lean:

- Research is the expensive step. Offer it as a choice; reuse `.factory/plan-cache` results (the command does).
- Print the instructions with `factory plan prompt <id> research` and `factory plan prompt <id> roadmap`, do the work
  with your own tools (web search for research, the repo and `gh issue list` for the roadmap), write the JSON in the
  shape `factory plan schema research|plan` prints, and hand it in with `factory plan import <id> research|plan FILE`.
  The command rejects a file that is not valid and says why: fix it and import again.

## Rules

- Facts in the research come from pages you read; write "unknown" for a price you could not verify.
- Each issue is one pull request, at most 8 acceptance criteria, each testable ("Given ... when ... then ...").
- The created issues start as `needs-triage`: the factory's Refiner writes the full briefs, the owner approves them.
- Tell the owner the issue count and the links the command prints when it is done.
