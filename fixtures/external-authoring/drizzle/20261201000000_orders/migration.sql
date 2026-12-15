CREATE TABLE student (id TEXT PRIMARY KEY NOT NULL, given TEXT NOT NULL, surname TEXT NOT NULL, email TEXT NOT NULL);
--> statement-breakpoint
CREATE TABLE sales_order (id INTEGER PRIMARY KEY, dispatch_destination TEXT(255), created_by TEXT NOT NULL, created_at REAL NOT NULL, updated_at INTEGER, _deleted INTEGER NOT NULL);
--> statement-breakpoint
CREATE TABLE outbox (body TEXT);
--> statement-breakpoint
INSERT INTO outbox (body) SELECT id FROM pf_org_unit WHERE 0;
