import { expect, test } from 'vitest';
import {
  occursOn,
  type Plan,
  planSchema,
  plansSchema,
  schedule,
  shanghaiDay,
  shiftDay,
  toggleTask,
} from './operations';

const plan = planSchema.parse({
  domain: ' Example.COM ',
  phase: '观察中',
  goal: '增加自然流量',
  cadence: '每周复盘',
  updated: '2026-12-31',
  tasks: [{ title: '核对收录', kind: '计划' }],
});
const [task] = plan.tasks;

test('normalizes domains before checking for duplicates', () => {
  expect(plan.domain).toBe('example.com');
  expect(plansSchema.safeParse([plan, { ...plan, domain: ' EXAMPLE.com ' }]).success).toBe(false);
});

test.each([
  { title: ' ' },
  { date: '2026-02-29' },
  { time: '10:00' },
  { repeat: '每天' },
  { date: '2026-12-31', until: '2027-01-01' },
  { date: '2026-12-31', repeat: '每周', until: '2026-12-30' },
])('rejects invalid task fields %o', fields => {
  expect(planSchema.safeParse({ ...plan, tasks: [{ ...task, ...fields }] }).success).toBe(false);
});

test('rolls over at Shanghai midnight and shifts calendar days across years', () => {
  expect(shanghaiDay(new Date('2026-12-31T15:59:59Z'))).toBe('2026-12-31');
  expect(shanghaiDay(new Date('2026-12-31T16:00:00Z'))).toBe('2027-01-01');
  expect(shiftDay('2027-01-01', -1)).toBe('2026-12-31');
});

test('uses the last day of short months without changing the original monthly date', () => {
  const monthly = { ...task, date: '2027-01-31', repeat: '每月' as const };
  const dates = ['2027-02-28', '2027-03-28', '2027-03-31', '2028-02-28', '2028-02-29'];
  expect(dates.filter(day => occursOn(monthly, day))).toEqual([
    '2027-02-28',
    '2027-03-31',
    '2028-02-29',
  ]);
});

test('includes both endpoints and orders daily and weekly checks by day and time', () => {
  const tasks = [
    { ...task, date: '2026-12-31', repeat: '每天', until: '2027-01-01', time: '19:00' },
    { ...task, date: '2026-12-24', repeat: '每周', until: '2027-01-07', time: '09:00' },
  ];
  const actions = schedule([planSchema.parse({ ...plan, tasks })], '2026-12-30');
  expect(actions.map(a => [a.day, a.task.time])).toEqual([
    ['2026-12-31', '09:00'],
    ['2026-12-31', '19:00'],
    ['2027-01-01', '19:00'],
    ['2027-01-07', '09:00'],
  ]);
});

test('keeps overdue and undated one-offs but drops expired recurring checks', () => {
  const past = { ...task, date: '2026-12-01' };
  const expired = { ...past, repeat: '每天' as const, until: past.date };
  const actions = schedule([{ ...plan, tasks: [task, expired, past] }], '2026-12-31');
  expect(actions.map(a => a.day)).toEqual(['2026-12-01', '']);
});

test('checking two occurrences and undoing the first leaves only the second checked', () => {
  const today = '2026-12-31';
  const daily = { ...task, date: today, repeat: '每天' as const, until: '2027-01-01' };
  let plans: Plan[] = [{ ...plan, tasks: [daily] }];
  for (const index of [0, 1, 0]) {
    plans = toggleTask(plans, schedule(plans, today)[index]);
  }
  expect(schedule(plans, today).map(a => a.checked)).toEqual([false, true]);
  expect(daily.done).toEqual([]);
});
