// The built browser app and the pinned wasm digests are compiled into
// librepaper-shell, which watches them itself. The docs path is set by
// librepaper-server's build script.

use std::env;
use std::path::{Path, PathBuf};
use std::process::Command;

fn main() {
    println!("cargo:rerun-if-env-changed=LIBREPAPER_VERSION");
    println!("cargo:rerun-if-env-changed=LIBREPAPER_BUILD_BRIDGE");
    println!("cargo:rustc-check-cfg=cfg(librepaper_bridge_embedded)");

    if env::var("LIBREPAPER_BUILD_BRIDGE").as_deref() != Ok("1") {
        return;
    }

    let manifest = PathBuf::from(
        env::var_os("CARGO_MANIFEST_DIR").expect("Cargo did not provide CARGO_MANIFEST_DIR"),
    );
    let repository = manifest.join("../..");
    let web = repository.join("web");
    println!("cargo:rerun-if-changed={}", web.join("editors").display());
    println!("cargo:rerun-if-changed={}", web.join("src/lib").display());
    println!("cargo:rerun-if-changed={}", web.join("bun.lock").display());

    let target = env::var("TARGET").expect("Cargo did not provide TARGET");
    let output_name = if target.contains("windows") {
        "librepaper-bridge.exe"
    } else {
        "librepaper-bridge"
    };
    let output = Path::new(&env::var("OUT_DIR").expect("Cargo did not provide OUT_DIR"))
        .join(output_name);
    let status = Command::new("bun")
        .current_dir(&web)
        .arg("editors/build-bridge.mjs")
        .arg(&target)
        .arg(&output)
        .status()
        .unwrap_or_else(|error| {
            panic!(
                "could not run bun to build the embedded bridge ({error}); install Bun or unset LIBREPAPER_BUILD_BRIDGE"
            )
        });
    if !status.success() {
        panic!(
            "embedded bridge build failed ({status}); fix web/editor dependencies or unset LIBREPAPER_BUILD_BRIDGE"
        );
    }
    println!("cargo:rustc-cfg=librepaper_bridge_embedded");
}

