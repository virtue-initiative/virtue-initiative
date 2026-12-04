-- api/SPEC.md API-016: end the web sessions of every account with no X-Wing key, so that
-- the user logs in again and gets one. Run this statement once more after the release has
-- deployed, for sessions that pages still running the old code created. Device sessions
-- are in their own table and stay.
DELETE FROM user_sessions WHERE user_id IN (SELECT id FROM users WHERE xwing_pub_key IS NULL);
