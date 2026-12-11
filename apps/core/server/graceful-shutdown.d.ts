import type { Server } from "node:http";

export function createGracefulShutdown(
  server: Server,
  options: {
    drainMs: number;
    cleanupMs?: number;
    cleanup?: () => void | Promise<void>;
    exit?: (code: number) => void;
    log?: Pick<Console, "log" | "warn" | "error">;
  },
): (reason: string) => Promise<void>;

export function createListenCallback(
  url: string,
  options?: { exit?: (code: number) => void; log?: Pick<Console, "log" | "error"> },
): (err?: Error) => void;
