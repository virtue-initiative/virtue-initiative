-- api/SPEC.md API-002: each account gets an X-Wing key pair beside the X25519 one. NULL
-- for an account that hasn't logged in since.
ALTER TABLE users ADD COLUMN xwing_pub_key BLOB;
ALTER TABLE users ADD COLUMN encrypted_xwing_priv_key BLOB;
-- api/SPEC.md API-043: which HPKE suite sealed each entry.
ALTER TABLE locked_passwords ADD COLUMN suite TEXT NOT NULL DEFAULT 'x25519';
