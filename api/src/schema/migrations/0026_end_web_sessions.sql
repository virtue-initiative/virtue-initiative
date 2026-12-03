-- api/SPEC.md API-016: end every web session once, so that each user logs in again and
-- gets an X-Wing key. Device sessions are in their own table and stay.
DELETE FROM user_sessions;
