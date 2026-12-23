import {ApiError} from './api-error';

export interface RefundRequest {
  amount: number;
  requestId: string;
}
const key = (id: string) => `runway:refund:${id}`;

export function pendingRefund(id: string): RefundRequest | null {
  const saved = sessionStorage.getItem(key(id));
  return saved ? JSON.parse(saved) : null;
}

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
  sessionStorage.setItem(key(id), JSON.stringify(request));
  try {
    await send(request);
  } catch (error) {
    // Only validation and ledger rejection definitively rule out a posting.
    if (!(error instanceof ApiError && (error.status === 400 || error.status === 409))) throw error;
    clear();
    throw error;
  }
  clear();
  function clear() {
    if (pendingRefund(id)?.requestId === request.requestId) sessionStorage.removeItem(key(id));
  }
}
