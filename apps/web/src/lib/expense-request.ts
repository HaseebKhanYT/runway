import type {expenseCreateSchema} from '@runway/shared';
import {pendingRequests} from './pending-request';

export type ExpenseInput = typeof expenseCreateSchema._output;
type Draft = Extract<ExpenseInput, {kind: 'expense'}>;
type ExpenseRequest = Draft & {requestId: string};
const expenses = pendingRequests<ExpenseRequest>('expense');
export const {get: pendingExpense, usePending: usePendingExpense} = expenses;

export async function submitExpense(
  userId: string,
  input: Draft,
  send: (request: ExpenseRequest) => Promise<unknown>,
) {
  const current = pendingExpense(userId);
  if (input.requestId && input.requestId !== current?.requestId)
    throw new Error('Expense already resolved');
  if (
    current &&
    (!input.requestId ||
      current.amount !== input.amount ||
      current.source !== input.source ||
      current.categoryId !== input.categoryId ||
      current.category !== input.category ||
      current.note !== input.note)
  )
    throw new Error('Retry the pending expense first');
  await expenses.submit(userId, current ?? {...input, requestId: crypto.randomUUID()}, send);
}
