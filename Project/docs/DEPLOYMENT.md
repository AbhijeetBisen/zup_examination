# SAMADHAN X — Deployment, Operations & Rollback Guide

## 1. Local Development with Docker Compose

1. Ensure Docker Desktop is running.
2. From `Project/`:
   ```bash
   docker compose up --build
   ```
3. Run database migrations and seed data:
   ```bash
   docker compose exec backend npm run db:migrate
   docker compose exec backend npm run db:seed
   ```
4. Services:
   - Frontend: `http://localhost:3000`
   - Backend API: `http://localhost:5000`
   - Health Check: `GET http://localhost:5000/api/health`

## 2. Production Deployment Checklist

- **HTTPS**: Terminate TLS at your reverse proxy / load balancer (Nginx, Caddy, Cloudflare) in front of both frontend and backend.
- **Secrets**:
  - Set `NODE_ENV=production`.
  - Generate a strong random `JWT_SECRET` (at least 32 bytes).
  - Never commit `.env` files. Rotate any previously exposed demo credentials.
- **Least-Privilege Database User**:
  - Create a dedicated PostgreSQL role for the application (`GRANT SELECT, INSERT, UPDATE, DELETE` on application tables) rather than using the `postgres` superuser in production.
- **CORS**: Set `CORS_ORIGINS` to your exact production frontend origin(s).

## 3. Database Backup & Restoration

- **Backup**:
  ```bash
  pg_dump -U <db_user> -h <host> -F c -b -v -f samadhan_x_$(date +%Y%m%d).dump samadhan_x
  ```
- **Restore**:
  ```bash
  pg_restore -U <db_user> -h <host> -d samadhan_x -c -v samadhan_x_YYYYMMDD.dump
  ```

## 4. Rollback Procedure

1. Stop the new backend/frontend containers or processes.
2. Restore the previous container image tag or git commit (`git checkout <previous-tag>`).
3. If a database migration must be reverted, restore from the pre-deployment `pg_dump` backup.
4. Verify `GET /api/health` returns `{"status":"ok","database":"connected"}`.

## 5. Packaging the Electron Secure Browser

From `Project/browser`:
```bash
npm install
APP_URL=https://your-production-domain.com BACKEND_URL=https://api.your-production-domain.com npm run dist
```
Outputs Windows NSIS installer and portable `.exe` in `Project/browser/dist/`.
