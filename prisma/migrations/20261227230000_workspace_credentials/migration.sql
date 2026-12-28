-- Retain historical hashes. New workspaces authenticate only via sessions and sync codes.
ALTER TABLE "User" ALTER COLUMN "password" DROP NOT NULL;

-- The server owns the snapshot. Browser roles must go through the API.
ALTER TABLE "User" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Deny browser access" ON "User";
CREATE POLICY "Deny browser access" ON "User"
    AS RESTRICTIVE FOR ALL TO anon, authenticated
    USING (false) WITH CHECK (false);
REVOKE ALL ON TABLE "User" FROM anon, authenticated;
