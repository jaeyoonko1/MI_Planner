-- Keep the default memo page and add independent, shareable page relationships.
ALTER TABLE tasks ADD COLUMN issue_uid TEXT;
ALTER TABLE tasks ADD COLUMN default_page_uid TEXT;
UPDATE tasks SET issue_uid = lower(hex(randomblob(16))) WHERE issue_uid IS NULL;
CREATE UNIQUE INDEX tasks_issue_uid ON tasks(issue_uid);
CREATE TRIGGER tasks_new_identity AFTER INSERT ON tasks WHEN NEW.issue_uid IS NULL
BEGIN
  UPDATE tasks SET issue_uid = lower(hex(randomblob(16))) WHERE id = NEW.id;
END;
CREATE TABLE issue_page_links (
  issue_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  page_uid TEXT NOT NULL,
  page_path TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  is_default INTEGER NOT NULL DEFAULT 0 CHECK(is_default IN (0,1)),
  PRIMARY KEY(issue_id, page_uid)
);
INSERT INTO issue_page_links(issue_id,page_uid,page_path,position,created_at,is_default)
SELECT id,'',page_path,0,created_at,1 FROM tasks WHERE page_path IS NOT NULL AND page_path != '';
CREATE INDEX issue_page_links_page ON issue_page_links(page_uid);
