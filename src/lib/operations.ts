import { z } from 'zod';

export const phases = ['推进中', '验证中', '观察中', '维护中'] as const;
export const kinds = ['计划', '自动', '建议'] as const;
export const repeats = ['单次', '每天', '每周', '每月'] as const;

const optionalDate = z.union([z.iso.date(), z.literal('')]);

const taskSchema = z
  .object({
    title: z.string().trim().min(1).max(120),
    date: optionalDate.default(''),
    time: z.union([z.iso.time({ precision: -1 }), z.literal('')]).default(''),
    kind: z.enum(kinds),
    repeat: z.enum(repeats).default('单次'),
    until: optionalDate.default(''),
    done: z.array(optionalDate).max(4000).default([]),
  })
  .refine(t => t.date || (t.repeat === '单次' && !t.time && !t.until), '请先设置开始日期')
  .refine(t => !t.until || (t.repeat !== '单次' && t.until >= t.date), '请检查重复任务的结束日期');

export const planSchema = z.object({
  domain: z
    .string()
    .trim()
    .toLowerCase()
    .max(253)
    .regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/, '请填写完整域名'),
  phase: z.enum(phases),
  goal: z.string().trim().min(1).max(100),
  cadence: z.string().trim().min(1).max(180),
  progress: z.string().trim().max(240).default(''),
  metrics: z.string().trim().max(240).default(''),
  guardrail: z.string().trim().max(240).default(''),
  updated: z.iso.date(),
  tasks: z.array(taskSchema).max(40),
});

export const plansSchema = z
  .array(planSchema)
  .max(100)
  .refine(plans => new Set(plans.map(p => p.domain)).size === plans.length, '存在重复域名');

export type Plan = z.infer<typeof planSchema>;
export type Task = Plan['tasks'][number];
export type Portfolio = { goal: string; plans: Plan[]; revision: number };

const dayFormat = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' });
export function shanghaiDay(now = new Date()) {
  return dayFormat.format(now);
}

export function shiftDay(day: string, offset: number) {
  const date = new Date(day);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

// Calendar days, independent of browser timezone and daylight-saving changes.
// Monthly recurrences use the last day of short months without drifting in later months.
export function occursOn(task: Task, day: string) {
  if (!task.date || task.date > day || (task.until && task.until < day)) return false;
  switch (task.repeat) {
    case '单次':
      return task.date === day;
    case '每天':
      return true;
    case '每周':
      return new Date(day).getUTCDay() === new Date(task.date).getUTCDay();
    case '每月':
      return (
        day.slice(8) === task.date.slice(8) ||
        (day.slice(8) < task.date.slice(8) && day.slice(5, 7) !== shiftDay(day, 1).slice(5, 7))
      );
  }
}

export type Action = { plan: Plan; task: Task; day: string; checked: boolean };

export function schedule(plans: Plan[], today: string) {
  const actions: Action[] = [];
  for (const plan of plans) {
    for (const task of plan.tasks) {
      const add = (day: string) =>
        actions.push({ plan, task, day, checked: task.done.includes(day) });
      // Keep unscheduled work and past one-offs visible. Repeating checks roll forward.
      if (task.repeat === '单次') {
        add(task.date);
      } else {
        const start = task.date > today ? task.date : today;
        for (let i = 0; i < 32; i++) {
          const day = shiftDay(start, i);
          if (task.until && day > task.until) break;
          if (!occursOn(task, day)) continue;
          add(day);
          if (day >= shiftDay(today, 7)) break;
        }
      }
    }
  }
  const key = (a: Action) => (a.day || '9999-12-31') + (a.task.time || '24:00');
  return actions.sort((a, b) => key(a).localeCompare(key(b)));
}

export function toggleTask(plans: Plan[], action: Action) {
  const { plan, task, day, checked } = action;
  const done = checked ? task.done.filter(d => d !== day) : [...task.done, day];
  return plans.map(p =>
    p !== plan
      ? p
      : {
          ...p,
          tasks: p.tasks.map(t => (t !== task ? t : { ...t, done })),
        },
  );
}
