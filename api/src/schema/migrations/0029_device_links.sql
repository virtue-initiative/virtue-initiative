-- api/SPEC.md API-079: a device waiting to be signed in from a browser. The row is deleted
-- when the device registers (API-035), and the hourly retention job deletes expired ones.
CREATE TABLE device_links (
  id BLOB PRIMARY KEY,
  device_code_hash TEXT UNIQUE NOT NULL,
  user_code TEXT UNIQUE NOT NULL,
  device_name TEXT NOT NULL,
  platform TEXT NOT NULL,
  approved_by BLOB,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (approved_by) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX idx_device_links_expires_at ON device_links(expires_at);
CREATE INDEX idx_device_links_approved_by ON device_links(approved_by);
