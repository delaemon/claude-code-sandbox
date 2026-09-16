// The two pieces of node this repository's test run touches, declared rather
// than installed.
//
// There is no `@types/node` here, and there is deliberately no way to add one:
// `.claude/settings.json` allowlists `npm` but not `npm install`, because
// pulling an arbitrary package is exactly the moment a prompt is worth paying
// for. Declaring the two functions actually used keeps `tsc --noEmit` honest
// without a dependency, and keeps the surface small enough to read.
//
// If a real `@types/node` ever arrives, delete this file. Two declarations of
// the same module is the drift this whole branch is about.

declare module "node:fs" {
  export function writeFileSync(path: string, data: string): void;
  export function mkdirSync(path: string, options?: { recursive?: boolean }): void;
}

declare const process: {
  readonly env: Readonly<Record<string, string | undefined>>;
};
