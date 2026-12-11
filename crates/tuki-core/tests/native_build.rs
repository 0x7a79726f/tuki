use std::{
    env, fs,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

#[path = "../libjs_inputs.rs"]
mod libjs_inputs;

#[test]
fn cached_native_inputs_ignore_timestamps_and_reject_content_changes() {
    let unique = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let directory = env::temp_dir().join(format!(
        "tuki-native-inputs-{}-{unique}",
        std::process::id()
    ));
    let source = directory.join("source");
    let snapshot = directory.join("inputs.json");
    let bridge = source.join("bridge.cpp");
    let contents = "int bridge() { return 1; }\n";

    fs::create_dir_all(&source).unwrap();
    fs::write(&bridge, contents).unwrap();
    fs::write(
        &snapshot,
        serde_json::json!({ "bridge.cpp": contents }).to_string(),
    )
    .unwrap();

    libjs_inputs::validate(&source, &snapshot).unwrap();

    // Restored caches predate a new checkout even when its source bytes are identical.
    let times = fs::FileTimes::new().set_modified(UNIX_EPOCH + Duration::from_secs(4_000_000_000));

    fs::OpenOptions::new()
        .write(true)
        .open(&bridge)
        .unwrap()
        .set_times(times)
        .unwrap();
    libjs_inputs::validate(&source, &snapshot).unwrap();

    fs::write(&bridge, "int bridge() { return 2; }\n").unwrap();
    assert!(libjs_inputs::validate(&source, &snapshot).is_err());

    fs::write(&bridge, contents).unwrap();
    fs::write(source.join("new.h"), "#pragma once\n").unwrap();
    assert!(libjs_inputs::validate(&source, &snapshot).is_err());

    fs::remove_file(source.join("new.h")).unwrap();
    fs::remove_file(&bridge).unwrap();
    assert!(libjs_inputs::validate(&source, &snapshot).is_err());

    fs::remove_dir_all(directory).unwrap();
}
