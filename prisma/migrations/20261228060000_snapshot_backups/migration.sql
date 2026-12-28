-- Copies of overwritten snapshots, for operator recovery only. See ADR 0004.
CREATE TABLE "SnapshotBackup" (
    "id" SERIAL NOT NULL,
    "userId" INTEGER NOT NULL,
    "snapshotVersion" INTEGER NOT NULL,
    "snapshot" JSONB NOT NULL,
    "reason" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SnapshotBackup_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "SnapshotBackup_userId_createdAt_idx" ON "SnapshotBackup"("userId", "createdAt");

ALTER TABLE "SnapshotBackup" ADD CONSTRAINT "SnapshotBackup_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Same browser-role restrictions as Session and SyncCode.
ALTER TABLE "SnapshotBackup" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Deny browser access" ON "SnapshotBackup"
    AS RESTRICTIVE FOR ALL TO anon, authenticated
    USING (false) WITH CHECK (false);
REVOKE ALL ON TABLE "SnapshotBackup" FROM anon, authenticated;

CREATE FUNCTION snapshot_row_count(snapshot JSONB) RETURNS BIGINT
LANGUAGE sql IMMUTABLE AS $$
    SELECT COALESCE(SUM(CASE WHEN jsonb_typeof(snapshot -> key) = 'array'
                             THEN jsonb_array_length(snapshot -> key) ELSE 0 END), 0)
    FROM unnest(ARRAY['beans', 'machines', 'brews', 'recipes']) AS key
$$;

-- A trigger sees the exact row being replaced, in the same transaction, and
-- costs the save no extra round trip.
CREATE FUNCTION backup_overwritten_snapshot() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path FROM CURRENT AS $$
DECLARE
    before_rows BIGINT := snapshot_row_count(OLD."snapshot");
    after_rows BIGINT := snapshot_row_count(NEW."snapshot");
    now_utc TIMESTAMP(3) := statement_timestamp() AT TIME ZONE 'UTC';
    kind TEXT;
BEGIN
    IF before_rows = 0 THEN
        RETURN NULL;
    ELSIF after_rows = 0 OR (after_rows * 2 <= before_rows AND before_rows - after_rows >= 5) THEN
        kind := 'loss';
    ELSIF NOT EXISTS (SELECT FROM "SnapshotBackup" WHERE "userId" = OLD."id"
                      AND "createdAt" > now_utc - INTERVAL '24 hours') THEN
        kind := 'daily';
    ELSE
        RETURN NULL;
    END IF;

    INSERT INTO "SnapshotBackup" ("userId", "snapshotVersion", "snapshot", "reason", "createdAt")
    VALUES (OLD."id", OLD."snapshotVersion", OLD."snapshot", kind, now_utc);

    -- Five daily copies and five others, so neither kind evicts the other.
    DELETE FROM "SnapshotBackup" WHERE "id" IN (
        SELECT "id" FROM "SnapshotBackup"
        WHERE "userId" = OLD."id" AND ("reason" = 'daily') = (kind = 'daily')
        ORDER BY "id" DESC OFFSET 5
    );
    RETURN NULL;
END $$;

CREATE TRIGGER backup_overwritten_snapshot
    AFTER UPDATE OF "snapshot" ON "User"
    FOR EACH ROW WHEN (OLD."snapshot" IS NOT NULL AND OLD."snapshotVersion" <> NEW."snapshotVersion")
    EXECUTE FUNCTION backup_overwritten_snapshot();
