-- CreateTable
CREATE TABLE "ai_call_daily_rollup" (
    "day" DATE NOT NULL,
    "task" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "calls" INTEGER NOT NULL,
    "ok" INTEGER NOT NULL,
    "timeout" INTEGER NOT NULL,
    "cancelled" INTEGER NOT NULL,
    "rejected" INTEGER NOT NULL,
    "error" INTEGER NOT NULL,
    "ok_latency_avg_ms" DOUBLE PRECISION,

    CONSTRAINT "ai_call_daily_rollup_pkey" PRIMARY KEY ("day","task","provider","model")
);
