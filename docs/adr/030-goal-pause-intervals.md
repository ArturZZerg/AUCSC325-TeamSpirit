# ADR 030 - Remember goal pauses after resume

Status: Accepted

Date: 2026-11-30

## Context

`Goal.pausedAt` records only the current pause. Resuming clears it, so the
streak and the 7-day strip (`goalStreak`, `goalRecentDays`) count every
scheduled day of a past pause as missed (#247). #246 made the current pause
neutral; this ADR covers pauses that have ended.

## Decision

Store each ended pause as a `GoalPause` row: `goalId`, `userId`, and
goal-local calendar dates `fromDate` and `throughDate` (inclusive). Rows
cascade with their goal and their user.

- `POST /goals/:id/pause {paused:false}` on a paused goal records
  `[local(pausedAt), local(now) - 1 day]` in the goal's time zone. The resume
  day itself is active, so the student can still complete it. A goal resumed
  on the day it was paused stores nothing. A repeated resume is a no-op,
  because `pausedAt` is already null.
- The current pause stays derived from `pausedAt`. Existing data needs no
  backfill.
- A goal keeps its 50 most recent pauses (`goalPauseLimit`). Older rows are
  deleted when a new one is stored. Streaks look back 730 days, so this bounds
  storage without changing results for real use.
- Goals carry `pauses: { from, through }[]` (oldest first) in every goal
  response, in the offline snapshot and in the account export. The contract
  defaults the field to `[]`, so older app builds and cached data still parse.
- The domain treats unrecorded days inside any pause as neutral. Recorded
  completions and skips still count, as they do for the current pause.

Dates are goal-local at the time of the pause. Changing a goal's time zone
later does not rewrite them.

## Alternatives rejected

- Writing `skipped` completions for paused days on resume would invent
  history the student never recorded. It would show in history and the export,
  and it doesn't help weekly targets, where skips don't count toward the target.
- Storing instants instead of dates would push time-zone conversion into every
  reader. The streak code already works in goal-local dates.
