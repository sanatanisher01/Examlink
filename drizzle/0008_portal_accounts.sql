CREATE TABLE portal_accounts (
  owner TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  salt TEXT NOT NULL,
  digest TEXT NOT NULL,
  createdAt INTEGER NOT NULL
);
