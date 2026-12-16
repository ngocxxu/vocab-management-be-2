-- Rename the MEMBER plan from "Member" to "Pro".
-- The WHERE clause makes this a one-time change: it only touches a row that still has the old name.
-- Price, limits and features are not changed, so admin edits to them are kept.
UPDATE "plan"
SET "name" = 'Pro', "updated_at" = CURRENT_TIMESTAMP
WHERE "role" = 'MEMBER' AND "name" = 'Member';
