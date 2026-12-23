import {pendingRequests} from './pending-request';

export interface RefundRequest {
  amount: number;
  requestId: string;
}
const refunds = pendingRequests<RefundRequest>('refund');
export const {
  get: pendingRefund,
  subscribe: subscribeRefund,
  usePending: usePendingRefund,
} = refunds;

// Persist before sending. Replaying the exact request reconciles a lost response
// even if an unrelated refund changed the purchase's outstanding amount.
export async function submitRefund(
  id: string,
  amount: number,
  send: (request: RefundRequest) => Promise<unknown>,
  restored?: RefundRequest | null,
) {
  const current = pendingRefund(id);
  if (restored && current?.requestId !== restored.requestId)
    throw new Error('Refund already resolved');
  const request = current ?? {amount, requestId: crypto.randomUUID()};
  if (request.amount !== amount) throw new Error('Retry the pending refund first');
  await refunds.submit(id, request, send);
}
