include!("../build.rs");

#[test]
fn build_compiles_nested_sources_and_maps_and_removes_stale_outputs() {
    let directory = env::temp_dir().join(format!("tuki-builtins-build-{}", std::process::id()));
    let root = directory.join("source");
    let output = directory.join("output");

    fs::create_dir_all(root.join("nested")).unwrap();
    fs::write(
        root.join("nested/value.ts"),
        "export const value: number = 42;\n",
    )
    .unwrap();
    fs::write(root.join("types.d.ts"), "declare const value: number;\n").unwrap();

    compile_builtins(&root, &output).unwrap();

    let generated = fs::read_to_string(output.join("nested/value.js")).unwrap();
    let map = fs::read_to_string(output.join("nested/value.js.map")).unwrap();
    let map = oxc_sourcemap::SourceMap::from_json_string(&map).unwrap();

    assert!(
        generated.contains("export const value = 42;"),
        "{generated}"
    );
    assert!(!generated.contains(": number"));
    assert_eq!(
        map.get_source(0),
        Some("crates/tuki-core/src/js/nested/value.ts")
    );
    assert!(map.get_tokens().next().is_some());
    assert!(!output.join("types.d.js").exists());

    fs::remove_file(root.join("nested/value.ts")).unwrap();
    compile_builtins(&root, &output).unwrap();

    assert!(!output.join("nested/value.js").exists());
    assert!(!output.join("nested/value.js.map").exists());

    fs::write(root.join("broken.ts"), "const invalid: = 1;").unwrap();

    let error = compile_builtins(&root, &output).unwrap_err().to_string();

    assert!(error.contains("broken.ts:1:16:"), "{error}");
    assert!(!output.join("broken.js").exists());

    fs::remove_dir_all(directory).unwrap();
}
