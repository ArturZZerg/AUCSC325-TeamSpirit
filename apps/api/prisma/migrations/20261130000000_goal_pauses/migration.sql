-- ADR 030: ended goal pauses in goal-local dates. The current pause stays Goal.pausedAt, so no backfill.
CREATE TABLE "GoalPause" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "goalId" UUID NOT NULL,
    "fromDate" TEXT NOT NULL,
    "throughDate" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GoalPause_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "GoalPause_goalId_fromDate_idx" ON "GoalPause"("goalId", "fromDate");

CREATE INDEX "GoalPause_userId_idx" ON "GoalPause"("userId");

ALTER TABLE "GoalPause" ADD CONSTRAINT "GoalPause_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "GoalPause" ADD CONSTRAINT "GoalPause_goalId_fkey" FOREIGN KEY ("goalId") REFERENCES "Goal"("id") ON DELETE CASCADE ON UPDATE CASCADE;
