import { test } from "node:test";
import assert from "node:assert/strict";
import { dispatch, findRoute, json, type Route } from "../src/http.ts";
import { ROOT_CONTEXT } from "../src/telemetry.ts";

const routes: Route[] = [
  { method: "GET", pattern: "/orders/:id", handle: (r) => json(200, { id: r.params.id }) },
  { method: "POST", pattern: "/boom", handle: () => { throw new Error("kaput"); } },
];
const req = (method: string, path: string) => ({ method, path, query: new URLSearchParams(), headers: {}, body: undefined, ctx: ROOT_CONTEXT });

test("routes match by method and path, params decoded", async () => {
  const r = await dispatch(routes, req("GET", "/orders/a%20b"));
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { id: "a b" });
  assert.equal(r.route, "/orders/:id");
});

test("unknown path is 404, known path with wrong method is 405, empty param does not match", async () => {
  assert.equal((await dispatch(routes, req("GET", "/nope"))).status, 404);
  assert.equal((await dispatch(routes, req("POST", "/orders/1"))).status, 405);
  assert.deepEqual(findRoute(routes, "GET", "/orders/"), { status: 404 });
});

test("a throwing handler becomes a 500, not a crash", async () => {
  const r = await dispatch(routes, req("POST", "/boom"));
  assert.equal(r.status, 500);
  assert.deepEqual(r.body, { error: "internal", message: "kaput" });
});
