import { spawn } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";

const CLI_BUILD_TEARDOWN_GRACE_MS = 15_000;

export function cliBuildArtifactsComplete(sourceRoot, sinceMs) {
  const distRoot = join(sourceRoot, "apps/server/dist");
  const entry = join(distRoot, "index.mjs");
  const client = join(distRoot, "client/index.html");
  if (!existsSync(entry) || !existsSync(client)) return false;
  return statSync(entry).mtimeMs > sinceMs;
}

export function runCliBuildWithTeardownWatchdog(
  shell,
  flag,
  command,
  cwd,
  env,
  sourceRoot,
  { teardownGraceMs = CLI_BUILD_TEARDOWN_GRACE_MS, pollMs = 500, warn = console.warn } = {},
) {
  return new Promise((resolvePromise, rejectPromise) => {
    const startedAt = Date.now();
    const child = spawn(shell, [flag, command], {
      cwd,
      env,
      stdio: "inherit",
      detached: process.platform !== "win32",
    });
    let artifactsSeenAt = 0;
    const watchdog = setInterval(() => {
      if (artifactsSeenAt === 0) {
        if (cliBuildArtifactsComplete(sourceRoot, startedAt)) artifactsSeenAt = Date.now();
        return;
      }
      if (Date.now() - artifactsSeenAt < teardownGraceMs) return;
      clearInterval(watchdog);
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    }, pollMs);
    child.on("error", (error) => {
      clearInterval(watchdog);
      rejectPromise(error);
    });
    child.on("exit", (code, signal) => {
      clearInterval(watchdog);
      if (code === 0) {
        resolvePromise();
        return;
      }
      if (signal === "SIGKILL" && cliBuildArtifactsComplete(sourceRoot, startedAt)) {
        warn(
          "warning: the Synara CLI build wrote all its artifacts but hung in process teardown " +
            "(a stalled background request); continuing with the fresh output.",
        );
        resolvePromise();
        return;
      }
      rejectPromise(
        new Error(
          `${command} failed in ${cwd} (exit code ${code ?? "null"}${signal ? `, signal ${signal}` : ""}).`,
        ),
      );
    });
  });
}
