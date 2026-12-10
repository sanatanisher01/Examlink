ALTER TABLE attempts ADD COLUMN aiBrowserDomains TEXT;
--> statement-breakpoint
ALTER TABLE browser_chatgpt_events ADD COLUMN hostname TEXT;
--> statement-breakpoint
ALTER TABLE browser_chatgpt_events ADD COLUMN tool TEXT NOT NULL DEFAULT 'ChatGPT';
