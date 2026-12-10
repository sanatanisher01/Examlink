ALTER TABLE attempts ADD COLUMN phoneConnectedAt INTEGER;
--> statement-breakpoint
ALTER TABLE attempts ADD COLUMN phoneLostAt INTEGER;
--> statement-breakpoint
ALTER TABLE attempts ADD COLUMN terminationReason TEXT;
--> statement-breakpoint
ALTER TABLE attempts ADD COLUMN terminationAt INTEGER;
--> statement-breakpoint
ALTER TABLE attempts ADD COLUMN hostSubmissionId TEXT;
--> statement-breakpoint
UPDATE attempts SET phoneConnectedAt=lastSeen WHERE companion IS NOT NULL AND ready=1;
--> statement-breakpoint
UPDATE attempts SET phoneLostAt=permissionAt,terminationReason=permissionFlag,terminationAt=permissionAt WHERE permissionFlag IS NOT NULL AND state IN ('submission_required','submitted');
--> statement-breakpoint
CREATE INDEX strict_active_attempts ON attempts(partnerId,lastSeen) WHERE policy='android_required' AND state='in_progress';
--> statement-breakpoint
CREATE INDEX outstanding_phone_submissions ON attempts(partnerId,terminationAt,publicId) WHERE state='submission_required';
--> statement-breakpoint
CREATE TABLE browser_chatgpt_events (
  attempt TEXT NOT NULL REFERENCES attempts(token) ON DELETE CASCADE,
  eventId TEXT NOT NULL,
  openedAt INTEGER NOT NULL,
  PRIMARY KEY(attempt,eventId)
);
--> statement-breakpoint
CREATE TABLE portal_sessions (
  token TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  expiresAt INTEGER NOT NULL
);
