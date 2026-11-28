import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cliBuildArtifactsComplete, runCliBuildWithTeardownWatchdog } from "./synara-cli-build-watchdog.mjs";

let root;
const put = (path, text, time) => {
  const file = join(root, path);
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, text);
  if (time) utimesSync(file, time, time);
};
const buildCommand = (source) => {
  const script = join(root, "build.mjs");
  writeFileSync(script, source);
  return `${JSON.stringify(process.execPath)} ${JSON.stringify(script)}`;
};

beforeEach(() => { root = mkdtempSync(join(tmpdir(), "synara-cli-watchdog-")); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("cliBuildArtifactsComplete", () => {
  it("requires both fresh server artifacts", () => {
    const since = Date.now() - 1_000;
    put("apps/server/dist/index.mjs", "server");
    expect(cliBuildArtifactsComplete(root, since)).toBe(false);
    put("apps/server/dist/client/index.html", "<html></html>");
    expect(cliBuildArtifactsComplete(root, since)).toBe(true);
    expect(cliBuildArtifactsComplete(root, Date.now() + 1_000)).toBe(false);
  });
});

describe.runIf(process.platform !== "win32")("runCliBuildWithTeardownWatchdog", () => {
  it("stops a hung build after its artifacts settle", async () => {
    const warn = vi.fn();
    const command = buildCommand(`
      import { mkdirSync, writeFileSync } from "node:fs";
      mkdirSync("apps/server/dist/client", { recursive: true });
      writeFileSync("apps/server/dist/index.mjs", "server");
      writeFileSync("apps/server/dist/client/index.html", "<html></html>");
      setInterval(() => {}, 1_000);
    `);
    await expect(runCliBuildWithTeardownWatchdog(
      "sh", "-c", command, root, process.env, root,
      { teardownGraceMs: 50, pollMs: 10, warn },
    )).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledOnce();
  });

  it("rejects a non-zero build even when artifacts exist", async () => {
    const command = buildCommand(`
      import { mkdirSync, writeFileSync } from "node:fs";
      mkdirSync("apps/server/dist/client", { recursive: true });
      writeFileSync("apps/server/dist/index.mjs", "server");
      writeFileSync("apps/server/dist/client/index.html", "<html></html>");
      process.exit(7);
    `);
    await expect(runCliBuildWithTeardownWatchdog(
      "sh", "-c", command, root, process.env, root,
      { teardownGraceMs: 50, pollMs: 10, warn: vi.fn() },
    )).rejects.toThrow(/exit code 7/);
  });
});
