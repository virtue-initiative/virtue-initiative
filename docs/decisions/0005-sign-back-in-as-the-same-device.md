# 0005: A device that signs back in keeps its identity

**Status:** Accepted. Supersedes 0004.

## Context

Decision 0004 made every sign-in a new device so that a gap in monitoring would show as one
device stopping and another appearing. That cost honest users a cluttered device list, and a
second device row for the same machine. The gap is just as visible if the same device comes
back and says so.

## Decision

The core remembers its device id in a small file beside the state file, which logout and
unreadable-state recovery leave alone (CORE-035). A sign-in sends that id for the server it
belongs to. If the account owns that device, the server restores it, revokes its old sessions
and emails the owner and partners how long it was away (API-035). Any other id is ignored and
a new device is created.

## Consequences

- A person who signs out and back in, or loses their state file, keeps one entry in the device
  list. The batches of the two stretches share a device, with a gap between them.
- An install can take over a device that is still active. Two installs restored from one
  backup can take it from each other, each time sending an email. That is rare enough to accept.
- The id is not a secret. It does nothing without the account's password, and the server checks
  ownership. It does not survive an uninstall or Android's Clear data, so those still make a
  new device.
- Uninstalling is still not detected. A device that was uninstalled and never signs back in
  still just goes quiet.
