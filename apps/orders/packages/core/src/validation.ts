/** Validation of an incoming order request. Returns every problem, not the first. */

export interface OrderLineRequest {
  sku: string;
  quantity: number;
}

export interface OrderRequest {
  customerId: string;
  currency: "USD";
  lines: OrderLineRequest[];
}

export interface FieldError {
  path: string;
  message: string;
}

export type Validated<T> = { ok: true; value: T } | { ok: false; errors: FieldError[] };

export const LIMITS = { maxLines: 20, maxQuantity: 999, maxCustomerIdLength: 64 } as const;

const ID_RE = /^[A-Za-z0-9_-]+$/;

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function unexpectedKeys(obj: Record<string, unknown>, allowed: readonly string[], path: string, errors: FieldError[]): void {
  for (const k of Object.keys(obj)) {
    if (!allowed.includes(k)) errors.push({ path: `${path}${k}`, message: "unexpected field" });
  }
}

/**
 * @param catalog sku -> unit price in cents. A sku not in it is rejected here,
 * so pricing never sees one.
 */
export function validateOrderRequest(input: unknown, catalog: ReadonlyMap<string, number>): Validated<OrderRequest> {
  const errors: FieldError[] = [];
  if (!isObject(input)) return { ok: false, errors: [{ path: "", message: "body must be an object" }] };
  unexpectedKeys(input, ["customerId", "currency", "lines"], "", errors);

  const { customerId, currency, lines } = input;
  if (typeof customerId !== "string" || customerId.length === 0) {
    errors.push({ path: "customerId", message: "required non-empty string" });
  } else if (customerId.length > LIMITS.maxCustomerIdLength || !ID_RE.test(customerId)) {
    errors.push({ path: "customerId", message: "must be 1-64 characters of A-Z a-z 0-9 _ -" });
  }
  if (currency !== "USD") errors.push({ path: "currency", message: "must be \"USD\"" });

  if (!Array.isArray(lines) || lines.length === 0) {
    errors.push({ path: "lines", message: "required non-empty array" });
  } else {
    if (lines.length > LIMITS.maxLines) errors.push({ path: "lines", message: `at most ${LIMITS.maxLines} lines` });
    const seen = new Set<string>();
    lines.forEach((line, i) => {
      const p = `lines[${i}]`;
      if (!isObject(line)) {
        errors.push({ path: p, message: "must be an object" });
        return;
      }
      unexpectedKeys(line, ["sku", "quantity"], `${p}.`, errors);
      if (typeof line.sku !== "string" || line.sku.length === 0) {
        errors.push({ path: `${p}.sku`, message: "required non-empty string" });
      } else if (!catalog.has(line.sku)) {
        errors.push({ path: `${p}.sku`, message: `unknown sku ${JSON.stringify(line.sku)}` });
      } else if (seen.has(line.sku)) {
        errors.push({ path: `${p}.sku`, message: "duplicate sku; combine the lines" });
      } else {
        seen.add(line.sku);
      }
      const q = line.quantity;
      if (typeof q !== "number" || !Number.isInteger(q) || q < 1 || q > LIMITS.maxQuantity) {
        errors.push({ path: `${p}.quantity`, message: `integer 1-${LIMITS.maxQuantity}` });
      }
    });
  }

  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      customerId: customerId as string,
      currency: "USD",
      lines: (lines as Array<Record<string, unknown>>).map((l) => ({ sku: l.sku as string, quantity: l.quantity as number })),
    },
  };
}
