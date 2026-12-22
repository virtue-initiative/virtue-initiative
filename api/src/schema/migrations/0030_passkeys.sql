-- api/SPEC.md API-083: an account's passkeys. Each holds its own copy of the account's private
-- keys, encrypted under a key only that passkey's PRF output gives.
CREATE TABLE passkeys (
  id BLOB PRIMARY KEY,
  user_id BLOB NOT NULL,
  credential_id TEXT UNIQUE NOT NULL,
  public_key BLOB NOT NULL,
  counter INTEGER NOT NULL,
  transports TEXT,
  backed_up INTEGER NOT NULL,
  name TEXT NOT NULL,
  encrypted_priv_key BLOB NOT NULL,
  encrypted_xwing_priv_key BLOB,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX idx_passkeys_user_id ON passkeys(user_id);

-- api/SPEC.md API-084: a WebAuthn challenge, used at most once. `user_id` is the account for `add`
-- and `reauth`, and the ID reserved for the new account for `signup`, so it has no foreign key.
-- The hourly retention job deletes expired rows.
CREATE TABLE passkey_challenges (
  challenge_hash TEXT PRIMARY KEY,
  purpose TEXT NOT NULL,
  user_id BLOB,
  expires_at INTEGER NOT NULL
);

CREATE INDEX idx_passkey_challenges_expires_at ON passkey_challenges(expires_at);
