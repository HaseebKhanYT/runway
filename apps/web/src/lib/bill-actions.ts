import {ApiError} from './api-error';
import type {Bill} from '@runway/shared';

/**
 * Whether the Bills page should offer a delete control for this bill.
 *
 * A card's payment bill is derived state — the API's `syncCardBill` creates it,
 * keeps it in step with the card and removes it when the card's due day is
 * cleared. Deleting it from here would take a debt that is still owed off the
 * runway and leave the Cards page claiming the card has no due date, so the
 * control is withheld.
 *
 * `cardId` rather than `kind === 'debt'` is the test: a friend loan is also a
 * debt bill, and it *is* the user's to delete.
 */
export function canDeleteBill(bill: Pick<Bill, 'cardId'>): boolean {
  return bill.cardId == null;
}
export function undoFailure(error: unknown): string {
  if (error instanceof ApiError && error.status === 409 && error.body) {
    try {
      const {error: message} = JSON.parse(error.body);
      if (typeof message === 'string' && message) return message;
    } catch {
      /* An intermediary may send plain text. */
    }
  }
  return 'Could not confirm the reversal. Refresh before retrying.';
}
