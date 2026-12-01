-- Range reads need an end bound in SQL (#185). Derive it from the stored timing:
-- a timed event ends at endsAt (its start when it has none); an all-day event at
-- its exclusive end date read as UTC midnight, matching how sortAt reads startDate.
ALTER TABLE "Event" ADD COLUMN "endAt" TIMESTAMP(3);
UPDATE "Event" SET "endAt" = CASE
  WHEN "timing"->>'kind' = 'timed'
    THEN (COALESCE("timing"->>'endsAt', "timing"->>'startsAt')::timestamptz AT TIME ZONE 'UTC')
  ELSE ("timing"->>'endDateExclusive')::date::timestamp
END;
ALTER TABLE "Event" ALTER COLUMN "endAt" SET NOT NULL;
CREATE INDEX "Event_endAt_idx" ON "Event"("endAt");
