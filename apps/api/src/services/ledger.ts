import {HTTPException} from 'hono/http-exception';
import type {PrismaTx} from '../lib/db';

export function reject(message: string): never {
  throw new HTTPException(409, {res: Response.json({error: message}, {status: 409})});
}

/** Serialize the user's journal before resolving an ID, cycle or retry token. */
export async function lockProfile(tx: PrismaTx, userId: string) {
  await tx.$queryRaw`SELECT "userId" FROM "Profile" WHERE "userId"=${userId} FOR UPDATE`;
  return tx.profile.findUniqueOrThrow({where: {userId}});
}

export function nameKey(name: string) {
  return name.trim().toLowerCase();
}
export async function categoryFor(
  tx: PrismaTx,
  userId: string,
  id?: string | null,
  legacyName?: string,
) {
  if (id != null) {
    return (await tx.category.findFirst({where: {userId, id}})) ?? reject('Category not found');
  }
  if (legacyName) {
    const matches = (await tx.category.findMany({where: {userId}})).filter(
      (c) => nameKey(c.name) === nameKey(legacyName),
    );
    if (matches.length !== 1) reject('Choose an existing category by ID');
    return matches[0];
  }
  return (
    (await tx.category.findFirst({where: {userId, locked: true}})) ??
    tx.category.create({data: {userId, name: 'Uncategorized', color: '#a89b88', locked: true}})
  );
}

export async function checkName(tx: PrismaTx, userId: string, name: string, id?: string) {
  const key = nameKey(name);
  if (
    !key ||
    key === 'uncategorized' ||
    (await tx.category.findMany({where: {userId}})).some(
      (c) => c.id !== id && nameKey(c.name) === key,
    )
  )
    reject('Choose a unique category name');
}
