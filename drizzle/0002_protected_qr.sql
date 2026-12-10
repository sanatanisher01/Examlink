ALTER TABLE attempts ADD COLUMN qrDisplay TEXT NOT NULL DEFAULT 'browser';
--> statement-breakpoint
ALTER TABLE attempts ADD COLUMN viewerCredential TEXT;
--> statement-breakpoint
CREATE UNIQUE INDEX attempts_by_viewer ON attempts(viewerCredential) WHERE viewerCredential IS NOT NULL;
