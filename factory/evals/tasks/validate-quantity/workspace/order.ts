export interface Line { sku: string; unitCents: number; qty: number }
export interface Order { lines: Line[]; totalCents: number }

export function createOrder(lines: Line[]): Order {
  return { lines, totalCents: lines.reduce((s, l) => s + l.unitCents * l.qty, 0) };
}
