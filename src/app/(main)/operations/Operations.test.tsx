import { useMutation, useQuery } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { planSchema, shanghaiDay } from '@/lib/operations';
import { setUser } from '@/store/app';
import { render, screen, waitFor } from '@/test/render';
import { Operations } from './Operations';

const { get, post } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('@/components/hooks', () => ({
  useApi: () => ({ useQuery, useMutation, get, post }),
  useNavigation: () => ({ renderUrl: (path: string) => path }),
  useMessages: () => ({}),
}));

const site = planSchema.parse({
  domain: 'example.com',
  phase: '验证中',
  goal: '评估试用',
  cadence: '检查漏斗',
  updated: shanghaiDay(),
  tasks: [{ kind: '计划', title: '查看完成率', date: shanghaiDay(), repeat: '每天' }],
});
const data = { revision: 4, goal: '衡量试用表现', plans: [site] };
beforeEach(() => {
  vi.clearAllMocks();
  setUser({ id: 'owner', isAdmin: true });
  get.mockImplementation(async path =>
    path === '/websites'
      ? { data: [{ id: 'abc', domain: 'www.example.com' }], count: 1, pageSize: 100 }
      : data,
  );
  post.mockImplementation(async (_, value) => ({ ...value, revision: value.revision + 1 }));
});
afterEach(() => setUser(null));

test('does not request private data for a regular account', () => {
  setUser({ id: 'other', isAdmin: false });
  render(<Operations />);
  expect(get).not.toHaveBeenCalled();
});

test('matches analytics and saves one occurrence without checking the entire series', async () => {
  const { user } = render(<Operations />);
  expect(await screen.findByRole('link', { name: /查看统计/, hidden: true })).toHaveAttribute(
    'href',
    '/websites/abc',
  );
  const check = await screen.findAllByRole('checkbox', { name: /标为已核对/ });
  await user.click(check[0]);
  await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
  const [url, payload] = post.mock.calls[0];
  expect(url).toBe('/operations');
  expect(payload.revision).toBe(4);
  expect(payload.plans[0].tasks[0].done).toEqual([shanghaiDay()]);
  await user.click(screen.getByRole('button', { name: '已核对' }));
  const checked = await screen.findByRole('checkbox', { name: /取消核对/ });
  await user.click(checked);
  await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
  expect(post.mock.calls[1][1]).toEqual({ ...data, revision: 5 });
});

test('rejects duplicate imports and appends only valid new domains', async () => {
  const { user } = render(<Operations />);
  await user.click(await screen.findByRole('button', { name: '批量导入' }));
  const field = screen.getByLabelText('粘贴运营计划 JSON');
  const submit = screen.getByRole('button', { name: '确认导入' });
  await user.click(field);
  await user.paste(JSON.stringify(data));
  await user.click(submit);
  expect(screen.getByRole('alert')).toHaveTextContent('重复');
  expect(post).not.toHaveBeenCalled();
  await user.clear(field);
  const extra = { ...site, domain: 'example.org' };
  await user.paste(JSON.stringify({ goal: 'other', plans: [extra] }));
  await user.click(submit);
  await waitFor(() =>
    expect(post).toHaveBeenCalledWith('/operations', { ...data, plans: [site, extra] }),
  );
});
