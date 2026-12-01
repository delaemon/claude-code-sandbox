import { test } from "node:test";
import assert from "node:assert/strict";
import { secrets, isEnvFile, findKeys } from "../../src/gates/checks/secrets.ts";
import { ctx, git, gitInit, tmpdir, write } from "./helpers.ts";

// Built at runtime so this file never holds a key-shaped literal itself.
const FAKE_KEY = ["sk", "ant", "api03", "A".repeat(40)].join("-");

test("a staged .env fails; .env.example does not", async () => {
  const root = tmpdir("secrets-");
  gitInit(root);
  write(root, ".env.example", "KEY=\n");
  git(root, "add", ".env.example");
  assert.equal((await secrets.run(ctx(root, {}))).exit, 0);
  write(root, ".env", "KEY=x\n");
  git(root, "add", "-f", ".env");
  const r = await secrets.run(ctx(root, {}));
  assert.equal(r.exit, 1);
  assert.match(r.evidence.join("\n"), /\.env: an env file is staged/);
});

test("a staged key-looking string fails, with file:line", async () => {
  const root = tmpdir("secrets-");
  gitInit(root);
  write(root, "src/a.ts", `const ok = 1;\nconst k = "${FAKE_KEY}";\n`);
  git(root, "add", "src/a.ts");
  const r = await secrets.run(ctx(root, {}));
  assert.equal(r.exit, 1);
  assert.match(r.evidence.join("\n"), /src\/a\.ts:2: Anthropic API key \(staged\)/);
});

test("not a git repo: did not run (3)", async () => {
  assert.equal((await secrets.run(ctx(tmpdir(), {}))).exit, 3);
});

test("helpers", () => {
  assert.ok(isEnvFile(".env") && isEnvFile("x/.env.production") && !isEnvFile(".env.example") && !isEnvFile("env.ts"));
  assert.equal(findKeys("nothing here").length, 0);
  assert.equal(findKeys(`-----BEGIN ${"RSA "}PRIVATE KEY-----`).length, 1);
});
