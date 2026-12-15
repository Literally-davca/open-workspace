# Backups and restore

Open Workspace has two backup kinds, both under **Admin → Backups** (primary admin only):

| Kind | Contents | Use |
| --- | --- | --- |
| Database backup | All database tables as one JSON document, stored in the configured bucket. Manual or scheduled (daily/weekly/monthly, 02:00 UTC) with retention. | Routine protection, point-in-time database restore on the same installation. |
| Full workspace backup | One `.owbackup.tar.gz` archive: the database document, **every referenced stored file** (mail attachments, Drive files) and a `manifest.json` with SHA-256 checksums. Optionally password-encrypted. | Disaster recovery and moving to a fresh installation. |

The database backup alone lists object-storage keys but does not carry the objects, so it cannot restore a fresh installation by itself. The full archive can.

Both kinds include the workspace app tables (`ep_*`: Keep, Tasks, Forms, Chat, shared drives, scan results, …) in the "Workspace apps" table group.

## Full backup

**Create:** Admin → Backups → *Create and download full backup*. Set a password to encrypt the archive (AES-256-GCM, scrypt KDF); the same password is required to restore.

Treat the archive as a secret even when encrypted: the database contains password hashes, API tokens and mail content. Store it outside the server.

Limits: the archive is assembled in memory and capped at 512 MB; restoring through the admin UI is capped by the 100 MB upload limit. Larger workspaces should back up object storage separately (bucket replication/versioning) and use database backups.

If referenced files are missing from storage, the archive is still created, the manifest lists them under `blobs.missing`, and the admin UI warns — such an archive restores with those files absent.

### What is never included

Server environment secrets are **not** in any backup: `DRIVE_ENCRYPTION_KEY`, provider/API keys, `EP_SETUP_TOKEN`, database credentials. Keep a copy of your `.env` / deployment secrets separately (password manager). After a restore, re-enter provider keys in admin settings if they were only in the environment.

### Encrypted Drive files (EPENC1)

Encrypted files are stored in the archive as ciphertext, exactly as in object storage. They only open when the target server derives the same key, i.e. `DRIVE_ENCRYPTION_KEY` (or the fallback secret it was derived from) matches the original server. The manifest carries a short fingerprint of the key — never the key itself — and the restore preview warns when it differs. To move servers: copy `DRIVE_ENCRYPTION_KEY` from the old `.env` to the new one before restoring.

## Restore

1. On the target installation, finish setup and sign in as the primary admin. Set `DRIVE_ENCRYPTION_KEY` to the original value first if the backup contains encrypted files.
2. Admin → Backups → *Restore from full backup…*, choose the archive, enter its password if it has one.
3. The preview verifies the manifest and every checksum, then shows what will be replaced (tables, rows, files), conflicts with this installation's app versions, and the encryption-key warning. Nothing is written yet.
4. Tick the confirmation and restore. Files are written first (exact bytes the database rows reference), then the database is restored; a **safety backup of the current database** is stored in the bucket before anything is replaced, and its key is shown in the result and audit log. If the database step fails, the extra files are harmless orphans and the safety backup can be restored from the backup history.
5. You may be signed out (sessions are replaced). Sign in with an account from the backup.

Database-only backups restore the same way from the backup history or by uploading the JSON document; the preview reports stored files that are missing from this installation's storage.

## Scheduling

Database backups can run automatically (Admin → Backups → Automatic backup) with retention ("delete backups older than N days"). Full archives are created on demand because they are downloaded; for unattended full backups, snapshot the bucket and the database backup together, or script the download against the admin API from cron with a primary-admin session/API credential, e.g.:

```bash
# Weekly full backup to local disk (adapt auth to your deployment)
curl -fsS -X POST https://workspace.example.com/api/backups/full \
  -H 'content-type: application/json' \
  -d '{"password":"…"}' \
  -o "open-workspace-full-$(date +%F).owbackup.tar.gz.enc"
```

Keep at least one copy off the server and test a restore on a throwaway installation after major upgrades.

## Disaster recovery checklist

1. New server: deploy the same (or newer) Open Workspace version with Docker Compose, restore `.env` secrets — especially `DRIVE_ENCRYPTION_KEY`.
2. Complete setup, sign in as primary admin, enable the modules you use.
3. Restore the full archive as above; check the preview's version conflicts and key warning.
4. Verify: sign in as a normal user, open Drive files (including an encrypted one), mail attachments, Keep/Tasks/Forms.
5. Re-check provider settings (mail sending, OIDC) and DNS if the domain moved.
