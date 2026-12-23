-- An older client does not understand purged postings and can restore them.
-- Remove its physical query target, retaining rows, constraints and indexes.
-- Do not create a compatibility view under the legacy name.
ALTER TABLE "Txn" RENAME TO "LedgerPosting";
