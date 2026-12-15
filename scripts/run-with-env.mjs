import { spawnSync } from "node:child_process";

const separator = process.argv.indexOf("--", 2);
if (separator < 0) {
  throw new Error("usage: run-with-env.mjs KEY=value [KEY=value ...] -- command [args...]");
}

const env = { ...process.env };
for (const assignment of process.argv.slice(2, separator)) {
  const equals = assignment.indexOf("=");
  if (equals < 1) throw new Error(`invalid environment assignment: ${assignment}`);
  env[assignment.slice(0, equals)] = assignment.slice(equals + 1);
}

const [command, ...args] = process.argv.slice(separator + 1);
if (!command) throw new Error("missing command");

const result = spawnSync(command, args, {
  cwd: process.cwd(),
  env,
  stdio: "inherit",
  shell: process.platform === "win32",
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
