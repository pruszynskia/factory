# factory module: tool permissions per role. Sourced by factory.sh, never run on its own.
# ---- tool permissions per role (headless runs use dontAsk: anything not listed is denied)
# Path-scoped writes must be Edit(path): Edit rules cover the Write tool, Write(path) never matches and silently denies.
ALLOW_IMPL="Read,Edit,Write,Glob,Grep,Skill,Agent,Task,TodoWrite,$PROJECT_ALLOW_BASH,Bash(git add *),Bash(git commit *),Bash(git status*),Bash(git diff*),Bash(git log*),Bash(git show*),Bash(git rm *),Bash(git mv *),Bash(git branch*),Bash(gh issue view *),Bash(ls *),Bash(mkdir *),Bash(mv *),Bash(cp *),Bash(rm *)"   # recursive/forced rm stays blocked by the hook
ALLOW_RESCUE="$ALLOW_IMPL,Bash(gh pr view *),Bash(gh pr checks *),Edit(.rescue.json)"
# chat: the implementer's tools plus read-only GitHub and git look-ups, so it can answer "which tickets are open?"
ALLOW_CHAT="$ALLOW_IMPL,Bash(gh issue list*),Bash(gh issue view*),Bash(gh issue status*),Bash(gh pr list*),Bash(gh pr view*),Bash(gh pr checks*),Bash(gh pr diff*),Bash(gh pr status*),Bash(gh run list*),Bash(gh run view*),Bash(gh label list*),Bash(gh repo view*),Bash(git fetch*),Bash(git rev-parse*),Bash(git merge-base*),Bash(git worktree list*)"
# plan: read the project and the open issues, write only its own plan files (research also gets the web, see cmd-plan.sh)
ALLOW_PLAN="Read,Glob,Grep,Bash(gh issue list*),Bash(gh issue view*),Bash(gh repo view*),Bash(git log*),Edit(.factory/plans/*)"
ALLOW_REVIEW="Read,Glob,Grep,Bash(git diff*),Bash(git log*),Bash(git show*),Bash(git merge-base*),Bash(git rev-parse*),Bash(gh issue view *),Edit(.review.json)"
ALLOW_AUDIT="Read,Glob,Grep,Bash(gh issue view *),Edit(.factory/audit.json)"
ALLOW_PR="Read,Glob,Grep,Skill,Bash(git diff*),Bash(git log*),Bash(git show*),Edit(.pr-body.md)"
ALLOW_REFINE="Read,Glob,Grep,Bash(gh issue view *),Bash(gh issue list *),Bash(git log*),Edit(.factory/briefs/*)"
DENY="Bash(curl *),Bash(wget *),Bash(git push *),Bash(git reset --hard*),Bash(git clean *),$PROJECT_DENY_BASH,Bash(gh pr merge *),Bash(gh pr create *),Bash(gh issue close *),Bash(gh auth *),Bash(sudo *),Bash(npx *),WebFetch,WebSearch"

# UI tickets only: Playwright MCP (localhost browser), for implement, fix and review. Hooks do not see MCP calls, so these lists are the only gate.
PW="mcp__playwright__browser_"
PW_TOOLS="${PW}navigate,${PW}navigate_back,${PW}snapshot,${PW}click,${PW}type,${PW}fill_form,${PW}select_option,${PW}press_key,${PW}hover,${PW}wait_for,${PW}resize,${PW}take_screenshot,${PW}console_messages,${PW}network_requests,${PW}handle_dialog,${PW}tabs,${PW}close"
DENY_UI="$DENY,${PW}evaluate,${PW}run_code_unsafe,${PW}file_upload,${PW}network_request"
MCP_PW="$CONF/playwright-mcp.json"

