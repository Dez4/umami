import { beforeAll, expect, test, vi } from 'vitest';
import type { FinanceData } from '@/lib/finance';
import { render, screen } from '@/test/render';
import { FinanceEditor } from './FinanceEditor';

beforeAll(() => {
  // jsdom does not implement the native dialog lifecycle in all versions.
  if (!HTMLDialogElement.prototype.showModal)
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
  if (!HTMLDialogElement.prototype.close)
    HTMLDialogElement.prototype.close = function () {
      this.open = false;
    };
});
const key = 'a'.repeat(64);
const data: FinanceData = {
  month: '2026-11',
  sites: [
    { id: 'first', domain: 'example.com' },
    { id: 'second', domain: 'example.org' },
  ],
  sales: [{ key, day: '2026-11-11', amount: 990, websiteId: 'first', provider: 'waffo' }],
  otherCurrencies: [],
  book: { revision: 3, entries: [{ key, fee: 89, tax: null }], payouts: null },
};
function open(dataIn = data) {
  const save = vi.fn();
  const { user } = render(
    <FinanceEditor data={dataIn} onSave={save} onClose={vi.fn()} saving={false} error="" />,
  );
  return { save, user, submit: () => user.click(screen.getByRole('button', { name: '保存账单' })) };
}
test('distinguishes missing fees and tax from an explicit zero and validates cent precision', async () => {
  const { user, save, submit } = open();
  const fee = screen.getByLabelText(/2026-11-11 example.com .*手续费/);
  const tax = screen.getByLabelText(/2026-11-11 example.com .*税费/);
  expect(fee).toHaveValue('0.89');
  await user.clear(fee);
  await user.type(tax, '1.123');
  await submit();
  expect(save).not.toHaveBeenCalled();
  await user.clear(tax);
  await user.type(tax, '0');
  await submit();
  expect(save).toHaveBeenCalledWith({
    ...data.book,
    entries: [{ key, tax: 0, fee: null }],
    adjustments: [],
  });
});
test('records multiple requests and applies the minimum per payout, then permits confirmed no payouts', async () => {
  const { save, user, submit } = open();
  await user.click(screen.getByLabelText('已提现'));
  const amount = screen.getByLabelText('第1笔申请金额');
  await user.type(amount, '10');
  await submit();
  expect(save).not.toHaveBeenCalled();
  await user.type(amount, '0');
  await user.click(screen.getByRole('button', { name: '添加一笔' }));
  await user.type(screen.getByLabelText('第2笔申请金额'), '2000');
  expect(screen.getByText(/提现费合计/)).toHaveTextContent('$30.00');
  await submit();
  expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ payouts: [10000, 200000] }));
  await user.click(screen.getByLabelText('本月未提现'));
  await submit();
  expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ payouts: [] }));
});
test('requires a website, a positive amount and a note, and preserves rows when another is deleted', async () => {
  const initial = { websiteId: 'first', amount: 125, note: '测试费用' };
  const { user, save, submit } = open({ ...data, book: { ...data.book, adjustments: [initial] } });
  expect(screen.getByLabelText('第1笔扣款金额')).toHaveValue('1.25');
  await user.click(screen.getByRole('button', { name: '添加扣款' }));
  await user.selectOptions(screen.getByLabelText('第2笔扣款网站'), 'example.org');
  const amount = screen.getByLabelText('第2笔扣款金额');
  await user.type(amount, '0');
  await submit();
  expect(save).not.toHaveBeenCalled();
  await user.type(amount, '.55');
  await submit();
  expect(save).not.toHaveBeenCalled();
  await user.type(screen.getByLabelText('第2笔扣款备注'), '退款费');
  await submit();
  const added = { websiteId: 'second', amount: 55, note: '退款费' };
  expect(save).toHaveBeenLastCalledWith({ ...data.book, adjustments: [initial, added] });
  await user.click(screen.getByRole('button', { name: '移除第1笔扣款' }));
  await submit();
  expect(save).toHaveBeenLastCalledWith({ ...data.book, adjustments: [added] });
});
const auto: FinanceData['auto'] = {
  asOf: '2026-11-13T01:00:00.000Z',
  matched: 1,
  expected: 1,
  warnings: [],
  entries: [{ key, fee: 40, tax: 0 }],
  payouts: [
    { amount: 15000, fee: null },
    { amount: 15500, fee: 950 },
  ],
  refunds: [{ websiteId: 'second', amount: 110, fee: 20 }],
};
test.each([{ payouts: null }, { payouts: [] }])(
  'automatic values stay read-only with manual payouts %j',
  async ({ payouts }) => {
    const book = { ...data.book, payouts, entries: [] };
    const { save, submit, user } = open({ ...data, auto, book });
    const fee = screen.getByLabelText(/2026-11-11 example.com .*手续费/);
    expect(fee).toHaveValue('');
    expect(fee).toHaveAttribute('placeholder', '同步 $0.40');
    expect(screen.getByLabelText(/2026-11-11 example.com .*税费/)).toHaveAttribute(
      'placeholder',
      '同步 $0.00',
    );
    expect(screen.getByText(/退款 \$1.10 · 退款费 \$0.20/)).toBeVisible();
    expect(screen.getByLabelText('采用自动账单')).toBeChecked();
    expect(screen.getByText(/提现费 \$10.00（推算）/)).toBeVisible();
    expect(screen.getByText(/提现费 \$9.50/)).toBeVisible();
    expect(screen.queryByLabelText('本月未提现')).toBeNull();
    await submit();
    expect(save).toHaveBeenLastCalledWith({ ...book, adjustments: [] });
    await user.type(fee, '0');
    await submit();
    expect(save).toHaveBeenLastCalledWith({
      ...book,
      adjustments: [],
      entries: [{ key, fee: 0, tax: null }],
    });
  },
);
test('hand-entered payouts use only manually entered amounts and never append synchronized payouts', async () => {
  const { save, submit, user } = open({ ...data, auto });
  await user.click(screen.getByLabelText('手工填写整月提现'));
  const field = screen.getByLabelText('第1笔申请金额');
  expect(field).toHaveValue('');
  await user.type(field, '99');
  await submit();
  expect(save).toHaveBeenLastCalledWith({ ...data.book, payouts: [9900], adjustments: [] });
  await user.click(screen.getByLabelText('采用自动账单'));
  await submit();
  expect(save).toHaveBeenLastCalledWith({ ...data.book, adjustments: [] });
});
