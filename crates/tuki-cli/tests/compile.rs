//! `tuki compile` and project configuration. Each compilation copies the whole Tuki
//! executable, so the application tests share one broad fixture.

use std::{
    fs,
    path::Path,
    process::{Command, Output},
};

const TUKI: &str = env!("CARGO_BIN_EXE_tuki");

fn write(root: &Path, files: &[(&str, &str)]) {
    for (name, contents) in files {
        let path = root.join(name);

        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, contents).unwrap();
    }
}

fn tuki(cwd: &Path, arguments: &[&str]) -> Output {
    Command::new(TUKI)
        .args(arguments)
        .current_dir(cwd)
        .env_remove("NODE_OPTIONS")
        .output()
        .unwrap()
}

fn text(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).into_owned()
}

#[track_caller]
fn assert_success(output: &Output) {
    assert!(
        output.status.success(),
        "status {:?}\nstdout:\n{}\nstderr:\n{}",
        output.status,
        text(&output.stdout),
        text(&output.stderr)
    );
}

/// The path `tuki compile` writes for `output`, which gains `.exe` on Windows.
#[cfg(feature = "typescript")]
fn executable(output: std::path::PathBuf) -> std::path::PathBuf {
    if cfg!(windows) {
        output.with_extension("exe")
    } else {
        output
    }
}

// The smallest valid module that exports add(a, b).
#[cfg(feature = "typescript")]
const ADD_WASM: &[u8] = &[
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0x01, 0x07, 0x01, 0x60, 0x02, 0x7f, 0x7f, 0x01,
    0x7f, 0x03, 0x02, 0x01, 0x00, 0x07, 0x07, 0x01, 0x03, 0x61, 0x64, 0x64, 0x00, 0x00, 0x0a, 0x09,
    0x01, 0x07, 0x00, 0x20, 0x00, 0x20, 0x01, 0x6a, 0x0b,
];

#[cfg(feature = "typescript")]
const MAIN: &str = r#"
import config from './config.json' with { type: 'json' };
import cjs from './legacy.cjs';
import { pad } from 'pad-left';
import { shout } from 'esm-only';
import { twice } from './sloppy';
import { render } from './view.tsx';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import sea from 'node:sea';

const require = createRequire(import.meta.url);
const data = new URL('../data/', import.meta.url);
const results: Record<string, unknown> = {};
const code = (run: () => unknown) => {
    try {
        run();
        return 'no error';
    } catch (error: any) {
        return error.code;
    }
};

results.url = import.meta.url;
results.execPath = process.execPath === process.argv[0];
results.argv = process.argv.slice(2);
results.json = config.name;
results.commonjs = cjs.kind;
results.require = require('./legacy.cjs') === cjs;
results.packages = pad('x', 3) + shout('hi');
results.sloppy = twice(4);
results.jsx = render();
results.dynamic = (await import('./lazy.ts')).lazy;

results.isSea = sea.isSea();
results.asset = sea.getAsset('greeting', 'utf8');
results.assetBuffer = (sea.getAsset('greeting') as ArrayBuffer).byteLength;
results.keys = sea.getAssetKeys().sort();
results.blob = await sea.getAssetAsBlob('greeting', { type: 'text/plain' }).text();
const raw = sea.getRawAsset('greeting');
structuredClone(raw, { transfer: [raw] });
results.rawAfterTransfer = sea.getRawAsset('greeting').byteLength;
results.missingAsset = code(() => sea.getAsset('missing'));

results.read = fs.readFileSync(new URL('a.txt', data), 'utf8');
results.readdir = fs.readdirSync(data).sort();
results.dirents = fs
    .readdirSync(data, { withFileTypes: true })
    .map((entry) => `${entry.name}:${entry.isDirectory()}`)
    .sort();
results.promises = await fsp.readFile(new URL('nested/b.txt', data), 'utf8');
results.stat = fs.statSync(new URL('a.txt', data)).size;
results.realpath = fs.realpathSync(new URL('link.txt', data)) === fs.realpathSync(new URL('a.txt', data));
results.excluded = fs.existsSync(new URL('nested/secret.txt', data));
results.write = code(() => fs.writeFileSync(new URL('new.txt', data), 'x'));
results.mkdir = code(() => fs.mkdirSync(new URL('created', data)));
const fd = fs.openSync(new URL('a.txt', data), 'r');
const buffer = Buffer.alloc(4);
fs.readSync(fd, buffer, 0, 4, 0);
fs.closeSync(fd);
results.fd = buffer.toString();
results.stream = await new Promise((resolve, reject) => {
    let text = '';
    fs.createReadStream(new URL('a.txt', data), 'utf8')
        .on('data', (chunk) => (text += chunk))
        .on('end', () => resolve(text))
        .on('error', reject);
});
results.copy = (() => {
    const target = path.join(process.argv[2], 'copied.txt');
    fs.copyFileSync(new URL('a.txt', data), target);
    return fs.readFileSync(target, 'utf8');
})();

const { instance } = await WebAssembly.instantiate(
    fs.readFileSync(new URL('./add.wasm', import.meta.url)),
);
results.wasm = (instance.exports.add as (a: number, b: number) => number)(2, 3);
results.worker = await new Promise((resolve) => {
    const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (event) => {
        resolve(event.data);
        worker.terminate();
    };
});
try {
    (await import('./thrower.ts')).boom();
} catch (error: any) {
    results.stack = error.stack.includes('thrower.ts:3');
}

console.log(JSON.stringify(results));
"#;

#[cfg(feature = "typescript")]
#[test]
fn compiled_application_runs_without_the_project() {
    let project = tempfile::tempdir().unwrap();
    let root = project.path();
    let elsewhere = tempfile::tempdir().unwrap();

    write(
        root,
        &[
            (
                "tuki.jsonc",
                r#"{
                    // Settings for the compiled application.
                    "runtime": { "sloppyImports": true },
                    "compile": {
                        "entrypoint": "src/main.ts",
                        "output": "out/app",
                        "include": ["data", "*.md"],
                        "exclude": ["data/nested/secret.txt"],
                        "assets": { "greeting": "greeting.txt", "other": "data/a.txt" },
                    },
                }"#,
            ),
            (
                "tsconfig.json",
                r#"{ "compilerOptions": { "jsx": "react", "jsxFactory": "h" } }"#,
            ),
            ("greeting.txt", "hello"),
            ("README.md", "readme"),
            ("data/a.txt", "data file"),
            ("data/nested/b.txt", "nested"),
            ("data/nested/secret.txt", "secret"),
            ("src/main.ts", MAIN),
            ("src/config.json", r#"{ "name": "demo" }"#),
            (
                "src/legacy.cjs",
                "module.exports = { kind: typeof __dirname };",
            ),
            (
                "src/sloppy.ts",
                "export const twice = (value: number): number => value * 2;",
            ),
            (
                "src/view.tsx",
                "const h = (tag: string, _: null, child: string) => `<${tag}>${child}</${tag}>`;\n\
                 export const render = () => <b>{'bold'}</b>;",
            ),
            ("src/lazy.ts", "export const lazy: string = 'lazy';"),
            (
                "src/worker.ts",
                "const value: number = 21;\npostMessage(value * 2);",
            ),
            (
                "src/thrower.ts",
                "interface Shape { size: number }\nexport function boom(shape?: Shape): never {\n  throw new Error('boom ' + shape?.size);\n}",
            ),
            (
                "node_modules/pad-left/package.json",
                r#"{ "name": "pad-left", "main": "lib/index.js" }"#,
            ),
            (
                "node_modules/pad-left/lib/index.js",
                "const { spaces } = require('./spaces');\n\
                 exports.pad = (text, width) => spaces(width - text.length) + text;",
            ),
            (
                "node_modules/pad-left/lib/spaces.js",
                "exports.spaces = (count) => '.'.repeat(Math.max(0, count));",
            ),
            (
                "node_modules/esm-only/package.json",
                r#"{ "name": "esm-only", "type": "module", "exports": { ".": "./dist/index.js" } }"#,
            ),
            (
                "node_modules/esm-only/dist/index.js",
                "export const shout = (text) => text.toUpperCase();",
            ),
        ],
    );
    fs::write(root.join("src/add.wasm"), ADD_WASM).unwrap();

    #[cfg(unix)]
    std::os::unix::fs::symlink("a.txt", root.join("data/link.txt")).unwrap();
    #[cfg(not(unix))]
    fs::write(root.join("data/link.txt"), "data file").unwrap();

    let output = tuki(root, &["compile"]);

    assert_success(&output);

    let compiled = executable(elsewhere.path().join("app"));

    fs::rename(executable(root.join("out/app")), &compiled).unwrap();
    drop(project);

    let output = Command::new(&compiled)
        .arg(elsewhere.path())
        .arg("--not-a-tuki-flag")
        .current_dir(elsewhere.path())
        .output()
        .unwrap();

    assert_success(&output);

    let results: serde_json::Value = serde_json::from_slice(&output.stdout).unwrap();
    let expected_url = if cfg!(windows) {
        "file:///B:/$tuki/src/main.ts"
    } else {
        "file:///$tuki/src/main.ts"
    };
    let elsewhere_text = elsewhere.path().to_string_lossy();

    assert_eq!(results["url"], expected_url);
    assert_eq!(results["execPath"], true);
    assert_eq!(
        results["argv"],
        serde_json::json!([elsewhere_text, "--not-a-tuki-flag"])
    );
    assert_eq!(results["json"], "demo");
    assert_eq!(results["commonjs"], "string");
    assert_eq!(results["require"], true);
    assert_eq!(results["packages"], "..xHI");
    assert_eq!(results["sloppy"], 8);
    assert_eq!(results["jsx"], "<b>bold</b>");
    assert_eq!(results["dynamic"], "lazy");

    assert_eq!(results["isSea"], true);
    assert_eq!(results["asset"], "hello");
    assert_eq!(results["assetBuffer"], 5);
    assert_eq!(results["keys"], serde_json::json!(["greeting", "other"]));
    assert_eq!(results["blob"], "hello");
    assert_eq!(results["rawAfterTransfer"], 5);
    assert_eq!(
        results["missingAsset"],
        "ERR_SINGLE_EXECUTABLE_APPLICATION_ASSET_NOT_FOUND"
    );

    assert_eq!(results["read"], "data file");
    assert_eq!(
        results["readdir"],
        serde_json::json!(["a.txt", "link.txt", "nested"])
    );
    assert_eq!(
        results["dirents"],
        serde_json::json!(["a.txt:false", "link.txt:false", "nested:true"])
    );
    assert_eq!(results["promises"], "nested");
    assert_eq!(results["stat"], 9);
    assert_eq!(results["realpath"], cfg!(unix));
    assert_eq!(results["excluded"], false);
    assert_eq!(results["write"], "EROFS");
    assert_eq!(results["mkdir"], "EROFS");
    assert_eq!(results["fd"], "data");
    assert_eq!(results["stream"], "data file");
    assert_eq!(results["copy"], "data file");

    assert_eq!(results["wasm"], 5);
    assert_eq!(results["worker"], 42);
    assert_eq!(results["stack"], true);
}

#[test]
fn compile_reports_missing_entrypoints() {
    let project = tempfile::tempdir().unwrap();

    let output = tuki(project.path(), &["compile", "--no-config"]);

    assert!(!output.status.success());
    assert!(
        text(&output.stderr).contains("entrypoint"),
        "{}",
        text(&output.stderr)
    );

    let output = tuki(project.path(), &["compile", "missing.ts"]);

    assert!(!output.status.success());
    assert!(text(&output.stderr).starts_with("Compilation failed:"));
}

/// Install a copy of this executable in the runtime cache as the executable of
/// `target`, so that compiling for it needs no download.
fn cache_runtime(cache: &Path, target: &str) {
    let version = text(&tuki(cache, &["--version"]).stdout);
    let version = version.trim().trim_start_matches("tuki ");
    let directory = cache
        .join("runtimes")
        .join(format!("v{version}"))
        .join(target);
    let name = if target.contains("windows") {
        "tuki.exe"
    } else {
        "tuki"
    };

    fs::create_dir_all(&directory).unwrap();
    fs::copy(TUKI, directory.join(name)).unwrap();
}

/// Another target of this platform, which a copy of this executable can stand in for.
fn sibling_target() -> Option<&'static str> {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("macos", "aarch64") => Some("x86_64-apple-darwin"),
        ("macos", "x86_64") => Some("aarch64-apple-darwin"),
        ("linux", "aarch64") => Some("x86_64-unknown-linux-gnu"),
        ("linux", "x86_64") => Some("aarch64-unknown-linux-gnu"),
        _ => None,
    }
}

#[test]
fn compiles_for_other_targets_with_cached_runtimes() {
    let Some(target) = sibling_target() else {
        return;
    };
    let project = tempfile::tempdir().unwrap();
    let cache = tempfile::tempdir().unwrap();

    write(
        project.path(),
        &[("main.js", "console.log('cross', process.argv[2]);")],
    );
    cache_runtime(cache.path(), target);

    let output = Command::new(TUKI)
        .args(["compile", "main.js", "--no-config", "--target", target])
        .args(["--output", "cross"])
        .current_dir(project.path())
        .env("TUKI_CACHE_DIR", cache.path())
        .output()
        .unwrap();

    assert_success(&output);

    // The cached runtime is a copy of this executable, so the result runs here.
    let output = Command::new(project.path().join("cross"))
        .arg("ok")
        .output()
        .unwrap();

    assert_success(&output);
    assert_eq!(text(&output.stdout), "cross ok\n");
}

#[test]
fn rejects_cached_runtimes_of_another_format() {
    let target = if cfg!(windows) {
        "x86_64-unknown-linux-gnu"
    } else {
        "x86_64-pc-windows-msvc"
    };
    let project = tempfile::tempdir().unwrap();
    let cache = tempfile::tempdir().unwrap();

    write(project.path(), &[("main.js", "")]);
    cache_runtime(cache.path(), target);

    let output = Command::new(TUKI)
        .args(["compile", "main.js", "--no-config", "--target", target])
        .current_dir(project.path())
        .env("TUKI_CACHE_DIR", cache.path())
        .output()
        .unwrap();

    assert!(!output.status.success());
    assert!(
        text(&output.stderr).contains("is not a"),
        "{}",
        text(&output.stderr)
    );
}

#[cfg(feature = "typescript")]
#[test]
fn configuration_applies_runtime_settings() {
    let project = tempfile::tempdir().unwrap();
    let nested = project.path().join("src/nested");

    write(
        project.path(),
        &[
            ("tuki.json", r#"{ "runtime": { "sloppyImports": true } }"#),
            (
                "src/nested/main.ts",
                "import { value } from './value';\nconsole.log(value);",
            ),
            ("src/nested/value.ts", "export const value: number = 7;"),
        ],
    );

    // The nearest configuration file is found from a nested working directory.
    let output = tuki(&nested, &["main.ts"]);

    assert_success(&output);
    assert_eq!(text(&output.stdout), "7\n");

    let output = tuki(&nested, &["--no-config", "main.ts"]);

    assert!(!output.status.success());
}

#[test]
fn configuration_errors_name_the_file_and_setting() {
    let project = tempfile::tempdir().unwrap();

    write(
        project.path(),
        &[
            ("tuki.json", r#"{ "runtime": { "jitless": "yes" } }"#),
            ("other.jsonc", "{ /* empty */ }"),
            ("main.js", "console.log('ran');"),
        ],
    );

    let output = tuki(project.path(), &["main.js"]);
    let error = text(&output.stderr);

    assert!(!output.status.success());
    assert!(error.contains("tuki.json"), "{error}");
    assert!(
        error.contains("runtime.jitless must be a boolean"),
        "{error}"
    );

    let output = tuki(project.path(), &["--config", "other.jsonc", "main.js"]);

    assert_success(&output);
    assert_eq!(text(&output.stdout), "ran\n");

    let output = tuki(project.path(), &["--config", "missing.json", "main.js"]);

    assert!(!output.status.success());
}

#[test]
fn rejects_two_configuration_files_in_one_directory() {
    let project = tempfile::tempdir().unwrap();

    write(
        project.path(),
        &[("tuki.json", "{}"), ("tuki.jsonc", "{}"), ("main.js", "")],
    );

    let output = tuki(project.path(), &["main.js"]);

    assert!(!output.status.success());
    assert!(text(&output.stderr).contains("tuki.jsonc"));
}
