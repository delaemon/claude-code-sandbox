// No clock or randomness in pure code.
//
// Pure directories (boundary.pureGlobs) must not mention any forbidden call
// (boundary.forbidden) outside files ending in an allowed suffix
// (boundary.allowedFileSuffixes). Comments are stripped first so prose about
// Date.now does not trip the gate; strings are kept, because `globalThis["Date"]`
// tricks are rarer than a forbidden call hidden in a template literal.
import fs from "node:fs";
import path from "node:path";
import type { Gate } from "../types.ts";

const SOURCE = /\.(ts|mts|cts|js|mjs|cjs|tsx|jsx)$/;

/** Replace comments with spaces (keeping newlines) so line numbers survive. */
export function stripComments(src: string): string {
  let out = "";
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (c === "/" && d === "/") {
      while (i < n && src[i] !== "\n") { out += " "; i++; }
    } else if (c === "/" && d === "*") {
      out += "  "; i += 2;
      while (i < n && !(src[i] === "*" && src[i + 1] === "/")) { out += src[i] === "\n" ? "\n" : " "; i++; }
      if (i < n) { out += "  "; i += 2; }
    } else if (c === '"' || c === "'" || c === "`") {
      const q = c;
      out += c; i++;
      while (i < n && src[i] !== q) {
        if (src[i] === "\\" && i + 1 < n) { out += src[i] + src[i + 1]; i += 2; continue; }
        if (q !== "`" && src[i] === "\n") break; // unterminated: give up on this string
        out += src[i]; i++;
      }
      if (i < n) { out += src[i]; i++; }
    } else {
      out += c; i++;
    }
  }
  return out;
}

function walk(dir: string, acc: string[]): void {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name.startsWith(".")) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, acc);
    else if (e.isFile() && SOURCE.test(e.name) && !e.name.endsWith(".d.ts")) acc.push(p);
  }
}

export interface Violation { file: string; line: number; token: string; text: string }

export function scan(root: string, dirs: string[], forbidden: string[], allowed: string[]): { violations: Violation[]; scanned: number; missing: string[] } {
  const violations: Violation[] = [];
  const missing: string[] = [];
  let scanned = 0;
  for (const rel of dirs) {
    const abs = path.join(root, rel);
    if (!fs.existsSync(abs)) { missing.push(rel); continue; }
    const files: string[] = [];
    if (fs.statSync(abs).isFile()) files.push(abs); else walk(abs, files);
    for (const f of files) {
      if (allowed.some((s) => f.endsWith(s))) continue;
      scanned++;
      const lines = stripComments(fs.readFileSync(f, "utf8")).split("\n");
      lines.forEach((text, idx) => {
        for (const token of forbidden) {
          if (text.includes(token)) {
            violations.push({ file: path.relative(root, f), line: idx + 1, token, text: text.trim() });
          }
        }
      });
    }
  }
  return { violations, scanned, missing };
}

export const boundary: Gate = {
  name: "boundary",
  tier: "fast",
  description: "pure directories hold no clock or random source",
  async run(ctx) {
    const b = ctx.config.boundary;
    const dirs = b?.pureGlobs ?? [];
    const forbidden = b?.forbidden ?? [];
    if (!b || dirs.length === 0 || forbidden.length === 0) {
      return { exit: 3, summary: "boundary.pureGlobs / boundary.forbidden not configured", evidence: [] };
    }
    const { violations, scanned, missing } = scan(ctx.root, dirs, forbidden, b.allowedFileSuffixes ?? []);
    const notes = missing.map((m) => `(pure dir ${m} does not exist yet)`);
    if (missing.length === dirs.length) {
      return { exit: 3, summary: "none of the configured pure directories exist", evidence: notes };
    }
    if (violations.length) {
      return {
        exit: 1,
        summary: `${violations.length} forbidden call(s) in pure code`,
        evidence: [...violations.map((v) => `${v.file}:${v.line}: ${v.token} — ${v.text}`), ...notes],
      };
    }
    if (scanned === 0) {
      // Zero files scanned is not zero violations.
      return { exit: 3, summary: "the configured pure directories hold no source files yet", evidence: notes };
    }
    return { exit: 0, summary: `${scanned} pure file(s) clean`, evidence: notes };
  },
};
