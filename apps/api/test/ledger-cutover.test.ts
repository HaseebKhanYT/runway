import {expect, it} from 'vitest';
import {prisma} from '../src/lib/db';

it('fails closed for pre-cutover Activity and restore queries', async () => {
  const [names] = await prisma.$queryRaw<
    {legacy: string | null; ledger: string | null}[]
  >`SELECT to_regclass('"Txn"')::text AS legacy, to_regclass('"LedgerPosting"')::text AS ledger`;
  expect(names.legacy).toBeNull();
  expect(names.ledger).not.toBeNull();
  await expect(
    prisma.$queryRaw`SELECT id FROM "Txn" WHERE "deletedAt" IS NOT NULL LIMIT 0`,
  ).rejects.toMatchObject({meta: {code: '42P01'}});
  await expect(
    prisma.$executeRaw`UPDATE "Txn" SET "deletedAt"=NULL WHERE false`,
  ).rejects.toMatchObject({meta: {code: '42P01'}});
});
