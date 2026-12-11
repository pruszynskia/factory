// factory service install | uninstall | status: runs `factory.sh tick` every 15 minutes in the background
// (launchd on macOS, a systemd user timer on Linux). With a chat configured, the chat bot runs as a second service.
import { existsSync, rmSync } from "node:fs";
import { homedir, platform } from "node:os";
import { basename, join } from "node:path";
import { gitRoot, sh, write } from "./util.mjs";

const PATH_ENV = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin";

function units(root) {
  const id = basename(root).replace(/[^A-Za-z0-9-]/g, "-").toLowerCase();
  const engine = join(root, ".factory", "engine");
  const list = [{ name: `factory-tick.${id}`, args: [join(engine, "factory.sh"), "tick"], every: 900 }];
  if (existsSync(join(root, ".factory", "config", "factory.env")) && /^FACTORY_CHAT=(slack|telegram)/m.test(sh("cat", [join(root, ".factory", "config", "factory.env")])))
    list.push({ name: `factory-chat.${id}`, args: [join(engine, "factory.sh"), "chat-serve"], keepAlive: true });
  return list;
}

const plist = (root, u) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${u.name}</string>
  <key>ProgramArguments</key><array>${u.args.map((a) => `<string>${a}</string>`).join("")}</array>
  <key>WorkingDirectory</key><string>${root}</string>
  ${u.every ? `<key>StartInterval</key><integer>${String(u.every)}</integer>` : "<key>KeepAlive</key><true/><key>RunAtLoad</key><true/>"}
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>${PATH_ENV}</string></dict>
  <key>StandardOutPath</key><string>${root}/.factory/logs/${u.name}.log</string>
  <key>StandardErrorPath</key><string>${root}/.factory/logs/${u.name}.log</string>
</dict></plist>
`;
const systemd = (root, u) => ({
  service: `[Unit]\nDescription=${u.name}\n\n[Service]\nType=${u.every ? "oneshot" : "simple"}\nWorkingDirectory=${root}\nEnvironment=PATH=${PATH_ENV}\nExecStart=${u.args.join(" ")}\n${u.every ? "" : "Restart=always\nRestartSec=30\n"}${u.every ? "" : "\n[Install]\nWantedBy=default.target\n"}`,
  timer: u.every ? `[Unit]\nDescription=${u.name} timer\n\n[Timer]\nOnBootSec=5min\nOnUnitActiveSec=${String(u.every)}s\n\n[Install]\nWantedBy=timers.target\n` : null,
});

export function service(opts) {
  const root = gitRoot();
  if (!root || !existsSync(join(root, ".factory", "engine"))) throw new Error("Run this in a project where init installed the factory.");
  const action = opts._[1] ?? "status";
  const log = (s) => process.stdout.write(`${s}\n`);
  const mac = platform() === "darwin";
  for (const u of units(root)) {
    if (mac) {
      const p = join(homedir(), "Library", "LaunchAgents", `${u.name}.plist`);
      if (action === "install") { write(p, plist(root, u)); sh("launchctl", ["unload", p]); sh("launchctl", ["load", p]); log(`installed ${p}`); }
      else if (action === "uninstall") { sh("launchctl", ["unload", p]); rmSync(p, { force: true }); log(`removed ${p}`); }
      else log(`${u.name}: ${sh("launchctl", ["list", u.name]) ? "running" : "not installed"}`);
      continue;
    }
    const dir = join(homedir(), ".config", "systemd", "user");
    const unit = u.every ? `${u.name}.timer` : `${u.name}.service`;
    if (action === "install") {
      const s = systemd(root, u);
      write(join(dir, `${u.name}.service`), s.service);
      if (s.timer) write(join(dir, `${u.name}.timer`), s.timer);
      sh("systemctl", ["--user", "daemon-reload"]);
      sh("systemctl", ["--user", "enable", "--now", unit]);
      log(`installed ${unit}`);
    } else if (action === "uninstall") {
      sh("systemctl", ["--user", "disable", "--now", unit]);
      rmSync(join(dir, `${u.name}.service`), { force: true });
      rmSync(join(dir, `${u.name}.timer`), { force: true });
      log(`removed ${unit}`);
    } else log(`${unit}: ${sh("systemctl", ["--user", "is-active", unit]) || "not installed"}`);
  }
}
