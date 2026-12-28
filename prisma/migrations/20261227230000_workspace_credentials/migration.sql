-- Retain historical hashes. New workspaces authenticate only via sessions and sync codes.
ALTER TABLE "User" ALTER COLUMN "password" DROP NOT NULL;
