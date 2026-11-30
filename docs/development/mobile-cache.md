# Mobile query and session lifecycle

This reliability slice supports the cached-reading and account-isolation
requirements in ToR sections 10 and 19. PostgreSQL remains authoritative; writes
require a successful CampusFlow API response.

SQLite loads alongside each account-scoped TanStack Query request. Saved data is
a fallback while the server is pending or unavailable. A slow disk read cannot
replace a fresh response or hide a refresh error. Disposable cache failures do
not fail otherwise successful server reads. Cache and server records are checked
against shared response schemas; corrupt JSON or invalid cached shapes are treated
as missing data. No cached data means an unavailable query remains unavailable
rather than becoming a confirmed empty result.

The tab navigator mounts its routes per authenticated session. Switching accounts,
signing out or starting a new login discards retained task/goal/reminder editors,
delete confirmations, check-in drafts and action errors. Ordinary rerenders in
the same session preserve drafts. Late callbacks from discarded routes cannot
change the next session's controls. `tab-session.test.tsx` exercises actual
screen forms under a mocked navigator. The
[native lifecycle report](../requirements/android-native-lifecycle-2026-10-04.md)
also verifies an invalid session dismisses an open task modal and the next account
opens a blank editor. This complements account-scoped query/storage cleanup and API
ownership checks.

Query requests consume TanStack Query's abort signal. Mutations capture the
session at invocation, cancel older account reads, verify the same session before
submitting, and invalidate only that account after success. A late response from
a previous account cannot refresh or sign out the new account. There is no
optimistic offline save or write outbox.

Sign-out hides the session and clears the shared in-memory query/mutation client
immediately. SecureStore, the account's SQLite rows, and local reminders are
cleared before a later sign-in can finish. Account cache writes are serialized
with clearing so an already-started save cannot recreate cleared rows. Server
logout is best effort with a five-second timeout; local logout does not await
network availability. Offline logout cannot guarantee immediate server token
revocation. Startup validates stored session data and prevents delayed restoration
from replacing a more recent login.

## Evidence and remaining gates

`queries.test.tsx`, `session.test.ts`, and `cache.test.ts` cover cached loading,
offline errors, late disk/server responses, cache failure/corruption, cancellation
before writes, account transitions, stale authorization failures, and logout races.
Run `npm run check` and the mobile web export, plus the
[Android preview acceptance](../requirements/android-preview.md).

Today responses are keyed by their requested date. Recurring-task completion
and undo, goal completion/skipping, and write failure controls are covered by the
[Today actions slice](mobile-today.md), which also handles account-local midnight
rollover and refreshing on app resume. The account's validated `/snapshot` is also
saved in SQLite and refreshed alongside Today, on resume, and after successful
writes. New offline dates within its inclusive persisted coverage are composed
with shared domain rules. Snapshot age and provider freshness remain visible;
missing, corrupt, foreign-account, wrong-timezone, or uncovered data cannot confirm
an empty plan. A fresh Today response wins over late disk data; cached fallbacks
use the newer capture time. Reminder preferences/rescheduling are covered by
[the reminder slice](mobile-reminders.md). iOS acceptance remains outstanding.

Canvas freshness is reevaluated when composing an offline plan, after choosing
between a Today response and a snapshot, and when returning the shared planning
snapshot used by Planner, Coursework and day/weekly reviews. A cached `available` source becomes
`stale` at 90 elapsed minutes since its last successful sync (a success up to two
minutes ahead of the device clock still counts as fresh); device time never
upgrades `stale`, `unavailable`, or `notConnected`. The saved capture timestamp,
source coverage, and plan records stay intact. The rule runs on read, rerender
and app resume, without a dedicated foreground timer. `offline-today.test.ts`,
`today-clock.test.tsx`, `planning-snapshot.test.tsx`, and `today.test.tsx` cover
cached age, final response selection without a snapshot, shared planning reads
and offline resume, and the visible stale notice (#189).
