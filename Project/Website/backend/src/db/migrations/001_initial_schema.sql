-- SAMADHAN X Initial PostgreSQL Schema (Phase 2)

CREATE TABLE IF NOT EXISTS schema_migrations (
  version VARCHAR(255) PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 1. Users
CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  firebase_uid VARCHAR(128) UNIQUE,
  name VARCHAR(150) NOT NULL,
  email VARCHAR(255) NOT NULL UNIQUE,
  role VARCHAR(32) NOT NULL DEFAULT 'student' CHECK (role IN ('student', 'invigilator', 'admin')),
  status VARCHAR(32) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'inactive')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_users_email ON users (email);
CREATE INDEX IF NOT EXISTS idx_users_role ON users (role);

-- 2. Examination Centers
CREATE TABLE IF NOT EXISTS examination_centers (
  id SERIAL PRIMARY KEY,
  name VARCHAR(200) NOT NULL,
  location VARCHAR(200) NOT NULL,
  expected_count INTEGER NOT NULL DEFAULT 0 CHECK (expected_count >= 0),
  status VARCHAR(32) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. Seats
CREATE TABLE IF NOT EXISTS seats (
  id SERIAL PRIMARY KEY,
  center_id INTEGER NOT NULL REFERENCES examination_centers(id) ON DELETE CASCADE,
  seat_number VARCHAR(50) NOT NULL,
  status VARCHAR(32) NOT NULL DEFAULT 'available' CHECK (status IN ('available', 'occupied', 'maintenance')),
  UNIQUE (center_id, seat_number)
);

CREATE INDEX IF NOT EXISTS idx_seats_center_id ON seats (center_id);

-- 4. Examinations
CREATE TABLE IF NOT EXISTS examinations (
  id SERIAL PRIMARY KEY,
  title VARCHAR(255) NOT NULL,
  description TEXT,
  start_time TIMESTAMPTZ,
  end_time TIMESTAMPTZ,
  duration_minutes INTEGER NOT NULL DEFAULT 180 CHECK (duration_minutes > 0),
  status VARCHAR(32) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'scheduled', 'active', 'completed', 'archived')),
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_examinations_status ON examinations (status);

-- 5. Questions (correct_answer must never be exposed to students before submission)
CREATE TABLE IF NOT EXISTS questions (
  id SERIAL PRIMARY KEY,
  examination_id INTEGER NOT NULL REFERENCES examinations(id) ON DELETE CASCADE,
  question_text TEXT NOT NULL,
  question_type VARCHAR(32) NOT NULL DEFAULT 'mcq' CHECK (question_type IN ('mcq', 'descriptive', 'boolean')),
  marks INTEGER NOT NULL DEFAULT 4 CHECK (marks >= 0),
  options JSONB NOT NULL DEFAULT '[]'::jsonb,
  correct_answer TEXT NOT NULL,
  order_index INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_questions_exam_id ON questions (examination_id, order_index);

-- 6. Examination Sessions
CREATE TABLE IF NOT EXISTS examination_sessions (
  id SERIAL PRIMARY KEY,
  examination_id INTEGER REFERENCES examinations(id) ON DELETE CASCADE,
  status VARCHAR(32) NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'active', 'paused', 'completed')),
  paper_text TEXT,
  started_at TIMESTAMPTZ,
  ended_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 7. Student Attempts
CREATE TABLE IF NOT EXISTS student_attempts (
  id SERIAL PRIMARY KEY,
  examination_id INTEGER NOT NULL REFERENCES examinations(id) ON DELETE CASCADE,
  student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_id INTEGER REFERENCES examination_sessions(id) ON DELETE SET NULL,
  status VARCHAR(32) NOT NULL DEFAULT 'in_progress' CHECK (status IN ('not_started', 'in_progress', 'submitted', 'terminated')),
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  submitted_at TIMESTAMPTZ,
  remaining_time INTEGER CHECK (remaining_time >= 0)
);

CREATE INDEX IF NOT EXISTS idx_attempts_exam_student ON student_attempts (examination_id, student_id);

-- 8. Answers
CREATE TABLE IF NOT EXISTS answers (
  id SERIAL PRIMARY KEY,
  attempt_id INTEGER NOT NULL REFERENCES student_attempts(id) ON DELETE CASCADE,
  question_id INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  answer_data JSONB NOT NULL,
  saved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (attempt_id, question_id)
);

-- 9. Registered / Admitted Students per Center (supports current live invigilation workflow)
CREATE TABLE IF NOT EXISTS center_students (
  id SERIAL PRIMARY KEY,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  center_id INTEGER NOT NULL REFERENCES examination_centers(id) ON DELETE CASCADE,
  name VARCHAR(150) NOT NULL,
  roll VARCHAR(64) NOT NULL UNIQUE,
  seat VARCHAR(50) NOT NULL,
  status VARCHAR(32) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'verified', 'flagged')),
  match_score INTEGER CHECK (match_score >= 0 AND match_score <= 100),
  reference_descriptor JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_center_students_center_id ON center_students (center_id);
CREATE INDEX IF NOT EXISTS idx_center_students_roll ON center_students (roll);

-- 10. Proctoring Incidents
CREATE TABLE IF NOT EXISTS proctoring_incidents (
  id SERIAL PRIMARY KEY,
  attempt_id INTEGER REFERENCES student_attempts(id) ON DELETE SET NULL,
  center_student_id INTEGER REFERENCES center_students(id) ON DELETE SET NULL,
  student_name VARCHAR(150) NOT NULL,
  roll_number VARCHAR(64) NOT NULL DEFAULT 'Unassigned',
  incident_type VARCHAR(64) NOT NULL DEFAULT 'general_violation',
  severity VARCHAR(16) NOT NULL DEFAULT 'medium' CHECK (severity IN ('low', 'medium', 'high', 'critical')),
  description TEXT NOT NULL,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  review_status VARCHAR(32) NOT NULL DEFAULT 'pending' CHECK (review_status IN ('pending', 'reviewed', 'dismissed', 'confirmed')),
  reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  resolution_notes TEXT
);

CREATE INDEX IF NOT EXISTS idx_incidents_attempt_id ON proctoring_incidents (attempt_id);
CREATE INDEX IF NOT EXISTS idx_incidents_occurred_at ON proctoring_incidents (occurred_at DESC);

-- 11. Audit Logs
CREATE TABLE IF NOT EXISTS audit_logs (
  id SERIAL PRIMARY KEY,
  actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  action VARCHAR(100) NOT NULL,
  resource_type VARCHAR(64) NOT NULL,
  resource_id VARCHAR(64),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_actor ON audit_logs (actor_id, created_at DESC);

-- 12. Platform Runtime State (persists active center & broadcast state across restarts)
CREATE TABLE IF NOT EXISTS platform_state (
  key VARCHAR(64) PRIMARY KEY,
  value JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
