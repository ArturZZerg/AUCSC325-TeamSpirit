# Changelog

## Unreleased

- Canvas sync (#193): when Canvas was read but saving failed, the attempt is now
  recorded, so the background sync stops refetching that account every 5
  minutes, and a manual sync answers with a readable error instead of a server
  error. Syncs write only new or changed coursework, which keeps large accounts
  within the save time limit. The background sync handles four accounts at a
  time, up to 120 per 5-minute pass, instead of 20 one after another.

- Event reads (#185): GET /events with a date range, GET /today and GET
  /snapshot now ask the database only for events near the requested days instead
  of loading every campus event (about 5,900) and filtering in memory. A new
  stored end time keeps multi-day events that started earlier. The snapshot's
  events now cover only its eight days, as its coverage already said.

- Goals (#247, ADR 030): resuming a goal now remembers the pause. Paused days
  stay neutral in the streak and the 7-day strip after resume instead of
  turning into missed days. Goals carry their ended pauses (`pauses`), which
  are included in the offline snapshot and the account export. Each goal keeps
  its 50 most recent pauses.

- Reminders (#249): the app schedules at most the 60 soonest device
  notifications. iOS silently dropped anything past 64, and some Android
  phones failed the whole update past about 500 alarms. Later reminders are
  scheduled automatically once earlier ones have fired.

- Goals (#246): while a goal is paused, days from the pause on show as paused
  instead of missed, and the streak no longer drops to zero. A weekly target
  that misses its target in a week overlapping the pause is neutral. After
  resuming, the pause is not remembered yet (#247).

- Gym (#244): an openGym backup import now respects the 500-exercise and
  50-program limits. An import that would go over is refused before anything
  is written, and the message says how many exercises it would add.

- Account limits (#241, #242): creating tasks (10,000), goals (100), classes
  (100), active study plans (100) and manual coursework (2,000) now stops at a
  per-account cap with a clear message, so list and Today reads stay bounded.
  Custom foods (300) and gym programs/exercises (50/500) already had caps, but
  concurrent creates could slip past them; every capped create now counts under
  a self-conflicting account lock. A retried task save still replays at the cap.

- Sign-in privacy (#194): with verified registration, signing up with an
  email that already has an account returns the same "check your email"
  response as a new signup, without creating, changing or mailing anything.
  Open (preview) registration still answers 409.

- App updates: the Linux deploy and a Windows checkout now compute the same
  native fingerprint, so `server-deploy.sh` publishes over-the-air updates
  again (they had been skipped since October). `publish-update.mjs` and
  `build-android.mjs` rebuild the shared packages first; a stale `dist/` had
  produced an update that crashed on launch and was silently rolled back.
  Android's bottom tab bar is visible again after the redesign collapsed it.

- Gym: a workout left untouched for 30 minutes finishes on its own. Ticked
  sets are saved with the last logged change as the end time, so the forgotten
  idle time is not counted; a workout with no ticked sets is dropped. A save
  that fails keeps the workout on the device for a manual Finish.

- Settings → Active sessions lists where the account is signed in (start and
  expiry only; tokens never leave the API). Revoke one device, or sign out
  everywhere after a confirmation. New `GET /auth/sessions`,
  `DELETE /auth/sessions/:id` (404 for a session that is not yours or no
  longer active) and `POST /auth/sessions/revoke-all`.

- Task templates (ADR 027): save a reusable title, description, estimate and
  up to 30 steps from Tasks → Add template, then use, edit, duplicate or delete
  it under View templates. Using a template opens the task editor prefilled for
  review; the new task keeps no link to the template. Task creation now accepts
  initial checklist steps, saved atomically with the task. Templates appear in
  the account export and are erased with the account. New `TaskTemplate` table
  and `/task-templates` routes.

- Today shows the steps of a one-time task under its row, so they can be ticked
  off without opening Tasks.

- Quick add repeats: `daily`, `every 2 days`, `weekly`, `every other week`,
  `every 2 weeks sat`, `every mon wed` and `every weekday` make the task repeat.
  A weekday repeat without a date starts on the next matching day. On their own,
  "daily", "weekly" and "weekdays" only count as repeats after the title (at the
  end or before a time), so "Weekly report" stays a title.

- Quick add fixes: `midnight` means the end of the named day (23:59), not its
  start; short weekday words such as "sat" or "sun" are dates only after
  on/next/due/by/before, at the end, or before a time, so "Study for SAT" and
  "Buy sun screen" stay plain titles.

- Fixed: a repeating task whose deadline falls after its scheduled day now
  stays on Today on the deadline day until completed, and appears once.

- Fixed: after changing the body-weight unit, the weight field's placeholder
  shows the new unit.

- Fixed: retried food-log saves are serialized so a retry cannot double-log.

- ci: `scripts/ci-local.sh <pr-number>` runs the `ci.yml` steps in Docker
  against a PR's merge ref and posts the `local-verify` status required on
  `main` while GitHub Actions is unavailable.

- More campus events (ADR 026): the Augustana Campus Events calendar (the one
  behind MyUAlberta) and Career Services now appear on Campus. Monthly and yearly
  events are supported for these feeds. A listing that Campus Events repeats from
  a more specific calendar shows once.

- Accessibility: colours meet WCAG AA contrast in light and dark mode (dark mode
  now uses dark text on accents), editors open without sliding when Reduce
  Motion or Remove animations is on, small controls reach 44-point touch
  targets, fixed-size number circles keep their shape at large text sizes, and a
  Help article explains the support. Tests check contrast for every colour pair
  and that every control has a role and a spoken name.

- More Canvas imports (ADR 025): to-dos from the Canvas planner (pages,
  ungraded discussions and the student's own notes) as "Other work", course
  calendar events as private events on Campus and Today, and removal of
  assignments and to-dos deleted in Canvas, with their reminders, once a course
  or the planner was read in full.

- Canvas grades and assessment groups (ADR 024): Canvas sync imports assignment
  groups, points and scores into each course's grade outline. Students can
  group their own assessments ("Quizzes 20%" or by points), change any weight,
  including Canvas ones, and reset Canvas weights. The current grade matches
  Canvas's group-by-group calculation. New `Course.assessmentGroups` column.

- Grade what-if calculator: on a course, try scores for ungraded assessments to
  see the grade so far, what's still needed for the target, or the projected
  final grade. Nothing is saved; `whatIfSummary` in the domain package.

- Canvas tokens: a "Before you connect" disclaimer with a required
  acknowledgement on Settings → Canvas, and a privacy policy update (effective
  27 October 2026) covering what a Canvas connection stores and imports, how the
  token is protected, and how disconnecting and backups treat it.

- Nutrition (ADR 023): food diary with a textured plate view of carbs, protein,
  fiber and fat, Mifflin–St Jeor goals, USDA food search with usual foods first,
  quick add and repeat-yesterday, and the Augustana dining-hall menu with
  per-serving estimates, ½–3 servings and extra protein (Augustana students only,
  switchable). New NutritionProfile, UserFood, FoodLogEntry and DiningMenuDay tables.

- Gym v2 (ADR 022): own programs with an editor (or customize any built-in
  program), an 873-exercise public-domain library with photos and instructions,
  swap/add exercises mid-workout, optional RIR per set, body weight entries, and
  an idempotent openGym backup import (programs, exercises, workouts, weights).

- Self-hosted app updates (ADR 021): installed Android apps download new
  JavaScript from the owner's server on launch, overnight or from Settings → App
  updates, and are offered a new APK when native code changes. Adds
  `expo-updates`, `expo-background-task` and `expo-task-manager`.

- Gym tab (ADR 020): eleven programs by level and emphasis, a workout logger
  with prefilled targets, rest timer and double-progression advice, weekly goal
  and streak, personal bests and history. New `GymEnrollment`/`Workout` tables.

- Privacy policy, terms of use and support pages at
  `/campusflow/legal/`, linked from Help and the sign-up form.

- Timetable import: choose an `.ics` export, preview the detected weekly
  classes (duplicates unselected), and add the ones you keep. Uses the campus
  ICS reader in a new partial mode; adds `expo-document-picker` 55.0.17.

- Web app hosted at `https://workout.vakula-dev.com/campusflow/`, built by
  `scripts/build-hosted-web.mjs` and released atomically by `deploy.sh`.
- Signup open without email verification in production behind
  `ALLOW_UNVERIFIED_SIGNUP=true` (ADR 018); the sign-up screen says reset by
  email is unavailable.

- api/ops: synthetic demo account (`demo@example.com`) seeded through the public
  API with courses, grades, classes, coursework, a study plan, tasks, routines,
  journal entries and a saved campus event, reset nightly.

- ops: API deployed to the owner's server with `deploy.sh`, daily read-back-checked
  backups (`backup.sh`, restore rehearsed once) and a 5-minute readiness watchdog
  (`healthcheck.sh`).

- docs: production audit (`STATE`, `PRODUCT`, `COMPETITORS`, `APIS`, `ROADMAP`,
  `QUESTIONS`) and ADR 017 for owner-authorized deployment.

Earlier history: see merged pull requests and
[the MVP roadmap](development/mvp-roadmap.md).
