# Architecture

<!-- Fill in this project's map. Keep it one screen long: it is read before every change. -->

## Folder map
```
{{FOLDER_MAP}}
```

## Folder rule
- A layer folder holds at most **15 files** directly. At about 12, group by sub-domain.
- Sub-folders are named after domain words (`billing/invoices/`), never by technical kind (`utils/`, `helpers/`, `jobs/`).
- One level of sub-folders only. The feature's public entry stays the only way in.

## Import rules
1. Imports go one way: entry points → features → shared libraries. Shared code never imports a feature.
2. A feature is imported only through its public entry. A feature that needs another records why in an ADR.
3. Third-party SDKs for data, AI or payments are wrapped in one place each, so they can be swapped and faked in tests.

## Where does X go?
| I am adding... | Put it in |
|---|---|
| a page, route or command | the thin entry layer, composing features |
| a domain rule | the feature's internals, behind its public entry |
| a database query | the feature's data layer |
| a schema change | a new migration, plus a test |
| a reusable UI piece | the shared component library |
| a cross-cutting tool (logger, env) | the shared library |

## Decisions
Structural decisions live in `docs/adr/NNNN-title.md`. Do not re-litigate an accepted ADR in a feature change.
