CREATE TABLE attempts (
  token TEXT PRIMARY KEY, pair TEXT UNIQUE NOT NULL, nonce TEXT NOT NULL,
  seat TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'awaiting', createdAt INTEGER NOT NULL,
  expiresAt INTEGER NOT NULL, student TEXT, subject TEXT, ip TEXT, checkedInAt INTEGER,
  code TEXT, codeExpires INTEGER, failures INTEGER NOT NULL DEFAULT 0,
  ticket TEXT UNIQUE, companion TEXT UNIQUE, lastSeen INTEGER, ready INTEGER NOT NULL DEFAULT 0,
  startedAt INTEGER, submittedAt INTEGER, lastHidden INTEGER NOT NULL DEFAULT 0,
  hiddenCount INTEGER NOT NULL DEFAULT 0, score INTEGER, answers TEXT
);
--> statement-breakpoint
CREATE UNIQUE INDEX one_student_per_seat ON attempts(seat) WHERE state IN ('paired','in_progress','submitted');
--> statement-breakpoint
CREATE UNIQUE INDEX one_seat_per_subject ON attempts(subject) WHERE subject IS NOT NULL AND state IN ('paired','in_progress','submitted');
--> statement-breakpoint
CREATE INDEX attempts_by_date ON attempts(createdAt);
--> statement-breakpoint
CREATE TABLE staff_sessions (token TEXT PRIMARY KEY, expiresAt INTEGER NOT NULL);
--> statement-breakpoint
CREATE TABLE limits (key TEXT PRIMARY KEY, until INTEGER NOT NULL, count INTEGER NOT NULL);
--> statement-breakpoint
CREATE TABLE chatgpt_events (
  attempt TEXT NOT NULL REFERENCES attempts(token) ON DELETE CASCADE,
  openedAt INTEGER NOT NULL,
  PRIMARY KEY (attempt, openedAt)
);
--> statement-breakpoint
CREATE INDEX events_by_date ON chatgpt_events(openedAt);
