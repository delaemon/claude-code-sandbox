/**
 * A minimal JSON-over-HTTP toolkit on node:http.
 *
 * Routes are plain data plus a handler that receives an already-parsed request
 * and returns { status, body }. `dispatch` is socket-free, so unit tests call it
 * directly; `serve` adapts it to node:http with a SERVER span per request.
 */
import http from "node:http";
import { SpanKind, SpanStatusCode, untraced, type Context, type Telemetry } from "./telemetry.ts";

export interface Req {
  method: string;
  path: string;
  query: URLSearchParams;
  headers: Record<string, string>;
  body: unknown;
  params: Record<string, string>;
  ctx: Context;
}

export interface Res {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
}

export interface Route {
  method: "GET" | "POST";
  /** e.g. "/orders/:id/cancel" — also the span's http.route. */
  pattern: string;
  handle: (req: Req) => Promise<Res> | Res;
  /**
   * "always": never traced (health checks). "without-parent": traced only when
   * the caller sent a traceparent (polling endpoints, so idle polls are silent).
   */
  untraced?: "always" | "without-parent";
}

export const json = (status: number, body: unknown, headers?: Record<string, string>): Res => ({ status, body, headers });
export const problem = (status: number, error: string, message?: string, extra?: Record<string, unknown>): Res =>
  json(status, { error, ...(message ? { message } : {}), ...(extra ?? {}) });

function matchPattern(pattern: string, path: string): Record<string, string> | null {
  const p = pattern.split("/");
  const a = path.split("/");
  if (p.length !== a.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < p.length; i++) {
    const seg = p[i] as string;
    const val = a[i] as string;
    if (seg.startsWith(":")) {
      if (val.length === 0) return null;
      params[seg.slice(1)] = decodeURIComponent(val);
    } else if (seg !== val) return null;
  }
  return params;
}

export function findRoute(routes: readonly Route[], method: string, path: string): { route: Route; params: Record<string, string> } | { status: 404 | 405 } {
  let pathMatched = false;
  for (const route of routes) {
    const params = matchPattern(route.pattern, path);
    if (!params) continue;
    pathMatched = true;
    if (route.method === method) return { route, params };
  }
  return { status: pathMatched ? 405 : 404 };
}

/** Socket-free dispatch. Thrown errors become 500s. */
export async function dispatch(routes: readonly Route[], req: Omit<Req, "params">): Promise<Res & { route?: string }> {
  const found = findRoute(routes, req.method, req.path);
  if ("status" in found) return found.status === 404 ? problem(404, "not_found") : problem(405, "method_not_allowed");
  try {
    const res = await found.route.handle({ ...req, params: found.params });
    return { ...res, route: found.route.pattern };
  } catch (err) {
    return { ...problem(500, "internal", err instanceof Error ? err.message : String(err)), route: found.route.pattern };
  }
}

const MAX_BODY = 1_000_000;

function readBody(req: http.IncomingMessage): Promise<string | null> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        resolve(null);
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function flatHeaders(h: http.IncomingHttpHeaders): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(h)) if (v !== undefined) out[k] = Array.isArray(v) ? v.join(", ") : v;
  return out;
}

export function serve(routes: readonly Route[], telemetry: Telemetry): http.Server {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://internal");
    const method = req.method ?? "GET";
    const headers = flatHeaders(req.headers);
    const found = findRoute(routes, method, url.pathname);
    const routeName = "route" in found ? found.route.pattern : undefined;
    const quiet = "route" in found &&
      (found.route.untraced === "always" || (found.route.untraced === "without-parent" && !headers.traceparent));
    const parent = quiet ? untraced() : telemetry.extract(headers);
    const { span, ctx } = telemetry.startSpan(routeName ? `${method} ${routeName}` : method, parent, SpanKind.SERVER, {
      "http.request.method": method,
      "url.path": url.pathname,
      ...(routeName ? { "http.route": routeName } : {}),
    });
    let out: Res;
    try {
      const raw = await readBody(req);
      let body: unknown = undefined;
      if (raw === null) out = problem(413, "body_too_large");
      else {
        let parsed = true;
        if (raw.length > 0) {
          try {
            body = JSON.parse(raw);
          } catch {
            parsed = false;
          }
        }
        out = parsed
          ? await dispatch(routes, { method, path: url.pathname, query: url.searchParams, headers, body, ctx })
          : problem(400, "invalid_json", "request body is not valid JSON");
      }
    } catch (err) {
      out = problem(500, "internal", err instanceof Error ? err.message : String(err));
    }
    span.setAttribute("http.response.status_code", out.status);
    if (out.status >= 500) span.setStatus({ code: SpanStatusCode.ERROR });
    const payload = out.body === undefined ? "" : JSON.stringify(out.body);
    res.writeHead(out.status, { "content-type": "application/json", ...(out.headers ?? {}) });
    res.end(payload);
    span.end();
  });
}

/** Listen and resolve the bound port. Rejects with the listen error (EACCES, EADDRINUSE…). */
export function listen(server: http.Server, port: number, host = "127.0.0.1"): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      const addr = server.address();
      resolve(typeof addr === "object" && addr ? addr.port : port);
    });
  });
}

export function close(server: http.Server): Promise<void> {
  return new Promise((resolve) => {
    server.closeAllConnections?.();
    server.close(() => resolve());
  });
}

export interface JsonResponse {
  status: number;
  body: any;
  headers: Record<string, string>;
}

export class TransportError extends Error {}

/**
 * JSON request with a CLIENT span and the W3C traceparent injected. Network
 * failures reject with TransportError; any HTTP status resolves.
 */
export async function requestJson(
  telemetry: Telemetry,
  ctx: Context,
  url: string,
  init: { method?: string; body?: unknown; headers?: Record<string, string>; spanName?: string } = {},
): Promise<JsonResponse> {
  const method = init.method ?? (init.body === undefined ? "GET" : "POST");
  const { span, ctx: child } = telemetry.startSpan(init.spanName ?? `${method}`, ctx, SpanKind.CLIENT, {
    "http.request.method": method,
    "url.full": url,
  });
  try {
    const res = await fetch(url, {
      method,
      headers: { "content-type": "application/json", ...telemetry.inject(child), ...(init.headers ?? {}) },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
    const text = await res.text();
    span.setAttribute("http.response.status_code", res.status);
    if (res.status >= 500) span.setStatus({ code: SpanStatusCode.ERROR });
    const headers: Record<string, string> = {};
    res.headers.forEach((v, k) => { headers[k] = v; });
    return { status: res.status, body: text ? JSON.parse(text) : undefined, headers };
  } catch (err) {
    span.setStatus({ code: SpanStatusCode.ERROR, message: String(err) });
    throw new TransportError(`${method} ${url}: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    span.end();
  }
}
