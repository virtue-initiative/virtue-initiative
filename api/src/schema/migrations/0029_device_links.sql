-- api/SPEC.md API-079: a device waiting to be signed in from a browser. `device_id` is the device
-- it registered (API-035), set before that device exists, so it has no foreign key. The hourly
-- retention job deletes expired rows.
CREATE TABLE device_links (
  id BLOB PRIMARY KEY,
  device_code_hash TEXT UNIQUE NOT NULL,
  user_code TEXT UNIQUE NOT NULL,
  device_name TEXT NOT NULL,
  platform TEXT NOT NULL,
  approved_by BLOB,
  device_id BLOB,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (approved_by) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX idx_device_links_expires_at ON device_links(expires_at);
CREATE INDEX idx_device_links_approved_by ON device_links(approved_by);
