export interface Line { sku: string; unitCents: number; qty: number }

export function lineTotal(l: Line): number {
  return l.unitCents * l.qty;
}

export function orderTotal(lines: Line[]): number {
  return lines.reduce((sum, l) => sum + lineTotal(l), 0);
}
