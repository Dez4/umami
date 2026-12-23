import { expect, test } from 'vitest';
import { fiscalMonth, fiscalPeriod, monthSchema, periodLabel, shiftMonth } from './fiscal-month';

test.each(['1999-12', '2100-01', '2026-00', '2026-13', '2026-1', '2026-11-01', ' 2026-11'])(
  'rejects invalid fiscal month %s',
  month => expect(monthSchema.safeParse(month).success).toBe(false),
);

test('accepts both endpoints of the supported range', () => {
  expect(monthSchema.parse('2000-01')).toBe('2000-01');
  expect(monthSchema.parse('2099-12')).toBe('2099-12');
  expect(periodLabel('2099-12')).toBe('2099.12.11 – 2100.01.10');
});

test('starts a new fiscal month at Shanghai midnight on the 11th', () => {
  expect(fiscalMonth(new Date('2027-01-10T15:59:59.999Z'))).toBe('2026-12');
  expect(fiscalMonth(new Date('2027-01-10T16:00:00Z'))).toBe('2027-01');
  expect(fiscalMonth(new Date('2027-01-01T00:00:00+08:00'))).toBe('2026-12');
});

test('joins consecutive months without a gap across the year boundary', () => {
  const { start, end } = fiscalPeriod('2026-12');
  expect(start.toISOString()).toBe('2026-12-10T16:00:00.000Z');
  expect(end).toEqual(fiscalPeriod('2027-01').start);
  expect(periodLabel('2026-12')).toBe('2026.12.11 – 2027.01.10');
  expect(shiftMonth('2027-01', -1)).toBe('2026-12');
  expect(shiftMonth('2026-12', 13)).toBe('2028-01');
});

test('includes leap day and keeps the March cutoff fixed', () => {
  const { start, end } = fiscalPeriod('2028-02');
  expect(fiscalMonth(new Date('2028-02-29T12:00:00Z'))).toBe('2028-02');
  expect(end.getTime() - start.getTime()).toBe(29 * 86400000);
  expect(end.toISOString()).toBe('2028-03-10T16:00:00.000Z');
});
