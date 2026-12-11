import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sh, type Ctx } from "./harness";

// Fake docker, supabase, open and lsof. State lives in files in c.dir: docker-down / stack-down make `docker info` / `supabase status` fail;
// `open -a Docker` removes docker-down (Docker "starts"), `supabase start` removes stack-down. Nothing else is touched. Calls go to $D/calls.
const FAKES: Record<string, string> = {
  docker: `[ "$1" = info ] && [ -f "$D/docker-down" ] && exit 1\\necho "docker $*" >>"$D/calls"; exit 0`,
  supabase: `echo "supabase $*" >>"$D/calls"\\n[ "$1" = status ] && [ -f "$D/stack-down" ] && exit 1\\n[ "$1" = start ] && [ -f "$D/stack-fixed-by-start" ] && rm -f "$D/stack-down"\\nexit 0`,
  open: `echo "open $*" >>"$D/calls"; [ -f "$D/open-fixes-docker" ] && rm -f "$D/docker-down"; exit 0`,
  lsof: `echo "lsof $*" >>"$D/calls"; exit 0`,
};

export function fakeEnv(
  c: Ctx,
  down: {
    docker?: boolean;
    stack?: boolean;
    startFixesStack?: boolean;
    openFixesDocker?: boolean;
  } = {},
) {
  for (const [name, body] of Object.entries(FAKES))
    writeFileSync(
      join(c.dir, "bin", name),
      `#!/usr/bin/env bash\nD="${c.dir}"\n${body.replaceAll("\\n", "\n")}\n`,
      { mode: 0o755 },
    );
  const flag = (f: string, on?: boolean) => {
    if (on) writeFileSync(join(c.dir, f), "");
  };
  flag("docker-down", down.docker);
  flag("stack-down", down.stack);
  flag("stack-fixed-by-start", down.startFixesStack);
  flag("open-fixes-docker", down.openFixesDocker);
}
export const envCalls = (c: Ctx) =>
  existsSync(join(c.dir, "calls")) ? readFileSync(join(c.dir, "calls"), "utf8") : "";

/** The root gets a supabase/ folder (heal only touches the stack when there is one). */
export const run = (c: Ctx, body: string, env: Record<string, string> = {}) =>
  sh(c, `mkdir -p "$ROOT/supabase" "$STATE"\n${body}`, {
    HEAL_DOCKER_TRIES: "2",
    HEAL_POLL: "0",
    ...env,
  });

export const stateFile = (c: Ctx, name: string) => join(c.root, ".factory", name);
export const readState = (c: Ctx, name: string) =>
  existsSync(stateFile(c, name)) ? readFileSync(stateFile(c, name), "utf8") : "";
