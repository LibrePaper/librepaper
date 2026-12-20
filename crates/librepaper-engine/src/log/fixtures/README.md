`deleted-text.loro` is a synthetic full-history snapshot produced with the
public Loro 1.16.0 API. Its snapshot-at-head writer exported only live
container state. After saving file A as `alpha`, the generator deletes its
first character and appends ` plus`, leaving `lpha plus`. It then removes
file A. The operation log retains all three changes. File B survives at the
head.
The fixture contains only the paths, IDs, and text in the generator.

From the repository root, regenerate it with:

```sh
fixture_dir="$PWD/crates/librepaper-engine/src/log/fixtures"
generator_dir=$(mktemp -d)
mkdir "$generator_dir/src"
cp "$fixture_dir/generate_deleted_text.rs" "$generator_dir/src/main.rs"
cat > "$generator_dir/Cargo.toml" <<'TOML'
[package]
name = "generate-deleted-text"
version = "0.0.0"
edition = "2021"

[dependencies]
loro = "=1.16.0"
loro-internal = "=1.16.0"
TOML
cargo run --manifest-path "$generator_dir/Cargo.toml" -- "$fixture_dir/deleted-text.loro"
```
