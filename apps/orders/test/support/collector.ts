/**
 * A throwaway OTLP/HTTP-JSON receiver for the e2e layer: proves the services
 * really export, and lets the test read the spans back.
 */
import http from "node:http";
import { close, listen } from "../../packages/platform/src/http.ts";

export interface FlatSpan {
  traceId: string;
  spanId: string;
  parentSpanId: string | null;
  name: string;
  service: string;
  attrs: Record<string, unknown>;
}

function hex(id: unknown): string {
  if (typeof id !== "string" || id === "") return "";
  return /^[0-9a-f]+$/.test(id) ? id : Buffer.from(id, "base64").toString("hex");
}

function attrValue(v: Record<string, unknown>): unknown {
  return v.stringValue ?? v.intValue ?? v.doubleValue ?? v.boolValue ?? null;
}

export class Collector {
  readonly spans: FlatSpan[] = [];
  readonly server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      if (req.url === "/v1/traces") {
        try {
          this.#ingest(JSON.parse(raw));
        } catch {
          /* a non-JSON body would be a protobuf exporter; ignored */
        }
      }
      res.writeHead(200, { "content-type": "application/json" }).end("{}");
    });
  });
  url = "";

  async start(): Promise<this> {
    this.url = `http://127.0.0.1:${await listen(this.server, 0)}`;
    return this;
  }

  stop(): Promise<void> {
    return close(this.server);
  }

  #ingest(body: any): void {
    for (const rs of body.resourceSpans ?? []) {
      const service = String(attrValue((rs.resource?.attributes ?? []).find((a: any) => a.key === "service.name")?.value ?? {}));
      for (const ss of rs.scopeSpans ?? []) {
        for (const s of ss.spans ?? []) {
          const attrs: Record<string, unknown> = {};
          for (const a of s.attributes ?? []) attrs[a.key] = attrValue(a.value ?? {});
          this.spans.push({ traceId: hex(s.traceId), spanId: hex(s.spanId), parentSpanId: hex(s.parentSpanId) || null, name: s.name, service, attrs });
        }
      }
    }
  }
}
