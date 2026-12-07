# Backup and restore

Everything the CRM needs to recover lives in four places:

| What | Where | Back up? |
| --- | --- | --- |
| Business data (all organisations) | PostgreSQL | **Yes** – the source of truth |
| Attachments (uploaded files) | `UPLOAD_DIR` / the `uploads` volume | **Yes** |
| Encryption key for integration credentials | `ENCRYPTION_KEY` (environment) | **Yes – separately and securely** (password manager / secret store), never next to the database dump |
| Queued and scheduled jobs | Redis (AOF persistence) | Optional – see below |

`AUTH_SECRET` should also be kept in your secret store; if it is lost, everyone simply signs in again.

## PostgreSQL

Daily logical backups (keep at least 14 days, store copies off-host):

```bash
# Docker Compose stack
docker compose --env-file .env.production exec -T postgres \
  pg_dump -U crm -d crm --format=custom --no-owner > backups/crm-$(date +%F).dump

# Plain PostgreSQL
pg_dump "$DATABASE_URL" --format=custom --no-owner --file backups/crm-$(date +%F).dump
```

For point-in-time recovery use your platform's continuous archiving (managed PostgreSQL PITR, or
WAL archiving with pgBackRest / WAL-G).

## Attachments

```bash
docker run --rm -v crm_uploads:/data -v "$PWD/backups":/backup alpine \
  tar czf /backup/uploads-$(date +%F).tar.gz -C /data .
```

(Replace `crm_uploads` with the volume name shown by `docker volume ls`.) Take the file backup at
about the same time as the database dump so references match.

## Redis

Redis holds BullMQ queues: pending messages, delayed workflow steps, scheduled campaigns and
reminders. The bundled service uses append-only persistence (`appendonly yes`), so a restart keeps
them. You normally do **not** need to restore Redis from backup: after a database restore the worker
re-creates its schedulers on start, a maintenance job re-dispatches unprocessed domain events every
30 seconds, and every 10 minutes another re-queues overdue work whose job is missing: delayed
workflow steps, queued or scheduled outbound messages, and drip-campaign steps (all are idempotent
or status-guarded, so nothing is sent twice). Failed steps can be retried from
**Automations → Executions**.
If you want an exact copy, back up `/data/appendonlydir` from the Redis volume.

## Restore

1. Stop the application, keep the database running:
   ```bash
   docker compose --env-file .env.production stop web worker
   ```
2. Restore the database into an empty database:
   ```bash
   docker compose --env-file .env.production exec -T postgres dropdb -U crm crm
   docker compose --env-file .env.production exec -T postgres createdb -U crm crm
   docker compose --env-file .env.production exec -T postgres \
     pg_restore -U crm -d crm --no-owner < backups/crm-2026-12-07.dump
   ```
3. Restore attachments into the `uploads` volume (reverse of the tar command above).
4. Make sure `ENCRYPTION_KEY` is the key that was in use when the dump was taken (or set it as
   `ENCRYPTION_KEY_PREVIOUS` while you rotate).
5. Apply any newer migrations and start the app:
   ```bash
   docker compose --env-file .env.production up -d
   ```
6. Verify: sign in, open a lead with attachments, check **Integrations** shows connected providers
   (credentials decrypt), and `GET /api/health` returns 200.

Test a restore into a staging environment regularly – a backup is only as good as its last restore.

## Rotating the encryption key

1. Set `ENCRYPTION_KEY_PREVIOUS` to the current key and `ENCRYPTION_KEY` to a new random key.
2. Restart web and worker – existing credentials still decrypt with the previous key.
3. Re-save each connected integration (Integrations → Edit → Save and test) so it is re-encrypted
   with the new key.
4. Remove `ENCRYPTION_KEY_PREVIOUS` and restart.

## Per-organisation export and deletion

Organisation admins can download a complete JSON export (**Settings → Data & privacy**), erase a
person's data on request, or delete the organisation permanently. These are tenant-level tools and
do not replace infrastructure backups. Note that a deleted organisation remains in older backups
until those backups expire – reflect this in your retention policy.
