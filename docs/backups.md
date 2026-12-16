# Backups: setup and use

A GitHub job saves the database (all app tables) and every uploaded file, encrypts them and stores them in
Cloudflare R2. The app's **Backups** page (Director only) lists them, starts one and downloads them.
Restore: the Director presses Restore on a successful backup, types RESTORE and their password. The app starts the GitHub job restore.yml (scripts/backup/restore.mjs), which (1) refuses a backup whose table layout differs from the live database, (2) saves a safety backup first, (3) empties every public table and loads the backup's rows in ONE transaction (all or nothing; queued WhatsApp messages are cancelled in the same transaction), then (4) uploads the saved files back to Supabase Storage (existing files with the same name are overwritten; extra files are left). Progress is written to  in R2, because the restore replaces the database. The workflow file must exist on the repo's default branch before GitHub will start it.

Never paste any password, key or connection string into a chat, an email or the code.

## 1. Cloudflare R2

1. R2 > Create bucket, for example `school-backups`. Leave public access off.
2. Note your Account ID (shown on the R2 overview page).
3. Create **two** API tokens, both limited to this bucket:
   - for the backup job: **Object Read & Write**
   - for the app: **Object Read only**

## 2. Backup password

Make a long random password (at least 20 characters). Keep it in two safe places outside GitHub, for
example a password manager and a sealed paper copy. **If it is lost, no backup can ever be opened.**

## 3. GitHub secrets

Repository > Settings > Secrets and variables > Actions > New repository secret:

| Secret | Value |
|---|---|
| `BACKUP_PASSPHRASE` | the backup password |
| `R2_ACCOUNT_ID`, `R2_BUCKET` | from step 1 |
| `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | the **read and write** token |
| `TEST_DATABASE_URL` | test project: Connect > **Session pooler** connection string, with the password filled in |
| `TEST_SUPABASE_URL`, `TEST_SUPABASE_SERVICE_ROLE_KEY` | test project: Settings > API |
| `PROD_DATABASE_URL`, `PROD_SUPABASE_URL`, `PROD_SUPABASE_SERVICE_ROLE_KEY` | the same for Production, when going live |

Use the **Session pooler** string: GitHub cannot reach the direct database address.
If the database password has characters such as `@ # / ?`, they must be URL-encoded in the string.

## 4. A token for "Back up now"

GitHub > Settings (your account) > Developer settings > Fine-grained tokens. Limit it to this one
repository, with **Actions: Read and write** and nothing else. Note its expiry date: when it expires,
"Back up now" stops working (the nightly run does not).

## 5. Netlify environment variables (test site first)

| Variable | Value on the test site |
|---|---|
| `BACKUP_ENV` | `test` (on the live site: `production`) |
| `BACKUP_R2_ACCOUNT_ID`, `BACKUP_R2_BUCKET` | from step 1 |
| `BACKUP_R2_ACCESS_KEY_ID`, `BACKUP_R2_SECRET_ACCESS_KEY` | the **read only** token |
| `BACKUP_GITHUB_TOKEN` | from step 4 |
| `BACKUP_GITHUB_REPO` | `owner/repository` |
| `BACKUP_GITHUB_REF` | `migration/netlify-preview` (on the live site: `Production`) |

Redeploy the site after adding them.

## 6. The `main` branch

GitHub offers "Back up now" and the nightly schedule only for workflows that exist on the default branch,
so `.github/workflows/backup.yml` and `scripts/backup/` must also be on `main`. The nightly run takes its
code from the `Production` branch, so it starts working once the backup code is on Production.

## Checking it

- Test site > Backups > **Back up now**. A row should appear within a few minutes.
- If it fails, the row shows the reason; the full log is in GitHub > Actions > Backup.
- GitHub emails the repository owner when a scheduled run fails (if notifications are on). The app also
  warns the Director on the home page when the last backup failed or is more than a day old.
- GitHub may start the nightly run some minutes late.

## Opening a downloaded backup

With Node.js installed, in the project folder (PowerShell):

```
$env:BACKUP_PASSPHRASE = Read-Host "Backup password"
node scripts/backup/open.mjs downloaded.ppbk backup.tar.gz
tar -xzf backup.tar.gz -C an-empty-folder
```

Inside are `database.dump` (PostgreSQL custom format) and `files/`. They hold salary, bank and personal
details: delete them when finished.

## Selfie photos are not backed up

The bucket `attendance-selfies` is skipped (`SKIPPED_BUCKETS` in `scripts/backup/run.mjs`) to save storage. Every backup records this as `skipped` in its manifest. A restore brings back all data and all other files, but not selfie photos; the check-in records themselves are in the database and are restored.
