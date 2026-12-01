/** HTTP client for the queue, shared by the api (producer) and the worker (consumer). */
import { requestJson } from "../../../packages/platform/src/http.ts";
import type { Context, Telemetry } from "../../../packages/platform/src/telemetry.ts";
import type { AckResult, Delivery, NackResult, TopicStats } from "./broker.ts";

export class QueueError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export class QueueClient {
  readonly #base: string;
  readonly #telemetry: Telemetry;

  constructor(baseUrl: string, telemetry: Telemetry) {
    this.#base = baseUrl.replace(/\/+$/, "");
    this.#telemetry = telemetry;
  }

  async publish(ctx: Context, topic: string, payload: unknown): Promise<{ id: string }> {
    const r = await requestJson(this.#telemetry, ctx, `${this.#base}/topics/${encodeURIComponent(topic)}/messages`, {
      body: { payload }, spanName: `publish ${topic}`,
    });
    if (r.status !== 201) throw new QueueError(`publish ${topic}: HTTP ${r.status}`, r.status);
    return r.body;
  }

  async lease(ctx: Context, topic: string, opts: { max?: number; visibilityMs?: number } = {}): Promise<Delivery[]> {
    const r = await requestJson(this.#telemetry, ctx, `${this.#base}/topics/${encodeURIComponent(topic)}/leases`, {
      body: opts, spanName: `lease ${topic}`,
    });
    if (r.status !== 200) throw new QueueError(`lease ${topic}: HTTP ${r.status}`, r.status);
    return r.body.messages;
  }

  async ack(ctx: Context, leaseId: string): Promise<AckResult> {
    const r = await requestJson(this.#telemetry, ctx, `${this.#base}/leases/${encodeURIComponent(leaseId)}/ack`, { method: "POST", spanName: "ack" });
    if (r.status === 404) return "unknown_lease";
    if (r.status !== 200) throw new QueueError(`ack: HTTP ${r.status}`, r.status);
    return r.body.status;
  }

  async nack(ctx: Context, leaseId: string, opts: { delayMs?: number; reject?: boolean } = {}): Promise<NackResult> {
    const r = await requestJson(this.#telemetry, ctx, `${this.#base}/leases/${encodeURIComponent(leaseId)}/nack`, { body: opts, spanName: "nack" });
    if (r.status === 404) return "unknown_lease";
    if (r.status !== 200) throw new QueueError(`nack: HTTP ${r.status}`, r.status);
    return r.body.status;
  }

  async stats(ctx: Context, topic: string): Promise<TopicStats> {
    const r = await requestJson(this.#telemetry, ctx, `${this.#base}/topics/${encodeURIComponent(topic)}/stats`, { spanName: "stats" });
    if (r.status !== 200) throw new QueueError(`stats: HTTP ${r.status}`, r.status);
    return r.body;
  }
}
