# High-risk review checklist

Read by `risk_checklist` in the engine's review module. A section goes into the review prompt of a `risk:high` ticket when the
diff touches one of its `paths:` globs (shell globs, `*` also matches `/`). When no section matches, all four go in.
Each line is a check; a failed check is a blocking item of the kind in brackets.

## Database
paths: supabase/migrations/* supabase/tests/* supabase/functions/* src/lib/supabase/*
- [sec] Every new table has a tenant column, row level security enabled, and policies that go through the caller's tenants; a pgTAP test shows a member of another tenant can neither read nor write it.
- [sec] No policy with the condition `true`, no grant to `anon`, no new function that `anon` can execute without a reason in the brief.
- [sec] Every `security definer` function sets `search_path` and checks the caller's tenant itself: RLS does not protect code that runs as the owner.
- [rule] The migration is new and append-only, and safe on rows that already exist (defaults, backfill before `not null`); nothing is dropped or rewritten unless the brief asks for it.
- [sec] The service-role key and service-role clients stay in server code; nothing a browser can call takes a tenant id on trust.

## Auth and sessions
paths: src/features/auth/* src/middleware.ts *session* *token*
- [sec] Every server action and route resolves the user and tenant from the session, and checks them; an id from the request body or the URL is never enough.
- [sec] Expired, reused, wrong and guessed tokens or codes are refused, attempts are limited, and each of those cases has a test.
- [sec] Tokens and codes do not appear in logs, analytics, error reports or redirect URLs; secrets are compared in constant time.

## Money and webhooks
paths: src/features/billing/* *payment* *webhook* *invoice*
- [rule] Money is integer minor units (cents); tax is added exactly once; no float maths; each rounding step is deliberate and tested.
- [sec] A webhook verifies its signature before it acts on the body, and is idempotent: the same event twice, or two events out of order, leave the same state. A test delivers an event twice.
- [rule] Usage limits are counted in the database, and two requests at the limit cannot both pass (no check-then-write race).
- [rule] A failure halfway through a billing change leaves a state the next run can finish.

## Privacy
paths: src/features/retention/* src/features/account/* src/lib/logger* *analytics* src/app/api/*
- [privacy] Personal data never reaches logs, error reports, analytics, error messages, URLs or kept test artifacts. Follow every new `console.*`, logger call, thrown error and analytics event to what it carries.
- [privacy] Retention and delete remove exactly the rows and files they should, for this tenant only, and what must stay (an audit log) stays.
