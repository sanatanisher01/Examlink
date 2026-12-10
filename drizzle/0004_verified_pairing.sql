ALTER TABLE attempts ADD COLUMN desktopOwner TEXT;
--> statement-breakpoint
ALTER TABLE attempts ADD COLUMN phoneVerificationUrl TEXT;
--> statement-breakpoint
CREATE TABLE verified_phone_challenges (
  challenge TEXT PRIMARY KEY,
  attempt TEXT NOT NULL REFERENCES attempts(token) ON DELETE CASCADE,
  returnDigest TEXT NOT NULL,
  expiresAt INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX verified_phone_challenges_expiry ON verified_phone_challenges(expiresAt);
--> statement-breakpoint
UPDATE attempts SET state='expired',phoneClaim=NULL,phoneClaimExpires=NULL,code=NULL,ticket=NULL,companion=NULL,ready=0 WHERE state IN ('awaiting','paired');
