# U-track

A uni assignment tracker that runs as an installable web app (PWA) on phone and laptop.
No account, no server: everything is stored on your device (IndexedDB).

**Open it:** https://aadhikr.github.io/U-track/

## Sections
- **Home**: term progress, what's due this week, overdue work, next deadlines and a card per subject.
- **Assignments**: filter by subject, to do / done, sort by due date, priority or subject. Each assignment has
  status, due date and time, days left, priority (High red, Medium yellow, Low green), type, total marks, your score,
  weighting, where to submit, link and notes. Status, type and "where" lists take new options from the dropdown
  ("+ Add new…") or Settings. Each subject has its own colour and a final grade.
- **Calendar**: month view with deadlines in subject colours. "Add to my calendar" exports an `.ics` file with alarms.
- **Mark calculator**: pulls weightings and scores from your assignments, shows what you've banked and the average
  you need on the rest to hit a target (Pass, Credit, Distinction, HD or a custom %), with what-if scores.
- **Archive**: every term, its subjects, final marks, grades and WAM, with each assignment's score.

## Terms
Settings → Start a new term. The old term stays in the Archive; switch back any time.
To record earlier terms, use **Add a past term** in the Archive (or Settings), then add its subjects, final marks
and assignment scores. Terms are ordered by the month they started.

## Importing your Google Sheet
In Google Sheets: File → Download → Comma-separated values. In U-track: Settings → Import Google Sheets CSV.
Columns are matched by heading (Subject, Assignment, Status, Due Date, Priority Level, Type, Total Marks,
Weightage, Where, Notes, Link, and Score/Mark if the sheet has your marks). For an old term, use
**Import a past term** in the Archive: it goes in as a past term and doesn't change your current one. A shared weighting like `40% (3.1 - 3.3)` is split between those parts in proportion to their marks
(and evenly if marks are missing); shared total marks like `70 (3.1 - 3.2)` are split too. A "Grades:" block under
the table (`BCM 110 | 81/D`) sets each subject's final mark and grade. Importing the same sheet again updates it.
Delete a term from the Archive with **Delete term**.

## Reminders
Pick when to be reminded (1 week to 1 hour before) from the bell on Home. App notifications show while U-track is
open or running in the background. For reminders that always arrive, use **Add to my calendar**: the exported
events carry the same alarms, and your phone's or laptop's calendar delivers them.
On iPhone, notifications need U-track added to the Home Screen first.

## Accounts and sync (optional)
Sign in under Settings → Account to use the same data on phone and laptop. Each account sees only its own data
(`firestore.rules`). Without signing in, everything stays on the device. Edits made offline sync when you're back
online; if two devices changed the same assignment, the newer edit wins.

Setup (once, by the repo owner): create a free Firebase project, turn on Authentication → Email/Password, create a
Firestore database and publish the rules from `firestore.rules`, add a Web app and paste its config into
`js/firebase-config.js`. Add `aadhikr.github.io` under Authentication → Settings → Authorized domains.

## Backup
Removing the Home Screen app deletes its data. Settings → Save backup writes a JSON file; Restore from file merges it back.
Keep your exports out of this repo: it's public.

## Updating
Edit files, bump `CACHE` in `sw.js` and `VERSION` in `js/app.js` (same number), commit and push. Open apps reload
themselves when they next come back to the front. Test locally with `python -m http.server` in this folder.
