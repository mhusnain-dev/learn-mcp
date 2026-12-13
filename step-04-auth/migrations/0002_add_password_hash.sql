-- Add password_hash column to user table for simple auth
ALTER TABLE "user" ADD COLUMN password_hash TEXT NOT NULL DEFAULT '';

-- Update session table to use INTEGER for timestamps (already done in 0001)
-- No changes needed for session table

-- Add indexes for auth queries
CREATE INDEX IF NOT EXISTS idx_user_email ON "user"(email);
CREATE INDEX IF NOT EXISTS idx_session_user_id ON session(user_id);
CREATE INDEX IF NOT EXISTS idx_session_token ON session(token);
CREATE INDEX IF NOT EXISTS idx_session_expires ON session(expires_at);
