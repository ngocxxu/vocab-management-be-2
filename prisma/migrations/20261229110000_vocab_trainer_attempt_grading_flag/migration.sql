-- AlterTable
ALTER TABLE "vocab_trainer_attempt" ADD COLUMN "grading_flagged_at" TIMESTAMPTZ,
ADD COLUMN "grading_flag_reason" TEXT,
ADD COLUMN "grading_flagged_by_user_id" TEXT,
ADD COLUMN "grading_admin_regraded_at" TIMESTAMPTZ;
