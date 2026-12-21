// Appended to each probe driver. The native JSON-lines loop and this export
// use the same request, renderer and reply. The host times WASM calls.
//
/// # Safety
/// `pointer` and `len` describe a live input buffer allocated by this module.
/// The caller frees that input and copies the reply before the next call.
#[cfg(target_arch = "wasm32")]
#[no_mangle]
pub unsafe extern "C" fn provenance_probe(pointer: *const u8, len: usize) -> usize {
    use wasm_helpers::abi;

    let input = unsafe { abi::text_at(pointer, len) };
    let reply = serde_json::from_str(input)
        .map_err(|_| "invalid JSON".to_owned())
        .and_then(|request| run(&request).map_err(|error| error.to_string()))
        .unwrap_or_else(|error| serde_json::json!({ "error": error }));
    unsafe { abi::answer(Ok(reply.to_string())) }
}
