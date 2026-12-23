import {it, expect, vi, afterEach} from 'vitest';
import {pendingRefund, submitRefund} from '../src/lib/refund-request';
import {ApiError} from '../src/lib/api-error';

afterEach(() => vi.unstubAllGlobals());
it('restores the exact partial refund after a lost response and retires it only after confirmation', async () => {
  const records = new Map<string, string>();
  vi.stubGlobal('sessionStorage', {
    getItem: (k: string) => records.get(k) ?? null,
    setItem: (k: string, v: string) => records.set(k, v),
    removeItem: (k: string) => records.delete(k),
  });
  const send = vi.fn().mockRejectedValueOnce(new Error('lost')).mockResolvedValue(undefined);
  await expect(submitRefund('a', 10, send)).rejects.toThrow('lost');
  const original = send.mock.calls[0][0];
  expect(original).toEqual({amount: 10, requestId: expect.any(String)});
  expect(pendingRefund('b')).toBeNull();
  expect(pendingRefund('a')).toEqual(original);
  await expect(submitRefund('a', 20, send)).rejects.toThrow('Retry the pending refund first');
  expect(send).toHaveBeenCalledTimes(1);
  await submitRefund('a', 10, send);
  expect(send.mock.calls[1][0]).toEqual(original);
  await expect(submitRefund('a', 10, send, original)).rejects.toThrow('Refund already resolved');
  expect(send).toHaveBeenCalledTimes(2);
  expect(pendingRefund('a')).toBeNull();
  send.mockRejectedValueOnce(new ApiError('rejected', '/refund', {status: 409}));
  await expect(submitRefund('a', 10, send)).rejects.toThrow();
  expect(send.mock.calls[2][0].requestId).not.toBe(original.requestId);
  expect(pendingRefund('a')).toBeNull();
});
