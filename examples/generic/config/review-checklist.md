# High-risk review checklist

A section goes into the review prompt of a `risk:high` ticket when the diff touches one of its `paths:` globs. When no
section matches, all of them go in. Each line is a check; a failed check is a blocking item of the kind in brackets.

## Data
paths: *migration* *schema*
- [rule] The migration is new and append-only, and safe on rows that already exist; nothing is dropped unless the brief asks for it.
- [sec] Every query that reads tenant data is scoped to the caller, and a test proves another tenant cannot read it.

## Auth
paths: *auth* *session* *token*
- [sec] Every handler resolves the user from the session and checks access; an id from the request is never enough.
- [sec] Tokens and codes never appear in logs, analytics, error reports or URLs; secrets are compared in constant time.

## Money and webhooks
paths: *billing* *payment* *webhook* *invoice*
- [rule] Money is integer minor units; no float maths; each rounding step is deliberate and tested.
- [sec] A webhook verifies its signature before acting, and the same event twice leaves the same state (a test proves it).
