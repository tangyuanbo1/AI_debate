import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { privateDir } from './paths.js';

fs.mkdirSync(privateDir, { recursive: true, mode: 0o700 });
export const db = new DatabaseSync(path.join(privateDir, 'app.sqlite'));
db.exec(`
  PRAGMA busy_timeout = 3000;
  CREATE TABLE IF NOT EXISTS accounts (
    name TEXT PRIMARY KEY, salt TEXT NOT NULL, digest TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS usage (
    at INTEGER NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL, units INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS usage_time ON usage(at);
`);
