# Project partner database rollout

The [read-only checks](partner-database-check.sql) run on the selected MySQL 8+ schema. Confirm the database name and compare the results with the target release before scheduling any changes.

## Before applying changes

- Confirm a restorable backup. Test the release on a staging copy first.
- On RDS with binary logging enabled and trusted creators disabled, resolve the [RDS trigger prerequisite](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/CHAP_Troubleshooting.html) with the database administrator before starting the optional identity migration. The trigger migration creates its table before installing triggers. A failure would leave a partial migration.
- Review accounts sharing an email or mobile number. The new login code blocks ambiguous accounts, including active ones. Confirm ownership individually before correcting any details.
- Pause all project partner writes, including admin edits, mobile registration, WhatsApp onboarding and background jobs.

## Database installation

Google links can be installed independently. Steps 2 and 3 for identity reservations are optional database-wide protection. The updated API serializes its own identity writes without the trigger table.

1. If absent, apply [Google links](../migrations/2026-12-25_partner_google.sql). The table starts empty. Verified sign-in links accounts.
2. If the identity table and all three triggers are absent, apply [identity reservations](../migrations/2026-12-25_project_partner_identity.sql) once, using a MySQL client that understands DELIMITER. Stop on any error. MySQL DDL commits independently. If any objects already exist, inspect them before continuing.
3. Repeat the read-only checks. Verify both tables and three triggers. Compare the following totals while writes remain paused.

```sql
SELECT kind, SUM(owners) AS reserved FROM projectpartner_identity GROUP BY kind;
SELECT COUNT(*) AS mobile, COUNT(NULLIF(TRIM(email), '')) AS email FROM projectpartner;
```

4. Resume writes only after reconciling reservations and checking the trigger definitions. If installation is incomplete, keep writes paused and have the database administrator reconcile or restore from the verified backup.

## Application release

The database changes alone do not enable Google authentication, independent tab challenges, or automatic trial activation. Release the matching backend and partner web app separately. Verify Google origins and the production WhatsApp callback. Use isolated staging fixtures for signup, returning-user login, duplicate rejection and trial tests. Never copy local test sign-ins, listings, or subscriptions into production.
