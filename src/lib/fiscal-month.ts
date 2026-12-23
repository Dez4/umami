import { z } from 'zod';

export const monthSchema = z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])$/);

export function fiscalMonth(now = new Date()): string {
  // Shanghai is UTC+8 across the supported range. Move the 11th to the 1st.
  const local = new Date(now.getTime() + 8 * 60 * 60 * 1000);
  local.setUTCDate(local.getUTCDate() - 10);
  return local.toISOString().slice(0, 7);
}

export function shiftMonth(month: string, delta: number): string {
  const [year, monthNumber] = monthSchema.parse(month).split('-').map(Number);
  return new Date(Date.UTC(year, monthNumber - 1 + delta, 1)).toISOString().slice(0, 7);
}

// Use [start, end) to preserve sub-millisecond timestamps on the 10th.
export function fiscalPeriod(month: string): { start: Date; end: Date } {
  const next = shiftMonth(month, 1);
  return {
    start: new Date(`${month}-11T00:00:00+08:00`),
    end: new Date(`${next}-11T00:00:00+08:00`),
  };
}

export function periodLabel(month: string): string {
  const next = shiftMonth(month, 1);
  return `${month.replace('-', '.')}.11 – ${next.replace('-', '.')}.10`;
}
