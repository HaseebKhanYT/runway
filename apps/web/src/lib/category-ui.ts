import {computeRunway, type AppState, type Bill, type Category} from '@runway/shared';

// React Query's pending flag doesn't cover a second click before the next render.
export function submitOnce(guard: {current: boolean}, start: (retry: () => void) => void) {
  if (guard.current) return;
  guard.current = true;
  start(() => {
    guard.current = false;
  });
}

export function categoryFields(cat: Category) {
  return {categoryId: cat.id, category: cat.name};
}
export function categoryLink(id: string) {
  return `/activity?categoryId=${encodeURIComponent(id)}`;
}
export function categoryProblem(cats: Category[], name: string, id?: string) {
  const key = name.trim().toLowerCase();
  if (key.length > 80) return 'Keep the name to 80 characters or fewer.';
  if (cats.some((c) => c.id !== id && c.name.trim().toLowerCase() === key))
    return 'That category already exists.';
  return null;
}
export function budgetPreview(
  state: AppState,
  editing: Category | undefined,
  budget: number,
  today: Date,
) {
  const draft = editing
    ? {...editing, budget}
    : {id: '', name: '', color: '', budget, spent: 0, locked: false, sortOrder: state.cats.length};
  const cats = editing
    ? state.cats.map((c) => (c.id === editing.id ? draft : c))
    : [...state.cats, draft];
  const before = computeRunway(state, today);
  const after = computeRunway({...state, cats}, today);
  return {before, after, plan: after.categories.find((p) => p.id === draft.id)!};
}
export function billCategory(cats: Category[], bill: Bill) {
  if (bill.cardId || bill.kind === 'debt') return null;
  return cats.find((c) => c.id === bill.categoryId)?.name ?? 'Uncategorized';
}

export function paymentFields(source: string, categoryId?: string) {
  return categoryId ? {source, categoryId} : {source};
}
