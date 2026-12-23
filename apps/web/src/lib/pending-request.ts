import {useSyncExternalStore} from 'react';
import {ApiError} from './api-error';

// sessionStorage doesn't fire storage events in the document that wrote it.
const changes = new EventTarget();
export function pendingRequests<T extends {requestId: string}>(prefix: string) {
  const key = (id: string) => `runway:${prefix}:${id}`;
  const snapshot = (id: string) => sessionStorage.getItem(key(id));
  const parse = (value: string | null): T | null => (value ? JSON.parse(value) : null);
  function subscribe(id: string, notify: () => void) {
    changes.addEventListener(key(id), notify);
    return () => changes.removeEventListener(key(id), notify);
  }
  function usePending(id: string) {
    // The serialized snapshot stays referentially stable between writes.
    return parse(
      useSyncExternalStore(
        (notify) => subscribe(id, notify),
        () => snapshot(id),
        () => null,
      ),
    );
  }
  async function submit(id: string, request: T, send: (request: T) => Promise<unknown>) {
    sessionStorage.setItem(key(id), JSON.stringify(request));
    changes.dispatchEvent(new Event(key(id)));
    function clear() {
      if (parse(snapshot(id))?.requestId !== request.requestId) return;
      sessionStorage.removeItem(key(id));
      changes.dispatchEvent(new Event(key(id)));
    }
    try {
      await send(request);
    } catch (error) {
      // Only validation and ledger rejection definitively rule out a posting.
      if (error instanceof ApiError && (error.status === 400 || error.status === 409)) clear();
      throw error;
    }
    clear();
  }
  return {get: (id: string) => parse(snapshot(id)), subscribe, usePending, submit};
}
