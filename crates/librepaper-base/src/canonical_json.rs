//! Canonical JSON (RFC 8785) and the digest of it.
//!
//! serde_json keeps object keys in insertion order here, so hashing
//! `to_string` of a map depends on the order a client sent. Every digest of a
//! JSON value goes through this module instead.

use crate::digest::Digest;
use serde_json::Value;

/// The RFC 8785 canonical encoding of `value`.
pub fn canonical_bytes(value: &Value) -> Vec<u8> {
    // serde_jcs 0.4 refuses an integer beyond +-2^53 that an f64 cannot hold
    // exactly, where 0.2 silently wrote it as an f64. A client can send one in
    // tool arguments, so the refusal must not become a panic: write such
    // integers as the f64 they round to, which is what the older version did.
    serde_jcs::to_vec(value).unwrap_or_else(|_| {
        serde_jcs::to_vec(&as_doubles(value)).expect("a JSON value always has a canonical form")
    })
}

fn as_doubles(value: &Value) -> Value {
    match value {
        Value::Number(n) if n.is_i64() || n.is_u64() => n
            .as_f64()
            .and_then(serde_json::Number::from_f64)
            .map_or_else(|| value.clone(), Value::Number),
        Value::Array(items) => Value::Array(items.iter().map(as_doubles).collect()),
        Value::Object(map) => Value::Object(
            map.iter()
                .map(|(key, item)| (key.clone(), as_doubles(item)))
                .collect(),
        ),
        other => other.clone(),
    }
}

/// Lower-case hex SHA-256 of the canonical encoding of `value`.
pub fn sha256_hex(value: &Value) -> String {
    Digest::of(&canonical_bytes(value)).to_hex()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn key_order_does_not_change_the_digest() {
        let a: Value = serde_json::from_str(r#"{"a":1,"b":{"x":1,"y":2}}"#).unwrap();
        let b: Value = serde_json::from_str(r#"{"b":{"y":2,"x":1},"a":1}"#).unwrap();
        assert_eq!(sha256_hex(&a), sha256_hex(&b));
        assert_ne!(
            sha256_hex(&a),
            sha256_hex(&json!({"a":2,"b":{"x":1,"y":2}}))
        );
    }

    #[test]
    fn nested_maps_are_sorted() {
        let value: Value =
            serde_json::from_str(r#"{"z":[{"b":1,"a":2}],"a":{"d":null,"c":true}}"#).unwrap();
        assert_eq!(
            String::from_utf8(canonical_bytes(&value)).unwrap(),
            r#"{"a":{"c":true,"d":null},"z":[{"a":2,"b":1}]}"#
        );
    }

    #[test]
    fn integers_beyond_two_to_the_53_round_like_serde_jcs_0_2() {
        // Bytes serde_jcs 0.2 wrote for these values; the digest must not move.
        let value = json!({"big": 9007199254740993u64, "max": u64::MAX, "min": i64::MIN});
        assert_eq!(
            String::from_utf8(canonical_bytes(&value)).unwrap(),
            r#"{"big":9007199254740992,"max":18446744073709552000,"min":-9223372036854776000}"#
        );
    }
}
