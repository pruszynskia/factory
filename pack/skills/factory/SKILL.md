---
name: factory
description: Talk to the issue factory that turns GitHub issues into merged pull requests - status, run, refine, approve or change briefs, answer questions, unstack, digest, file a new ticket. Use when the user asks what the factory is doing, to run it, or to turn an idea into a ticket.
---

# Use the factory

The factory runs on this machine through the `factory` command (`.factory/engine/factory.sh` when it is installed in the
project). Run the command, then answer in plain words from its output.

| The user wants... | Run |
|---|---|
| what the factory is doing | `factory status` |
| the queue | `factory queue` |
| to work the queue, or one issue | `factory run`, `factory run --issue N` |
| briefs for new issues | `factory refine` |
| to approve a brief | `factory approve N` |
| changes to a brief | `echo "what to change" \| factory changes N` |
| to answer the factory's question | `echo "the answer" \| factory answer N` |
| a stuck ticket back in the queue | `echo "what changed" \| factory unstack N` |
| today's summary | `factory digest` |
| to pause, resume or stop | `factory pause`, `factory resume`, `factory stop` |
| which agent runs each role | `factory agents` |
| a health check | `factory doctor` |
| an idea, a feature or a bug broken into issues | the `plan` skill: `factory plan "idea"` |

## A new ticket
To turn an idea into a ticket, write a one-line issue with `gh issue create --title "..." --label needs-triage
--body "..."`. The factory's Refiner turns it into a full brief. Tell the user the issue number.

Never run `factory release` or `factory revert` unless the user asks for exactly that.
