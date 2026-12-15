'use client';

import { Plus, Trash2, X } from 'lucide-react';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import {
  kinds,
  type Plan,
  phases,
  planSchema,
  repeats,
  shanghaiDay,
  type Task,
} from '@/lib/operations';
import styles from './PlanEditor.module.css';

type Props = {
  plan: Plan | null;
  domains: string[];
  saving: boolean;
  error: string;
  onCancel: () => void;
  onSave: (plan: Plan) => void;
};

const fields = [
  ['goal', '阶段目标', 100, '这个阶段要验证或改善什么？'],
  ['cadence', '运营节奏', 180, '例如每周一复盘，周三更新内容'],
  ['metrics', '复盘指标', 240, '关注哪些数据？'],
  ['progress', '最近进展', 240, '记录已完成的工作及结果'],
  ['guardrail', '执行边界', 240, '哪些条件满足后才继续？'],
] as const;

function options(values: readonly string[]) {
  return values.map(value => <option key={value}>{value}</option>);
}

export function PlanEditor({ plan, domains, saving, error, onCancel, onSave }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [message, setMessage] = useState('');
  const [rows, setRows] = useState(() => (plan?.tasks ?? []).map((task, id) => ({ task, id })));
  const nextId = useRef(rows.length);

  useEffect(() => {
    const node = dialog.current;
    node.showModal();
    return () => node.close();
  }, []);

  function addTask() {
    const task: Task = {
      title: '',
      kind: '计划',
      date: '',
      time: '',
      repeat: '单次',
      until: '',
      done: [],
    };
    setRows([...rows, { task, id: nextId.current++ }]);
  }

  function update(id: number, patch: Partial<Task>) {
    const initial = plan?.tasks[id];
    setRows(
      rows.map(row => {
        if (row.id !== id) return row;
        const task = { ...row.task, ...patch };
        if (task.repeat === '单次') task.until = '';
        // Compare with the saved schedule so reverting a change restores completion history.
        if (initial) {
          const same =
            task.date === initial.date &&
            task.time === initial.time &&
            task.repeat === initial.repeat &&
            task.until === initial.until;
          task.done = same ? initial.done : [];
        }
        return { id, task };
      }),
    );
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const data = new FormData(event.currentTarget);
    const domain = String(data.get('domain')).trim().toLowerCase();
    if (domains.some(item => item.toLowerCase() === domain)) {
      return setMessage('这个域名已有运营计划，请直接编辑已有计划。');
    }
    const result = planSchema.safeParse({
      ...Object.fromEntries(data),
      domain,
      updated: shanghaiDay(),
      tasks: rows.map(row => row.task),
    });
    if (!result.success) {
      const { path, message } = result.error.issues[0];
      const label =
        path[0] === 'tasks' && typeof path[1] === 'number'
          ? `任务 ${path[1] + 1}`
          : path[0] === 'domain'
            ? '站点域名'
            : (fields.find(([name]) => name === path[0])?.[1] ?? '计划');
      return setMessage(`${label} · ${message}`);
    }
    setMessage('');
    onSave(result.data);
  }

  return (
    <dialog
      ref={dialog}
      className={styles.dialog}
      aria-labelledby="plan-title"
      onCancel={event => {
        event.preventDefault();
        if (!saving) onCancel();
      }}
    >
      <form onSubmit={submit} onChange={() => setMessage('')} aria-busy={saving}>
        <header>
          <h2 id="plan-title">{plan ? '编辑运营计划' : '新增运营计划'}</h2>
          <button type="button" aria-label="关闭" disabled={saving} onClick={onCancel}>
            <X size={18} />
          </button>
        </header>
        <div className={styles.body}>
          <fieldset disabled={saving}>
            <div className={styles.identity}>
              <label>
                站点域名 *
                <input
                  name="domain"
                  defaultValue={plan?.domain}
                  maxLength={253}
                  placeholder="example.com"
                  autoCapitalize="none"
                  spellCheck={false}
                  required
                />
              </label>
              <label>
                当前阶段
                <select name="phase" defaultValue={plan?.phase}>
                  {options(phases)}
                </select>
              </label>
            </div>
            <div className={styles.fields}>
              {fields.map(([name, label, limit, placeholder]) => {
                const required = name === 'goal' || name === 'cadence';
                return (
                  <label key={name}>
                    {label}
                    {required && ' *'}
                    <textarea
                      name={name}
                      rows={2}
                      maxLength={limit}
                      required={required}
                      defaultValue={plan?.[name]}
                      placeholder={placeholder}
                    />
                  </label>
                );
              })}
            </div>
            <div className={styles.heading}>
              <h3>任务安排</h3>
              <span>北京时间 · 单次任务可暂不定日期</span>
            </div>
            {rows.map(({ task, id }, index) => (
              <div className={styles.task} key={id}>
                <div className={styles.title}>
                  <input
                    aria-label={`任务 ${index + 1}`}
                    placeholder="填写任务内容"
                    value={task.title}
                    required
                    maxLength={120}
                    autoFocus={id >= (plan?.tasks.length ?? 0)}
                    onChange={e => update(id, { title: e.target.value })}
                  />
                  <button
                    type="button"
                    aria-label={`删除任务 ${index + 1}`}
                    onClick={() => setRows(rows.filter(row => id !== row.id))}
                  >
                    <Trash2 size={16} />
                  </button>
                </div>
                <div className={styles.schedule}>
                  <label>
                    类型
                    <select
                      value={task.kind}
                      onChange={e => update(id, { kind: e.target.value as Task['kind'] })}
                    >
                      {options(kinds)}
                    </select>
                  </label>
                  <label>
                    重复
                    <select
                      value={task.repeat}
                      onChange={e => update(id, { repeat: e.target.value as Task['repeat'] })}
                    >
                      {options(repeats)}
                    </select>
                  </label>
                  <label>
                    开始日期
                    <input
                      type="date"
                      value={task.date}
                      required={task.repeat !== '单次' || !!task.time}
                      onChange={e => update(id, { date: e.target.value })}
                    />
                  </label>
                  <label>
                    时间
                    <input
                      type="time"
                      value={task.time}
                      onChange={e => update(id, { time: e.target.value })}
                    />
                  </label>
                  {task.repeat !== '单次' && (
                    <label>
                      结束日期（选填）
                      <input
                        type="date"
                        min={task.date}
                        value={task.until}
                        onChange={e => update(id, { until: e.target.value })}
                      />
                    </label>
                  )}
                </div>
                {task.kind === '自动' && <small>仅记录已有自动任务，不会创建或修改定时器。</small>}
                {!!plan?.tasks[id]?.done.length && !task.done.length && (
                  <small className={styles.warning} role="status">
                    排期有变，保存后会清除此任务的完成记录。恢复原排期可保留记录。
                  </small>
                )}
              </div>
            ))}
            <button
              className={styles.add}
              type="button"
              disabled={rows.length >= 40}
              onClick={addTask}
            >
              <Plus size={16} />
              {rows.length >= 40 ? '已达 40 项上限' : '添加任务'}
            </button>
          </fieldset>
        </div>
        <footer>
          {(message || error) && <span role="alert">{message || error}</span>}
          <button type="button" disabled={saving} onClick={onCancel}>
            取消
          </button>
          <button type="submit" disabled={saving}>
            {saving ? '保存中…' : '保存计划'}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
