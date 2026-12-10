CREATE TABLE partner_apps (
  id TEXT PRIMARY KEY, owner TEXT NOT NULL, name TEXT NOT NULL, origins TEXT NOT NULL,
  apiDigest TEXT NOT NULL UNIQUE, createdAt INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX partner_apps_by_owner ON partner_apps(owner);
--> statement-breakpoint
ALTER TABLE attempts ADD COLUMN publicId TEXT;
--> statement-breakpoint
ALTER TABLE attempts ADD COLUMN partnerId TEXT REFERENCES partner_apps(id);
--> statement-breakpoint
ALTER TABLE attempts ADD COLUMN externalAttempt TEXT;
--> statement-breakpoint
ALTER TABLE attempts ADD COLUMN externalExam TEXT;
--> statement-breakpoint
ALTER TABLE attempts ADD COLUMN externalCandidate TEXT;
--> statement-breakpoint
ALTER TABLE attempts ADD COLUMN examLabel TEXT;
--> statement-breakpoint
ALTER TABLE attempts ADD COLUMN hostOrigin TEXT;
--> statement-breakpoint
ALTER TABLE attempts ADD COLUMN policy TEXT NOT NULL DEFAULT 'check_in';
--> statement-breakpoint
ALTER TABLE attempts ADD COLUMN phoneClaim TEXT;
--> statement-breakpoint
ALTER TABLE attempts ADD COLUMN phoneClaimExpires INTEGER;
--> statement-breakpoint
ALTER TABLE attempts ADD COLUMN phonePlatform TEXT;
--> statement-breakpoint
ALTER TABLE attempts ADD COLUMN companionProtocol INTEGER NOT NULL DEFAULT 1;
--> statement-breakpoint
ALTER TABLE attempts ADD COLUMN permissionFlag TEXT;
--> statement-breakpoint
ALTER TABLE attempts ADD COLUMN permissionAt INTEGER;
--> statement-breakpoint
CREATE UNIQUE INDEX attempts_by_public_id ON attempts(publicId) WHERE publicId IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX attempts_by_partner_reference ON attempts(partnerId,externalAttempt) WHERE partnerId IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX attempts_by_phone_claim ON attempts(phoneClaim) WHERE phoneClaim IS NOT NULL;
--> statement-breakpoint
DROP INDEX one_student_per_seat;
--> statement-breakpoint
CREATE UNIQUE INDEX one_demo_student_per_seat ON attempts(seat) WHERE partnerId IS NULL AND state IN ('paired','in_progress','submission_required','submitted');
--> statement-breakpoint
DROP INDEX one_seat_per_subject;
--> statement-breakpoint
CREATE UNIQUE INDEX one_demo_seat_per_subject ON attempts(subject) WHERE partnerId IS NULL AND subject IS NOT NULL AND state IN ('paired','in_progress','submission_required','submitted');
