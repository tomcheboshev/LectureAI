# Database Backup Strategy

Status: **Documented, not yet verified against a real environment.** This document defines the procedure;
actually enabling it in the MongoDB host's dashboard and running a test restore is a deployment-time action
that requires access this session doesn't have (see "Action required" below).

## Why this exists

LectureAI stores every paying customer's account data and AI-generated study content in a single MongoDB
database (`MONGODB_URI`, default `mongodb://127.0.0.1:27017/Study`). There is currently no configured or
documented backup strategy — a bad migration, an accidental `deleteMany`, or a hosting incident has no
recovery path today. This is launch-blocking for any app handling paying customers' data, independent of
how well-tested the application code itself is.

## Recommended strategy

### If hosted on MongoDB Atlas (recommended, and assumed by this doc's specifics)

1. **Enable Continuous Cloud Backup** on the production cluster (Atlas dashboard → cluster → Backup). This
   gives point-in-time recovery, not just daily snapshots — necessary to recover to "the moment before" a
   bad write, not just "start of day."
2. **Retention window**: minimum 7 days of point-in-time recovery + 30 days of snapshots, matching the
   existing 30-day account-deletion soft-delete window (`services/auth/deletion.js`) so a restore can always
   reach back far enough to recover an account still inside its own deletion grace period.
3. **Access control**: restrict who can trigger a restore to the same people who'd have production database
   credentials in the first place — a restore is itself a destructive operation (it can overwrite current
   data) and needs the same care as any other production-write action.

### If self-hosted MongoDB

1. `mongodump`/`mongorestore` on a scheduled cron (e.g. every 6 hours), writing to a separate, access-controlled
   object storage bucket (not the same host as the database itself — a host-level incident must not take out
   the backups too).
2. Enable MongoDB replica set oplog-based point-in-time recovery if continuous protection (not just periodic
   snapshots) is needed — a single-node deployment can't do this; a 3-node replica set can.
3. Same retention-window guidance as the Atlas section above.

## The restore procedure (must be written down and tested, not assumed)

An untested backup is not a backup. Before launch:

1. Provision a throwaway/staging database instance.
2. Restore the most recent backup into it.
3. Point a local copy of the server at the restored instance (`MONGODB_URI` override) and verify:
   - `GET /api/health` reports Mongo connectivity.
   - A known test user can log in.
   - A known `StudyPackage` document's content matches what's expected.
4. Record how long the restore actually took — this is the real-world RTO (Recovery Time Objective), not a
   theoretical one, and should be documented alongside this file once measured.
5. Repeat this test periodically (e.g. quarterly), not just once before launch — backup/restore tooling and
   access can silently break over time (an expired credential, a changed bucket policy) with no signal until
   someone actually needs it.

## Action required (cannot be completed by an AI agent without account access)

- [ ] Enable Continuous Backup (or equivalent) in the actual MongoDB hosting dashboard for the production
      cluster.
- [ ] Perform one real test restore following the procedure above and record the actual RTO here.
- [ ] Confirm who has restore access and that it's the minimum necessary set of people.
