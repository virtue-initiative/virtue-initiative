use std::fs::File;
use std::fs::OpenOptions;
use std::path::Path;
use std::path::PathBuf;

use fs2::FileExt;
use serde::Serialize;
use serde::de::DeserializeOwned;

use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Key, Nonce};
use hkdf::Hkdf;
use rand_core::{OsRng, TryRngCore};
use sha2::Sha256;

use crate::error::CoreResult;

// CORE-034: the state file is encrypted with AES-256-GCM under a key built
// into the binary. This stops casual edits, not someone who reads the source.
const MAGIC: &[u8; 5] = b"VSTAT";
const FORMAT_VERSION: u8 = 1;
const NONCE_LEN: usize = 12;
const HEADER_LEN: usize = MAGIC.len() + 1;

// The key is never written out whole: it is derived with HKDF from the XOR of
// two blobs, so `strings` finds no 32-byte key in the binary.
const KEY_A: [u8; 32] = [
    0x11, 0xb7, 0xac, 0x24, 0x42, 0x28, 0x7e, 0x6f, 0xac, 0x76, 0x4b, 0x20, 0x93, 0xfa, 0x0e, 0x69,
    0x85, 0x69, 0x31, 0xb5, 0x38, 0x60, 0x26, 0x3a, 0xd4, 0x2b, 0xe4, 0xf8, 0x44, 0x73, 0x03, 0x96,
];
const KEY_B: [u8; 32] = [
    0xd4, 0x6e, 0x15, 0x4f, 0xed, 0x8a, 0xe4, 0x1c, 0x89, 0x65, 0x0f, 0xfc, 0xcc, 0x9d, 0xdc, 0xc0,
    0x16, 0x96, 0xbb, 0xc1, 0x72, 0xbf, 0xce, 0x51, 0xea, 0x72, 0xcd, 0xf1, 0x2c, 0xee, 0x90, 0x41,
];

fn state_key() -> [u8; 32] {
    let mut ikm = [0u8; 32];
    for (out, (a, b)) in ikm.iter_mut().zip(KEY_A.iter().zip(KEY_B.iter())) {
        *out = a ^ b;
    }
    let mut key = [0u8; 32];
    Hkdf::<Sha256>::new(None, &ikm)
        .expand(b"virtue-initiative state file v1", &mut key)
        .expect("32 bytes is a valid HKDF output length");
    key
}

fn encrypt_state_bytes(plain: &[u8]) -> CoreResult<Vec<u8>> {
    let cipher = Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(&state_key()));
    let mut nonce = [0u8; NONCE_LEN];
    OsRng
        .try_fill_bytes(&mut nonce)
        .expect("OS RNG unavailable");
    // The header is authenticated as associated data.
    let mut out = Vec::with_capacity(HEADER_LEN + NONCE_LEN + plain.len() + 16);
    out.extend_from_slice(MAGIC);
    out.push(FORMAT_VERSION);
    let header = out.clone();
    out.extend_from_slice(&nonce);
    let ct = cipher
        .encrypt(
            Nonce::from_slice(&nonce),
            Payload {
                msg: plain,
                aad: &header,
            },
        )
        .map_err(|_| std::io::Error::other("state encryption failed"))?;
    out.extend_from_slice(&ct);
    Ok(out)
}

/// Why a state file could not be turned into state.
enum Unreadable {
    Encrypted(String),
    Json(serde_json::Error),
}

impl std::fmt::Display for Unreadable {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Unreadable::Encrypted(why) => write!(f, "{why}"),
            Unreadable::Json(err) => write!(f, "{err}"),
        }
    }
}

/// Decodes a state file: the encrypted format, or the plain JSON written
/// before encryption existed (read once, then rewritten encrypted by the next
/// `store_state`).
fn decode_state<T: DeserializeOwned>(bytes: &[u8]) -> Result<T, Unreadable> {
    if !bytes.starts_with(MAGIC) {
        return serde_json::from_slice(bytes).map_err(Unreadable::Json);
    }
    if bytes.len() < HEADER_LEN + NONCE_LEN || bytes[MAGIC.len()] != FORMAT_VERSION {
        return Err(Unreadable::Encrypted("bad header or truncated file".into()));
    }
    let (header, rest) = bytes.split_at(HEADER_LEN);
    let (nonce, ct) = rest.split_at(NONCE_LEN);
    let cipher = Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(&state_key()));
    let plain = cipher
        .decrypt(
            Nonce::from_slice(nonce),
            Payload {
                msg: ct,
                aad: header,
            },
        )
        .map_err(|_| Unreadable::Encrypted("state file failed to decrypt".into()))?;
    serde_json::from_slice(&plain).map_err(Unreadable::Json)
}

/// Reads the state at `path` for a caller that will not write it back, such
/// as a status poll while the daemon is down. An unparseable file reads as the
/// default, as in [`load_state`], but is not backed up: only the daemon about
/// to overwrite it needs the copy, and a poller would make a new one on every
/// poll for as long as the file stayed broken (CORE-017).
pub fn read_state<T: Default + DeserializeOwned>(path: &Path) -> T {
    match std::fs::read(path) {
        Ok(bytes) if !bytes.is_empty() => decode_state(&bytes).unwrap_or_default(),
        _ => T::default(),
    }
}

pub fn load_state<T: Default + DeserializeOwned>(path: &Path) -> CoreResult<T> {
    if !path.exists() {
        return Ok(T::default());
    }
    let bytes = std::fs::read(path)?;
    if bytes.is_empty() {
        return Ok(T::default());
    }
    // CORE-017: a file that exists but won't parse (crash-truncated, corrupted,
    // or left behind by an incompatible build) is treated like a missing one
    // rather than a fatal error — see CORE-017 for why.
    match decode_state(&bytes) {
        Ok(state) => Ok(state),
        Err(err) => {
            tracing::error!(
                path = %path.display(),
                error = %err,
                "state file exists but failed to parse; falling back to default"
            );
            // CORE-017: preserve the broken file's bytes before they're lost to the
            // next write of default-initialized state, so the failure is diagnosable.
            match backup_unparseable_state(path, &bytes) {
                Ok(backup_path) => tracing::error!(
                    backup_path = %backup_path.display(),
                    "backed up unparseable state file for debugging"
                ),
                Err(backup_err) => tracing::error!(
                    path = %path.display(),
                    error = %backup_err,
                    "failed to back up unparseable state file"
                ),
            }
            Ok(T::default())
        }
    }
}

/// Copies an unparseable state file's original bytes to a sibling path
/// (`<name>.corrupt-<unix_ms>`) so they survive the next persisted write of
/// default-initialized state. Best-effort — see CORE-017.
fn backup_unparseable_state(path: &Path, bytes: &[u8]) -> std::io::Result<PathBuf> {
    let timestamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    let mut backup_name = path.file_name().unwrap_or_default().to_os_string();
    backup_name.push(format!(".corrupt-{timestamp}"));
    let backup_path = path.with_file_name(backup_name);
    std::fs::write(&backup_path, bytes)?;
    Ok(backup_path)
}

/// Write `state` encrypted (CORE-034), atomically via a tmp-file + rename.
pub fn store_state<T: Serialize>(path: &Path, state: &T) -> CoreResult<()> {
    let tmp = path.with_extension("tmp");
    let bytes = encrypt_state_bytes(&serde_json::to_vec(state)?)?;
    if let Err(e) = std::fs::write(&tmp, bytes) {
        let _ = std::fs::remove_file(&tmp);
        return Err(e.into());
    }
    std::fs::rename(&tmp, path)?;
    Ok(())
}

/// Holds an OS-level advisory exclusive lock on `path`'s sibling `.lock`
/// file for as long as it's alive — released automatically on drop (closing
/// the fd releases the `flock`/`LockFileEx` hold). See CORE-016: this is
/// what serializes two processes (e.g. iOS's Safari-extension daemon and the
/// app's on-demand daemon) from racing a read-modify-write of the same
/// `state_path`. Blocks until the lock is available.
pub struct StateLock {
    _file: File,
}

pub fn lock_state(path: &Path) -> CoreResult<StateLock> {
    let lock_path = path.with_extension("lock");
    let file = OpenOptions::new()
        .create(true)
        .truncate(true)
        .write(true)
        .open(&lock_path)?;
    file.lock_exclusive()?;
    Ok(StateLock { _file: file })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::Deserialize;

    #[derive(Default, Serialize, Deserialize, PartialEq, Debug)]
    struct Sample {
        value: u32,
    }

    fn temp_path(name: &str) -> std::path::PathBuf {
        std::env::temp_dir().join(format!(
            "virtue-state-test-{}-{}-{name}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ))
    }

    /// Finds the single `<name>.corrupt-*` backup file `load_state` should have
    /// written next to `path`, and removes both it and `path`.
    fn take_backup_and_cleanup(path: &Path) -> Vec<u8> {
        let dir = path.parent().unwrap();
        let prefix = format!("{}.corrupt-", path.file_name().unwrap().to_str().unwrap());
        let backups: Vec<_> = std::fs::read_dir(dir)
            .unwrap()
            .filter_map(|entry| entry.ok())
            .filter(|entry| {
                entry
                    .file_name()
                    .to_str()
                    .is_some_and(|name| name.starts_with(&prefix))
            })
            .collect();
        assert_eq!(
            backups.len(),
            1,
            "expected exactly one backup file for {}",
            path.display()
        );
        let backup_path = backups[0].path();
        let contents = std::fs::read(&backup_path).unwrap();
        let _ = std::fs::remove_file(&backup_path);
        let _ = std::fs::remove_file(path);
        contents
    }

    // CORE-017
    #[test]
    fn load_state_falls_back_to_default_when_file_is_unparseable() {
        let path = temp_path("corrupt.json");
        let original_bytes = b"{not valid json at all";
        std::fs::write(&path, original_bytes).unwrap();

        let loaded: Sample = load_state(&path).expect("must not error on unparseable state");

        assert_eq!(loaded, Sample::default());
        assert_eq!(take_backup_and_cleanup(&path), original_bytes);
    }

    // CORE-017
    #[test]
    fn load_state_falls_back_to_default_when_schema_is_incompatible() {
        let path = temp_path("incompatible.json");
        // Valid JSON, but not the shape `Sample` expects (e.g. an older/newer build's schema).
        let original_bytes = br#"{"value":"not-a-number","extra":true}"#;
        std::fs::write(&path, original_bytes).unwrap();

        let loaded: Sample = load_state(&path).expect("must not error on incompatible schema");

        assert_eq!(loaded, Sample::default());
        assert_eq!(take_backup_and_cleanup(&path), original_bytes);
    }

    // CORE-016: state round-trips through the state file.
    #[test]
    fn load_state_round_trips_valid_state() {
        let path = temp_path("valid.json");
        let original = Sample { value: 42 };
        store_state(&path, &original).unwrap();

        let loaded: Sample = load_state(&path).unwrap();

        assert_eq!(loaded, original);
        let _ = std::fs::remove_file(&path);
    }

    // CORE-034
    #[test]
    fn stored_state_round_trips_and_hides_its_fields() {
        let path = temp_path("enc.json");
        store_state(&path, &Sample { value: 123456 }).unwrap();
        let raw = std::fs::read(&path).unwrap();
        assert!(!String::from_utf8_lossy(&raw).contains("value"));
        assert!(!String::from_utf8_lossy(&raw).contains("123456"));
        assert_eq!(
            load_state::<Sample>(&path).unwrap(),
            Sample { value: 123456 }
        );
        let _ = std::fs::remove_file(&path);
    }

    // CORE-034
    #[test]
    fn each_write_uses_a_fresh_nonce() {
        let path = temp_path("nonce.json");
        store_state(&path, &Sample { value: 1 }).unwrap();
        let a = std::fs::read(&path).unwrap();
        store_state(&path, &Sample { value: 1 }).unwrap();
        let b = std::fs::read(&path).unwrap();
        assert_ne!(a, b);
        let _ = std::fs::remove_file(&path);
    }

    // CORE-034
    #[test]
    fn plain_json_state_loads_and_is_rewritten_encrypted() {
        let path = temp_path("plain.json");
        std::fs::write(&path, br#"{"value":9}"#).unwrap();
        let loaded: Sample = load_state(&path).unwrap();
        assert_eq!(loaded, Sample { value: 9 });
        store_state(&path, &loaded).unwrap();
        let raw = std::fs::read(&path).unwrap();
        assert!(raw.starts_with(MAGIC));
        assert_eq!(load_state::<Sample>(&path).unwrap(), Sample { value: 9 });
        let _ = std::fs::remove_file(&path);
    }

    // CORE-034
    #[test]
    fn tampered_or_truncated_encrypted_state_loads_as_default() {
        let path = temp_path("tamper.json");
        store_state(&path, &Sample { value: 5 }).unwrap();
        let good = std::fs::read(&path).unwrap();

        let mut flipped = good.clone();
        *flipped.last_mut().unwrap() ^= 1;
        std::fs::write(&path, &flipped).unwrap();
        assert_eq!(load_state::<Sample>(&path).unwrap(), Sample::default());
        assert_eq!(read_state::<Sample>(&path), Sample::default());
        let _ = take_backup_and_cleanup(&path);

        std::fs::write(&path, &good[..good.len() / 2]).unwrap();
        assert_eq!(load_state::<Sample>(&path).unwrap(), Sample::default());
        let _ = take_backup_and_cleanup(&path);

        std::fs::write(&path, &good[..MAGIC.len()]).unwrap();
        assert_eq!(load_state::<Sample>(&path).unwrap(), Sample::default());
        let _ = take_backup_and_cleanup(&path);
    }

    // CORE-017
    #[test]
    fn load_state_does_not_back_up_a_valid_file() {
        let path = temp_path("valid-no-backup.json");
        store_state(&path, &Sample { value: 7 }).unwrap();

        let _: Sample = load_state(&path).unwrap();

        let dir = path.parent().unwrap();
        let prefix = format!("{}.corrupt-", path.file_name().unwrap().to_str().unwrap());
        let has_backup = std::fs::read_dir(dir).unwrap().any(|entry| {
            entry
                .unwrap()
                .file_name()
                .to_str()
                .is_some_and(|name| name.starts_with(&prefix))
        });
        assert!(!has_backup, "a valid state file must not produce a backup");
        let _ = std::fs::remove_file(&path);
    }
}
