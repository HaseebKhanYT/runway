import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {ApiError} from '../src/lib/api-error';
import {pendingExpense, submitExpense} from '../src/lib/expense-request';

beforeEach(() => {
  const records = new Map<string, string>();
  vi.stubGlobal('sessionStorage', {
    getItem: (k: string) => records.get(k) ?? null,
    setItem: (k: string, v: string) => records.set(k, v),
    removeItem: (k: string) => records.delete(k),
  });
});
afterEach(() => vi.unstubAllGlobals());
const draft = {
  kind: 'expense' as const,
  amount: 10,
  categoryId: 'food',
  category: 'Food',
  source: 'checking',
  note: 'coffee',
};

it('requires the original submission after a lost response, including after reopening', async () => {
  const send = vi.fn().mockRejectedValueOnce(new Error('lost')).mockResolvedValue(undefined);
  await expect(submitExpense('a', draft, send)).rejects.toThrow('lost');
  const original = pendingExpense('a')!;
  expect(original).toEqual({...draft, requestId: expect.any(String)});
  expect(pendingExpense('b')).toBeNull();
  await expect(submitExpense('a', {...draft, note: 'tea'}, send)).rejects.toThrow('Retry');
  await expect(submitExpense('a', {...original, note: 'tea'}, send)).rejects.toThrow('Retry');
  expect(send).toHaveBeenCalledTimes(1);
  await submitExpense('a', original, send);
  expect(send.mock.calls[1][0]).toEqual(send.mock.calls[0][0]);
  expect(pendingExpense('a')).toBeNull();
  await expect(submitExpense('a', original, send)).rejects.toThrow('resolved');
  expect(send).toHaveBeenCalledTimes(2);
});

it.each([400, 409])('allows a correction after HTTP %i', async (status) => {
  const send = vi
    .fn()
    .mockRejectedValueOnce(new ApiError('rejected', '/expenses', {status}))
    .mockResolvedValue(undefined);
  await expect(submitExpense('a', draft, send)).rejects.toThrow();
  expect(pendingExpense('a')).toBeNull();
  await submitExpense('a', {...draft, note: 'tea'}, send);
  expect(send.mock.calls[1][0].requestId).not.toBe(send.mock.calls[0][0].requestId);
});
