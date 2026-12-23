-- AlterTable
ALTER TABLE "Bill" ADD COLUMN     "categoryId" TEXT,
ADD COLUMN     "paymentId" TEXT;

-- AlterTable
ALTER TABLE "Card" ADD COLUMN     "extraPay" DECIMAL(12,2) NOT NULL DEFAULT 0,
ADD COLUMN     "purchaseReserve" DECIMAL(12,2) NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "Profile" ADD COLUMN     "cycleFraction" DOUBLE PRECISION NOT NULL DEFAULT 1,
ADD COLUMN     "cycleIndex" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "cycleStart" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- AlterTable
ALTER TABLE "Txn" ADD COLUMN     "categoryId" TEXT,
ADD COLUMN     "cycleIndex" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "installments" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "kind" TEXT NOT NULL DEFAULT 'other',
ADD COLUMN     "needsReview" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "originalId" TEXT,
ADD COLUMN     "purged" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "refunded" DECIMAL(12,2) NOT NULL DEFAULT 0,
ADD COLUMN     "requestId" TEXT,
ADD COLUMN     "reserveApplied" DECIMAL(12,2) NOT NULL DEFAULT 0,
ADD COLUMN     "sourceId" TEXT;

-- CreateIndex
CREATE INDEX "Txn_userId_cycleIndex_categoryId_idx" ON "Txn"("userId", "cycleIndex", "categoryId");

-- CreateIndex
CREATE INDEX "Txn_userId_deletedAt_postedAt_id_idx" ON "Txn"("userId", "deletedAt", "postedAt", "id");

-- CreateIndex
CREATE INDEX "Txn_userId_originalId_idx" ON "Txn"("userId", "originalId");

-- CreateIndex
CREATE UNIQUE INDEX "Txn_userId_requestId_key" ON "Txn"("userId", "requestId");
-- Historical labels can have been renamed or reused. Keep them intact and
-- out of the first confirmed window; do not treat lifetime spent as a posting.
UPDATE "Txn" SET kind='legacy', "cycleIndex"=-1, "needsReview"=(amount<0);
-- Normalize only the locked fallback. Keep duplicate legacy rows and their
-- balances; serialize future category writes under the profile row lock.
WITH ranked AS (
 SELECT id, row_number() OVER (PARTITION BY "userId" ORDER BY id) AS pos
 FROM "Category" WHERE locked
)
UPDATE "Category" c SET locked=(r.pos=1), name=CASE WHEN r.pos=1 THEN 'Uncategorized' ELSE 'Legacy ' || c.id END
FROM ranked r WHERE c.id=r.id;
CREATE UNIQUE INDEX "Category_single_fallback" ON "Category"("userId") WHERE locked;
