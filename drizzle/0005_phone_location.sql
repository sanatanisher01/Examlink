ALTER TABLE attempts ADD COLUMN phoneLocationStatus TEXT;
--> statement-breakpoint
ALTER TABLE attempts ADD COLUMN phoneLatitude REAL;
--> statement-breakpoint
ALTER TABLE attempts ADD COLUMN phoneLongitude REAL;
--> statement-breakpoint
ALTER TABLE attempts ADD COLUMN phoneLocationAccuracyKm INTEGER;
--> statement-breakpoint
ALTER TABLE attempts ADD COLUMN phoneLocationAt INTEGER;
--> statement-breakpoint
ALTER TABLE attempts ADD COLUMN phoneLocationSource TEXT;
