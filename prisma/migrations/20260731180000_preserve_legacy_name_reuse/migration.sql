-- Runs before the legacy sync teardown on upgrades from the soft-delete era.
-- Keep the existing active-only uniqueness until the tables are dropped.
-- Renaming both the predicate column and its index lets the next migration's
-- IF EXISTS / IF NOT EXISTS operations preserve the constraint and all rows.
-- Already migrated databases have neither column.
DO $$
BEGIN
    IF EXISTS (SELECT FROM information_schema.columns WHERE table_schema = current_schema()
               AND table_name = 'Bean' AND column_name = 'deletedAt') THEN
        ALTER TABLE "Bean" RENAME COLUMN "deletedAt" TO "legacyDeletedAt";
        ALTER INDEX "Bean_name_userId_active_key" RENAME TO "Bean_name_userId_key";
    END IF;
    IF EXISTS (SELECT FROM information_schema.columns WHERE table_schema = current_schema()
               AND table_name = 'Machine' AND column_name = 'deletedAt') THEN
        ALTER TABLE "Machine" RENAME COLUMN "deletedAt" TO "legacyDeletedAt";
        ALTER INDEX "Machine_name_userId_active_key" RENAME TO "Machine_name_userId_key";
    END IF;
END $$;
