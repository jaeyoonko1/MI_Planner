-- Freeze eligible identities once; newly reused issue numbers cannot enter this backfill.
CREATE TABLE issue_page_legacy_backfill (
  issue_id INTEGER PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
  issue_uid TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','done','conflict'))
);
INSERT INTO issue_page_legacy_backfill(issue_id,issue_uid) SELECT id,issue_uid FROM tasks;
