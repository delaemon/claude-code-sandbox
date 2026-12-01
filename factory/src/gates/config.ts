// Finding the repository and reading the one file that knows what it is
// pointed at. Nothing else in this directory knows a directory name.
import fs from "node:fs";
import path from "node:path";
import type { FactoryConfig } from "./types.ts";

export const CONFIG_FILE = "factory.config.json";

/** Walk up from `start` to the first directory holding factory.config.json. */
export function findRoot(start: string): string | null {
  let dir = path.resolve(start);
  for (;;) {
    if (fs.existsSync(path.join(dir, CONFIG_FILE))) return dir;
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

export function loadConfig(root: string): FactoryConfig {
  return JSON.parse(fs.readFileSync(path.join(root, CONFIG_FILE), "utf8")) as FactoryConfig;
}
