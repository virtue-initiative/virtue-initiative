-- api/SPEC.md API-029, API-038: the hash server is gone. A batch no longer records the
-- hash chain's end, and a device's last sign of life is the time of its last batch,
-- which was the hash server's last_received.
-- batches.end_hash stays for now, because the running API still inserts it and
-- dropping a column breaks the code that is live when the migration runs
-- (docs/releasing.md). The new code writes an empty value there. A later
-- release drops the column.

ALTER TABLE devices ADD COLUMN last_batch_at INTEGER;
UPDATE devices
SET last_batch_at = (SELECT MAX(end_time) FROM batches WHERE batches.device_id = devices.id);
