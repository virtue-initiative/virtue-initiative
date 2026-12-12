-- api/SPEC.md API-029, API-038: the hash server is gone. A batch no longer records the
-- hash chain's end, and a device's last sign of life is the time of its last batch,
-- which was the hash server's last_received.
ALTER TABLE batches DROP COLUMN end_hash;

ALTER TABLE devices ADD COLUMN last_batch_at INTEGER;
UPDATE devices
SET last_batch_at = (SELECT MAX(end_time) FROM batches WHERE batches.device_id = devices.id);
