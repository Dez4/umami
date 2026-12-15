'use client';

import { useQueryClient } from '@tanstack/react-query';
import {
  ArrowUpRight,
  CalendarDays,
  Check,
  ChevronDown,
  ClipboardPaste,
  Pencil,
  Plus,
  Search,
  Target,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import Link from '@/components/common/Link';
import { PageBody } from '@/components/common/PageBody';
import { useApi, useNavigation } from '@/components/hooks';
import {
  type Action,
  type Plan,
  type Portfolio,
  phases,
  plansSchema,
  schedule,
  shanghaiDay,
  toggleTask,
} from '@/lib/operations';
import { useApp } from '@/store/app';
import { loadRevenueWebsites } from '../dashboard/dashboardRevenueData';
import { Agenda, TaskCheck, when } from './Agenda';
import s from './Operations.module.css';
import { PlanEditor } from './PlanEditor';

const endpoint = '/operations';

export function Operations() {
  const user = useApp(state => state.user);
  if (!user?.isAdmin || process.env.cloudMode) return <PageBody>仅管理员可查看运营计划。</PageBody>;
  return <Workspace key={user.id} userId={user.id} />;
}

function Workspace({ userId }: { userId: string }) {
  const { get, post, useQuery, useMutation } = useApi();
  const cache = useQueryClient();
  const { renderUrl } = useNavigation();
  const [today, setToday] = useState(() => shanghaiDay());
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('');
  const [editor, setEditor] = useState<Plan | 'new' | null>(null);
  const [draftGoal, setDraftGoal] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [paste, setPaste] = useState('');
  const [message, setMessage] = useState('');
  const key = ['operations', userId];
  const query = useQuery<Portfolio>({
    queryKey: key,
    queryFn: () => get(endpoint),
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    gcTime: 0,
  });
  const sites = useQuery({
    queryKey: ['operations-sites', userId],
    queryFn: () => loadRevenueWebsites(get),
  });
  const save = useMutation({
    mutationFn: (value: Portfolio): Promise<Portfolio> => post(endpoint, value),
    retry: false,
    onSuccess(value) {
      cache.setQueryData(key, value);
      setEditor(null);
      setDraftGoal(null);
      setImporting(false);
      setPaste('');
      setMessage('');
    },
    onError(error: Error & { status?: number }) {
      setMessage(
        error.status === 409
          ? '计划已在其他窗口更新，请刷新后重试。'
          : '保存失败，修改未生效，请稍后重试。',
      );
    },
  });
  useEffect(() => {
    const interval = window.setInterval(() => setToday(shanghaiDay()), 60000);
    return () => window.clearInterval(interval);
  }, []);
  const data = query.data;
  if (!data)
    return (
      <PageBody isLoading={query.isPending}>
        <p>
          无法读取运营计划。
          <button type="button" onClick={() => query.refetch()}>
            重试
          </button>
        </p>
      </PageBody>
    );
  const { plans, goal } = data;
  const busy = save.isPending;
  const enabled = !busy && !importing && draftGoal === null && !editor;
  const matches = plans.filter(
    p =>
      (!filter || p.phase === filter) &&
      [
        p.domain,
        p.goal,
        p.metrics,
        p.cadence,
        p.progress,
        p.guardrail,
        ...p.tasks.map(t => t.title),
      ].some(text => text.toLowerCase().includes(search.trim().toLowerCase())),
  );
  const actions = schedule(matches, today);
  const websites = (domain: string) =>
    (sites.data ?? []).filter(
      site => site.domain?.toLowerCase().replace(/^www\./, '') === domain.replace(/^www\./, ''),
    );
  const count = plans.filter(p => websites(p.domain).length === 1).length;
  const update = (plans: Plan[], goal = data.goal) => {
    setMessage('');
    save.mutate({ revision: data.revision, plans, goal });
  };
  const edit = (plan: Plan | 'new') => {
    setMessage('');
    setEditor(plan);
  };
  const check = (action: Action) => update(toggleTask(plans, action));
  const select = (domain: string) => {
    setSearch(domain);
    setFilter('');
  };
  const importPlans = () => {
    try {
      const source = JSON.parse(paste);
      const extra = plansSchema.parse(source.plans);
      const merged = plansSchema.parse([...plans, ...extra]);
      if (
        !extra.length ||
        (source.goal && (typeof source.goal !== 'string' || source.goal.length > 300))
      )
        throw new Error();
      update(merged, goal || source.goal || '');
      select('');
    } catch {
      setMessage('请检查 JSON 格式、域名是否重复以及日期和任务字段。原计划已保留。');
    }
  };

  return (
    <PageBody>
      <div className={s.root}>
        <header className={s.heading}>
          <div>
            <h1>运营计划</h1>
            <p>
              {today} · 北京时间　{plans.length} 个站点
              {sites.isSuccess && ` · ${count} 个已匹配统计`}
            </p>
          </div>
          <div className={s.buttons}>
            <button
              type="button"
              disabled={!enabled}
              onClick={() => {
                setMessage('');
                setImporting(true);
              }}
            >
              <ClipboardPaste />
              批量导入
            </button>
            <button
              type="button"
              disabled={!enabled}
              className={s.solid}
              onClick={() => edit('new')}
            >
              <Plus />
              新增站点
            </button>
          </div>
        </header>
        {message && !editor && (
          <p role="alert" className={s.alert}>
            {message}
          </p>
        )}
        {importing && (
          <form
            className={s.importer}
            onSubmit={e => {
              e.preventDefault();
              importPlans();
            }}
          >
            <label htmlFor="ops-json">粘贴运营计划 JSON</label>
            <p>导入新的站点，保留已有计划和目标。重复域名将取消整批导入。</p>
            <textarea
              required
              id="ops-json"
              spellCheck={false}
              value={paste}
              onChange={e => setPaste(e.target.value)}
              placeholder={JSON.stringify({
                goal: '',
                plans: [
                  {
                    domain: 'example.com',
                    phase: '验证中',
                    goal: '验证转化',
                    cadence: '每周复盘',
                    updated: today,
                    tasks: [{ title: '核对漏斗', kind: '计划', date: today, repeat: '每周' }],
                  },
                ],
              })}
            />
            <div className={s.buttons}>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setImporting(false);
                  setMessage('');
                  setPaste('');
                }}
              >
                取消
              </button>
              <button type="submit" className={s.solid} disabled={busy || !paste.trim()}>
                确认导入
              </button>
            </div>
          </form>
        )}
        <div className={s.goal}>
          <span className={s.target}>
            <Target size={21} />
          </span>
          {draftGoal === null ? (
            <>
              <div>
                <strong>阶段目标</strong>
                <p>{goal || '设置各站共同的经营目标和复盘周期。'}</p>
              </div>
              <button
                type="button"
                aria-label="编辑阶段目标"
                className={s.quiet}
                disabled={!enabled}
                onClick={() => {
                  setMessage('');
                  setDraftGoal(goal);
                }}
              >
                <Pencil />
              </button>
            </>
          ) : (
            <form
              onSubmit={e => {
                e.preventDefault();
                update(plans, draftGoal);
              }}
            >
              <textarea
                aria-label="阶段目标"
                maxLength={300}
                value={draftGoal}
                onChange={e => setDraftGoal(e.target.value)}
              />
              <div className={s.buttons}>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setDraftGoal(null);
                    setMessage('');
                  }}
                >
                  取消
                </button>
                <button type="submit" disabled={busy} className={s.solid}>
                  <Check />
                  保存目标
                </button>
              </div>
            </form>
          )}
        </div>
        {plans.length > 0 ? (
          <>
            <div className={s.tools}>
              <div className={s.filters}>
                {['', ...phases].map(phase => (
                  <button
                    type="button"
                    key={phase}
                    aria-pressed={filter === phase}
                    onClick={() => setFilter(phase)}
                  >
                    {phase || '全部'}{' '}
                    <span>
                      {phase ? plans.filter(p => p.phase === phase).length : plans.length}
                    </span>
                  </button>
                ))}
              </div>
              <label className={s.search}>
                <Search size={16} />
                <input
                  aria-label="搜索站点或任务"
                  type="search"
                  placeholder="搜索站点或任务"
                  value={search}
                  onChange={e => setSearch(e.target.value)}
                />
              </label>
            </div>
            {!matches.length ? (
              <div className={s.empty}>
                没有匹配的站点。{' '}
                <button type="button" onClick={() => select('')}>
                  清除筛选
                </button>
              </div>
            ) : (
              <div className={s.panels}>
                <Agenda
                  actions={actions}
                  today={today}
                  disabled={!enabled}
                  onToggle={check}
                  onSelect={select}
                />
                <section className={s.sites}>
                  <div className={s.title}>
                    <h2>站点计划</h2>
                    {(filter || search) && (
                      <button type="button" className={s.quiet} onClick={() => select('')}>
                        清除筛选
                      </button>
                    )}
                  </div>
                  {matches.map(p => {
                    const linked = websites(p.domain);
                    const upcoming = actions.filter(a => a.plan === p && !a.checked);
                    const first = upcoming[0];
                    return (
                      <details key={p.domain} className={s.site}>
                        <summary>
                          <span className={s.siteInfo}>
                            <span className={s.identity}>
                              <strong>{p.domain}</strong>
                              <span className={s.stage} data-phase={p.phase}>
                                {p.phase}
                              </span>
                            </span>
                            <span className={s.focus}>{p.goal}</span>
                            <span className={s.next}>
                              <CalendarDays size={14} />
                              {first
                                ? `${when(first, today)} · ${first.task.kind} · ${first.task.title}`
                                : p.cadence}
                            </span>
                          </span>
                          <ChevronDown size={17} />
                        </summary>
                        <div className={s.detail}>
                          <dl>
                            {[
                              ['运营节奏', p.cadence],
                              ['近期进展', p.progress],
                              ['复盘指标', p.metrics],
                              ['注意事项', p.guardrail],
                            ].map(
                              ([label, value]) =>
                                value && (
                                  <div key={label}>
                                    <dt>{label}</dt>
                                    <dd>{value}</dd>
                                  </div>
                                ),
                            )}
                          </dl>
                          {p.tasks.map((task, i) => {
                            const a =
                              upcoming.find(a => a.task === task) ??
                              actions.findLast(a => a.task === task);
                            return (
                              <div className={s.planTask} key={`${i}-${task.title}`}>
                                {a && <TaskCheck action={a} disabled={!enabled} onToggle={check} />}
                                <span>
                                  {task.title}
                                  <small>
                                    {task.kind} · {a ? when(a, today) : '已结束'}
                                    {task.repeat !== '单次' && ` · ${task.repeat}`}
                                    {task.until && ` · 截至 ${task.until}`}
                                  </small>
                                </span>
                              </div>
                            );
                          })}
                          <div className={s.footer}>
                            <small>更新于 {p.updated}</small>
                            {linked.length === 1 ? (
                              <Link
                                prefetch={false}
                                href={renderUrl(`/websites/${linked[0].id}`, false)}
                              >
                                查看统计
                                <ArrowUpRight size={14} />
                              </Link>
                            ) : (
                              <small>
                                {sites.isError
                                  ? '统计匹配失败'
                                  : sites.isPending
                                    ? '正在匹配'
                                    : linked.length
                                      ? '存在同名统计'
                                      : '未匹配统计'}
                              </small>
                            )}
                            <button type="button" disabled={!enabled} onClick={() => edit(p)}>
                              <Pencil />
                              编辑计划
                            </button>
                          </div>
                        </div>
                      </details>
                    );
                  })}
                </section>
              </div>
            )}
          </>
        ) : (
          <div className={s.empty}>可新增站点或批量导入计划。计划仅对当前管理员可见。</div>
        )}
      </div>
      {editor && (
        <PlanEditor
          plan={editor === 'new' ? null : editor}
          saving={busy}
          error={message}
          domains={plans.filter(p => p !== editor).map(p => p.domain)}
          onCancel={() => {
            setEditor(null);
            setMessage('');
          }}
          onSave={next => {
            update(editor === 'new' ? [...plans, next] : plans.map(p => (p === editor ? next : p)));
            select('');
          }}
        />
      )}
    </PageBody>
  );
}
