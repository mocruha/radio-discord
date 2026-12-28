import { type ChildProcess, spawn } from "node:child_process";
import type { Readable, Writable } from "node:stream";

export type FfmpegSource = { kind: "pipe" } | { kind: "hls"; url: string };

export interface FfmpegProcess {
  stdin: Writable | null;
  stdout: Readable | null;
  stderr: Readable | null;
  killed: boolean;
  kill(signal?: NodeJS.Signals): boolean;
  once(event: "exit" | "close", listener: (code: number | null) => void): unknown;
  once(event: "error", listener: (err: Error) => void): unknown;
}

export type SpawnFfmpegFn = (
  command: string,
  args: readonly string[],
  options: { stdio: ["pipe" | "ignore", "pipe", "pipe"] },
) => FfmpegProcess;

export function buildFfmpegArgs(source: FfmpegSource): string[] {
  const inputArgs =
    source.kind === "pipe"
      ? ["-protocol_whitelist", "pipe", "-i", "pipe:0"]
      : ["-protocol_whitelist", "http,https,tcp,tls,crypto,hls", "-i", source.url];

  return [
    "-hide_banner",
    "-loglevel",
    "error",
    ...inputArgs,
    "-vn",
    "-c:a",
    "libopus",
    "-b:a",
    "128k",
    "-ar",
    "48000",
    "-ac",
    "2",
    "-f",
    "ogg",
    "pipe:1",
  ];
}

const defaultSpawn: SpawnFfmpegFn = (command, args, options) =>
  spawn(command, args, options) as ChildProcess;

export function spawnFfmpeg(
  source: FfmpegSource,
  spawnFn: SpawnFfmpegFn = defaultSpawn,
): FfmpegProcess {
  const args = buildFfmpegArgs(source);
  const stdinMode = source.kind === "pipe" ? "pipe" : "ignore";
  return spawnFn("ffmpeg", args, { stdio: [stdinMode, "pipe", "pipe"] });
}

const terminated = new WeakSet<FfmpegProcess>();

export function killFfmpeg(proc: FfmpegProcess | null | undefined): void {
  if (!proc || terminated.has(proc)) return;
  terminated.add(proc);

  try {
    if (proc.stdin && !proc.stdin.destroyed) {
      proc.stdin.end();
      proc.stdin.destroy();
    }
  } catch {
    // ignore pipe teardown errors
  }

  let forceTimer: NodeJS.Timeout | undefined;
  const clearForceTimer = () => {
    if (forceTimer) {
      clearTimeout(forceTimer);
      forceTimer = undefined;
    }
  };

  if (!proc.killed) {
    try {
      proc.kill("SIGTERM");
    } catch {
      return;
    }
    forceTimer = setTimeout(() => {
      try {
        proc.kill("SIGKILL");
      } catch {
        // already exited
      }
    }, 2_000);
    forceTimer.unref?.();
    proc.once("exit", clearForceTimer);
    proc.once("close", clearForceTimer);
  }
}
