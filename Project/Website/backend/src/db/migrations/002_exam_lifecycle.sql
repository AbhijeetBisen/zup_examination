-- SAMADHAN X Phase 3: Complete Examination Lifecycle

-- Track eligible students per examination and their assigned center/seat
CREATE TABLE IF NOT EXISTS examination_enrollments (
  id SERIAL PRIMARY KEY,
  examination_id INTEGER NOT NULL REFERENCES examinations(id) ON DELETE CASCADE,
  student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  center_id INTEGER REFERENCES examination_centers(id) ON DELETE SET NULL,
  seat_id INTEGER REFERENCES seats(id) ON DELETE SET NULL,
  status VARCHAR(32) NOT NULL DEFAULT 'enrolled' CHECK (status IN ('enrolled', 'revoked')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (examination_id, student_id)
);

CREATE INDEX IF NOT EXISTS idx_enrollments_exam ON examination_enrollments (examination_id);
CREATE INDEX IF NOT EXISTS idx_enrollments_student ON examination_enrollments (student_id);

-- Track invigilator assignments to examination sessions / centers
CREATE TABLE IF NOT EXISTS invigilator_assignments (
  id SERIAL PRIMARY KEY,
  examination_id INTEGER NOT NULL REFERENCES examinations(id) ON DELETE CASCADE,
  invigilator_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  center_id INTEGER REFERENCES examination_centers(id) ON DELETE SET NULL,
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (examination_id, invigilator_id, center_id)
);

-- Extend student_attempts with server-authoritative expiration and scoring
ALTER TABLE student_attempts
  ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS score INTEGER DEFAULT 0,
  ADD COLUMN IF NOT EXISTS max_score INTEGER DEFAULT 0;

-- Prevent multiple concurrent active attempts per student per examination
CREATE UNIQUE INDEX IF NOT EXISTS idx_unique_active_attempt
  ON student_attempts (examination_id, student_id)
  WHERE status = 'in_progress';
