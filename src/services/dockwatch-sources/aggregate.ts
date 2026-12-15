// Deterministic indicator aggregation: worst label wins per kind:value, output sorted.

import type { IndicatorInput } from '../../contracts/outbound/dockwatch.js';
import type { Label } from './definition.js';

const RANK: Readonly<Record<Label, number>> = {
  ignore: 0,
  unknown: 0,
  informational: 1,
  suspicious: 2,
  malicious: 3,
};

export interface AggregateRecord {
  readonly kind: string;
  readonly value: string;
  readonly label: Label;
}

/** malicious > suspicious > informational; ignore/unknown rank lowest. Ties return `b`. */
export function worstLabel(a: Label, b: Label): Label {
  return RANK[a] > RANK[b] ? a : b;
}

function compare(a: AggregateRecord, b: AggregateRecord): number {
  if (a.kind !== b.kind) return a.kind < b.kind ? -1 : 1;
  if (a.value !== b.value) return a.value < b.value ? -1 : 1;
  return 0;
}

/** One entry per kind:value, worst label regardless of input order, sorted by kind then value. */
export function aggregate(records: readonly AggregateRecord[]): IndicatorInput[] {
  const byKey = new Map<string, AggregateRecord>();
  for (const record of records) {
    if (RANK[record.label] === 0) continue;
    const key = `${record.kind}\u0000${record.value}`;
    const existing = byKey.get(key);
    byKey.set(
      key,
      existing
        ? { kind: existing.kind, value: existing.value, label: worstLabel(existing.label, record.label) }
        : { kind: record.kind, value: record.value, label: record.label },
    );
  }
  return [...byKey.values()]
    .sort(compare)
    .map(record => ({ kind: record.kind, value: record.value, severity: record.label }));
}
