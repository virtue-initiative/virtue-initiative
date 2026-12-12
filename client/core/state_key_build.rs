// CORE-034: build-time handling of the state file key. `build.rs` includes this
// file to turn `VIRTUE_STATE_KEY` into the two blobs `src/state.rs` includes,
// and a unit test in `src/state.rs` includes it too, so the logic is tested.

/// The development key, used when `VIRTUE_STATE_KEY` is not set. It lives in
/// the source on purpose: local and fork builds do not have the real key.
/// The key is `DEV_KEY_A ^ DEV_KEY_B`.
pub const DEV_KEY_A: [u8; 32] = [
    0x11, 0xb7, 0xac, 0x24, 0x42, 0x28, 0x7e, 0x6f, 0xac, 0x76, 0x4b, 0x20, 0x93, 0xfa, 0x0e, 0x69,
    0x85, 0x69, 0x31, 0xb5, 0x38, 0x60, 0x26, 0x3a, 0xd4, 0x2b, 0xe4, 0xf8, 0x44, 0x73, 0x03, 0x96,
];
pub const DEV_KEY_B: [u8; 32] = [
    0xd4, 0x6e, 0x15, 0x4f, 0xed, 0x8a, 0xe4, 0x1c, 0x89, 0x65, 0x0f, 0xfc, 0xcc, 0x9d, 0xdc, 0xc0,
    0x16, 0x96, 0xbb, 0xc1, 0x72, 0xbf, 0xce, 0x51, 0xea, 0x72, 0xcd, 0xf1, 0x2c, 0xee, 0x90, 0x41,
];

/// Parses the 64 hex digit key. The error never contains the value.
pub fn parse_key_hex(text: &str) -> Result<[u8; 32], String> {
    let text = text.trim();
    if text.len() != 64 {
        return Err(format!(
            "VIRTUE_STATE_KEY must be exactly 64 hex characters (32 bytes), but it has {}",
            text.len()
        ));
    }
    let mut key = [0u8; 32];
    for (out, pair) in key.iter_mut().zip(text.as_bytes().chunks(2)) {
        let digit = |c: u8| (c as char).to_digit(16);
        match (digit(pair[0]), digit(pair[1])) {
            (Some(hi), Some(lo)) => *out = (hi * 16 + lo) as u8,
            _ => return Err("VIRTUE_STATE_KEY must contain only hex digits (0-9, a-f)".into()),
        }
    }
    Ok(key)
}

/// Splits `key` into two blobs whose XOR is `key`. With a random `mask`, neither
/// blob is the key, so the key is not in the binary as one contiguous value.
pub fn split_key(key: &[u8; 32], mask: &[u8; 32]) -> ([u8; 32], [u8; 32]) {
    let mut a = [0u8; 32];
    for i in 0..32 {
        a[i] = key[i] ^ mask[i];
    }
    (a, *mask)
}

/// Rust source defining `KEY_A` and `KEY_B`, for `include!`.
pub fn render_blobs(a: &[u8; 32], b: &[u8; 32]) -> String {
    let list = |blob: &[u8; 32]| {
        blob.iter()
            .map(|byte| format!("0x{byte:02x}"))
            .collect::<Vec<_>>()
            .join(", ")
    };
    format!(
        "const KEY_A: [u8; 32] = [{}];\nconst KEY_B: [u8; 32] = [{}];\n",
        list(a),
        list(b)
    )
}

/// The generated source for `value` (the `VIRTUE_STATE_KEY` setting, if any),
/// with `mask` as the random mask. An unset or blank value gives the development key.
pub fn blobs_source(value: Option<&str>, mask: &[u8; 32]) -> Result<String, String> {
    match value.filter(|v| !v.trim().is_empty()) {
        None => Ok(render_blobs(&DEV_KEY_A, &DEV_KEY_B)),
        Some(text) => {
            let (a, b) = split_key(&parse_key_hex(text)?, mask);
            Ok(render_blobs(&a, &b))
        }
    }
}
