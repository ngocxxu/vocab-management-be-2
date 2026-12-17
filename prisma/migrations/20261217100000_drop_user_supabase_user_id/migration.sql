-- Supabase is removed. Auth0 identities (user_identity) are the only login link now.
-- The stored Supabase user ids are deleted here. Drop the unique index first, then the column.

-- DropIndex
DROP INDEX "user_supabase_user_id_key";

-- AlterTable
ALTER TABLE "user" DROP COLUMN "supabase_user_id";
