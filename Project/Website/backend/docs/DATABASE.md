# SAMADHAN X — PostgreSQL Database Guide

## Overview

SAMADHAN X uses PostgreSQL with the `pg` connection pool (`src/db/pool.js`) and versioned SQL migrations (`src/db/migrations/`).

## Schema Entities

- `users` — Application user accounts, Firebase UID mapping, and backend-controlled roles (`student`, `invigilator`, `admin`).
- `examination_centers` — Examination venues and expected capacity.
- `seats` — Individual seats per center (`UNIQUE (center_id, seat_number)`).
- `examinations` — Exam definitions, schedule, duration, and lifecycle status.
- `questions` — Exam questions including `correct_answer` (excluded from public/student queries).
- `examination_sessions` — Active or scheduled exam sessions.
- `student_attempts` — Individual student exam attempts and timer tracking.
- `answers` — Idempotent answer storage (`UNIQUE (attempt_id, question_id)`).
- `center_students` — Live registered/admitted students per center, status, and face descriptor.
- `proctoring_incidents` — Persisted proctoring alerts with severity and review status.
- `audit_logs` — Immutable trail of administrative and system actions.
- `platform_state` — Key/value runtime state (`active_center_id`, `exam_state`) persisted across restarts.
- `schema_migrations` — Tracks applied SQL migration versions.

## Setup & Commands

1. Create the PostgreSQL database (example):
   ```bash
   createdb -U postgres samadhan_x
   ```
2. Configure `Project/Website/backend/.env` (copy from `.env.example`) with your PostgreSQL credentials.
3. Run migrations:
   ```bash
   npm run db:migrate
   ```
4. Seed local development data:
   ```bash
   npm run db:seed
   ```

## Backup & Recovery

### Creating a Backup (`pg_dump`)
Create a compressed custom-format backup:
```bash
pg_dump -U postgres -h 127.0.0.1 -F c -b -v -f samadhan_x_backup_$(date +%Y%m%d).dump samadhan_x
```

### Restoring from a Backup (`pg_restore`)
Restore into a target database:
```bash
createdb -U postgres -h 127.0.0.1 samadhan_x_restored
pg_restore -U postgres -h 127.0.0.1 -d samadhan_x_restored -v samadhan_x_backup_YYYYMMDD.dump
```

For plain SQL dumps:
```bash
pg_dump -U postgres -h 127.0.0.1 samadhan_x > backup.sql
psql -U postgres -h 127.0.0.1 -d samadhan_x < backup.sql
```
