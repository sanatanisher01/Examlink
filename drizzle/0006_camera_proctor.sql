ALTER TABLE partner_apps ADD COLUMN cameraWarningLimit INTEGER CHECK (cameraWarningLimit BETWEEN 1 AND 10);
--> statement-breakpoint
ALTER TABLE attempts ADD COLUMN cameraWarningLimit INTEGER CHECK (cameraWarningLimit BETWEEN 1 AND 10);
--> statement-breakpoint
ALTER TABLE attempts ADD COLUMN cameraLastSeen INTEGER;
--> statement-breakpoint
ALTER TABLE attempts ADD COLUMN cameraWarnings INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE attempts ADD COLUMN lastCameraWarningAt INTEGER;
--> statement-breakpoint
CREATE TABLE camera_warnings (
  attempt TEXT NOT NULL REFERENCES attempts(token) ON DELETE CASCADE,
  eventId TEXT NOT NULL,
  at INTEGER NOT NULL,
  warningNumber INTEGER NOT NULL,
  PRIMARY KEY (attempt,eventId),
  UNIQUE (attempt,warningNumber)
);
--> statement-breakpoint
DROP INDEX one_demo_student_per_seat;
--> statement-breakpoint
CREATE UNIQUE INDEX one_demo_student_per_seat ON attempts(seat) WHERE partnerId IS NULL AND state IN ('paired','in_progress','submission_required','submitted','blocked');
--> statement-breakpoint
DROP INDEX one_demo_seat_per_subject;
--> statement-breakpoint
CREATE UNIQUE INDEX one_demo_seat_per_subject ON attempts(subject) WHERE partnerId IS NULL AND subject IS NOT NULL AND state IN ('paired','in_progress','submission_required','submitted','blocked');
