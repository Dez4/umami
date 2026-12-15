import { CalendarDays } from 'lucide-react';
import { useState } from 'react';
import { type Action, shiftDay } from '@/lib/operations';
import s from './Operations.module.css';

export function when({ day, task }: Action, today: string) {
  if (!day) return '待定';
  const date =
    day === today
      ? '今天'
      : day === shiftDay(today, 1)
        ? '明天'
        : day.slice(0, 4) === today.slice(0, 4)
          ? day.slice(5).replace('-', '/')
          : day;
  return task.time ? `${date} ${task.time}` : date;
}

type CheckProps = { disabled: boolean; onToggle: (action: Action) => void };

export function TaskCheck({ action, disabled, onToggle }: CheckProps & { action: Action }) {
  const label = `${action.checked ? '取消核对' : '标为已核对'} ${action.plan.domain} ${action.day} ${action.task.title}`;
  return (
    <input
      type="checkbox"
      className={s.check}
      aria-label={label}
      title={label}
      checked={action.checked}
      disabled={disabled}
      onChange={() => onToggle(action)}
    />
  );
}

const ranges = ['近 7 天', '后续', '待定', '已核对'] as const;

export function Agenda({
  actions,
  today,
  onSelect,
  ...check
}: CheckProps & { actions: Action[]; today: string; onSelect: (domain: string) => void }) {
  const [range, setRange] = useState<(typeof ranges)[number]>('近 7 天');
  const [day, setDay] = useState('');
  const days = Array.from({ length: 7 }, (_, i) => shiftDay(today, i));
  const selected = days.includes(day) ? day : '';
  const week = range === '近 7 天';
  const todo = actions.filter(a => !a.checked);
  const visible =
    range === '已核对'
      ? actions.filter(a => a.checked).reverse()
      : range === '待定'
        ? todo.filter(a => !a.day)
        : selected && week
          ? todo.filter(a => a.day === selected)
          : todo.filter(
              (a, i) =>
                !!a.day &&
                (week ? a.day <= days[6] : a.day > days[6]) &&
                // Show only the nearest pending occurrence of each repeated check.
                todo.findIndex(b => b.task === a.task) === i,
            );
  return (
    <section className={s.agenda}>
      <div className={s.title}>
        <h2>
          <CalendarDays size={18} />
          近期安排
        </h2>
        <span>{visible.length} 项</span>
      </div>
      <div className={s.tabs}>
        {ranges.map(r => (
          <button
            type="button"
            key={r}
            aria-pressed={range === r}
            onClick={() => {
              setDay('');
              setRange(r);
            }}
          >
            {r}
          </button>
        ))}
      </div>
      {week && (
        <div className={s.days}>
          {days.map(d => {
            const count = todo.filter(a => a.day === d).length;
            return (
              <button
                type="button"
                key={d}
                aria-label={`${d}，${count} 项待核对`}
                aria-pressed={selected === d}
                data-today={d === today}
                onClick={() => setDay(selected === d ? '' : d)}
              >
                <span>
                  {d === today ? '今天' : `周${'日一二三四五六'[new Date(d).getUTCDay()]}`}
                </span>
                <strong>{Number(d.slice(-2))}</strong>
                <i data-active={count > 0} />
              </button>
            );
          })}
        </div>
      )}
      <div className={s.list}>
        {visible.map(a => (
          <div
            key={`${a.plan.domain}-${a.plan.tasks.indexOf(a.task)}-${a.day}`}
            className={s.action}
          >
            <TaskCheck action={a} {...check} />
            <div>
              <div className={s.stamp}>
                <span data-kind={a.task.kind}>{a.task.kind}</span>
                {a.day && <time dateTime={a.day}>{when(a, today)}</time>}
                {a.day && a.day < today && !a.checked && <span>待核对</span>}
                {a.task.repeat !== '单次' && <span>{a.task.repeat}</span>}
              </div>
              <p>{a.task.title}</p>
              <button type="button" className={s.domain} onClick={() => onSelect(a.plan.domain)}>
                {a.plan.domain}
              </button>
            </div>
          </div>
        ))}
        {!visible.length && (
          <p className={s.empty}>
            暂无{selected ? '当日' : range === '已核对' ? '已核对的' : '待跟进的'}事项
          </p>
        )}
      </div>
      <p className={s.note}>
        {week && !selected && '含此前待核对的单次事项，重复任务只列最近一次。'}
        {range === '已核对' && '仅显示单次事项和当前排期内的重复事项。'}
        勾选仅记录核对进度，不会执行或停止自动任务。
      </p>
    </section>
  );
}
