#![cfg(feature = "standard")]

mod support;

use support::Fixture;

#[path = "support/paths.rs"]
mod paths;
use paths::js_path;

#[path = "support/execute.rs"]
mod execute;
use execute::run;
use tuki_runtime::{ProcessConfig, Tuki, error::TukiError};

fn configured(config: ProcessConfig) -> Tuki {
    tuki_runtime::builder().state(config).build().unwrap()
}

async fn entry(runtime: &mut Tuki, name: &str, source: &str) -> Result<(), TukiError> {
    Fixture::new().run_entry(runtime, name, source).await
}

#[tokio::test]
async fn minimal_runtimes_do_not_define_node_globals() {
    let mut runtime = Tuki::new().unwrap();

    runtime
        .execute_main(
            r#"
            if (['Buffer', 'process', 'global', 'Navigator', 'navigator'].some(
                name => name in globalThis
            )) {
                throw new Error('Node globals leaked into the minimal runtime');
            }
        "#,
            None,
        )
        .await
        .unwrap();
}

#[tokio::test]
async fn node_global_alias_and_navigator() {
    run(r#"
        import { availableParallelism } from 'node:os';

        equal(global, globalThis);
        const alias = Object.getOwnPropertyDescriptor(globalThis, 'global');
        equal(alias.value, globalThis);
        equal(alias.writable, true);
        equal(alias.enumerable, true);
        equal(alias.configurable, true);

        global.__globalAliasMarker = 42;
        equal(globalThis.__globalAliasMarker, 42);
        delete globalThis.__globalAliasMarker;

        equal(navigator, globalThis.navigator);
        equal(navigator instanceof Navigator, true);
        equal(navigator.hardwareConcurrency, availableParallelism());
        equal(navigator.language, new Intl.DateTimeFormat().resolvedOptions().locale);
        equal(navigator.languages[0], navigator.language);
        equal(navigator.languages.length, 1);
        equal(navigator.languages, navigator.languages);
        equal(Object.isFrozen(navigator.languages), true);
        equal(navigator.userAgent, `Tuki/${process.versions.tuki}`);

        if (process.platform === 'darwin') equal(navigator.platform, 'MacIntel');
        if (process.platform === 'win32') equal(navigator.platform, 'Win32');
        if (process.platform === 'linux') {
            const arch = process.arch === 'x64' ? 'x86_64' :
                process.arch === 'ia32' ? 'i686' : process.arch;
            equal(navigator.platform, `Linux ${arch}`);
        }

        const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
        equal(descriptor.set, undefined);
        equal(descriptor.enumerable, true);
        equal(descriptor.configurable, true);

        for (const name of ['hardwareConcurrency', 'language', 'languages', 'userAgent', 'platform']) {
            const property = Object.getOwnPropertyDescriptor(Navigator.prototype, name);
            equal(typeof property.get, 'function');
            equal(property.set, undefined);
            equal(property.enumerable, true);
            equal(property.configurable, true);
        }

        let error;
        try {
            new Navigator();
        } catch (caught) {
            error = caught;
        }
        equal(error.code, 'ERR_ILLEGAL_CONSTRUCTOR');

        equal(navigator.hardwareConcurrency >= 1, true);
    "#)
    .await;
}

#[tokio::test]
async fn process_metadata_comes_from_the_embedder() {
    let mut runtime = configured(ProcessConfig {
        argv: vec!["/bin/host".into(), "/app/main.js".into(), "--flag".into()],
        argv0: "host".into(),
        exec_argv: vec!["--inspect".into()],
        exec_path: "/bin/host".into(),
        env: vec![
            ("NAME".into(), "first".into()),
            ("NAME".into(), "second".into()),
        ],
    });

    entry(
        &mut runtime,
        "main.mjs",
        r#"
        equal(process.argv.join(' '), '/bin/host /app/main.js --flag');
        equal(process.argv0, 'host');
        equal(process.execArgv.join(' '), '--inspect');
        equal(process.execPath, '/bin/host');
        equal(process.env.NAME, 'second');
        equal(Object.keys(process.env).length, 1);
    "#,
    )
    .await
    .unwrap();
}

#[tokio::test]
async fn embedded_process_titles_stay_in_each_runtime() {
    let config = ProcessConfig {
        argv0: "host".into(),
        ..ProcessConfig::default()
    };
    let mut first = configured(config.clone());
    let mut second = configured(config);

    entry(
        &mut first,
        "main.mjs",
        r#"
        equal(process.title, 'host');
        process.title = 'renamed';
        equal(process.title, 'renamed');
    "#,
    )
    .await
    .unwrap();

    entry(&mut second, "main.mjs", "equal(process.title, 'host');")
        .await
        .unwrap();

    // Without enable_host_process_title, the host title is never changed.
    assert!(tuki_runtime::set_host_process_title("unused").is_none());
}

#[tokio::test]
async fn embedded_process_defaults_are_empty_and_isolated() {
    let mut first = tuki_runtime::builder().build().unwrap();
    let mut second = tuki_runtime::builder().build().unwrap();

    entry(
        &mut first,
        "main.mjs",
        r#"
        equal(process.argv.length, 0);
        equal(process.argv0, '');
        equal(process.execPath, '');
        equal(Object.keys(process.env).length, 0);

        process.env.TUKI_ISOLATION_MARKER = 1;

        equal(process.env.TUKI_ISOLATION_MARKER, '1');
    "#,
    )
    .await
    .unwrap();

    entry(
        &mut second,
        "main.mjs",
        "equal(process.env.TUKI_ISOLATION_MARKER, undefined);",
    )
    .await
    .unwrap();

    assert!(std::env::var_os("TUKI_ISOLATION_MARKER").is_none());
}

#[tokio::test]
async fn process_config_describes_tuki_build() {
    run(r#"
        import { config } from 'node:process';
        equal(config, process.config);
        equal(config.variables.target_arch, process.arch);
        equal(config.variables.node_shared, false);
        equal(config.variables.node_use_openssl, false);
        equal(config.variables.v8_enable_i18n_support, 0);
        equal(config.target_defaults.default_configuration, process.features.debug ? 'Debug' : 'Release');
        equal(Object.isFrozen(config), true);
        equal(Object.isFrozen(config.variables), true);
        equal(Object.isFrozen(config.target_defaults), true);
        equal(typeof process.umask(), 'number');
        let rejected = false;
        try { process.umask(0o022); } catch (error) { rejected = error.code === 'ERR_WORKER_UNSUPPORTED_OPERATION'; }
        equal(rejected, true);
    "#)
    .await;
}

#[tokio::test]
async fn process_versions_describe_tuki_and_libjs() {
    run(r#"
        equal(process.version, `v${process.versions.node}`);
        equal(process.versions.libjs.length, 40);
        equal(process.versions.quickjs, undefined);
        equal(process.versions.node, '24.24.0');
        equal(process.versions.v8, '13.6.233.17-node.66');
        equal(process.release.name, 'tuki');

        const descriptor = Object.getOwnPropertyDescriptor(process, 'version');

        equal(descriptor.writable, false);
        equal(descriptor.enumerable, true);
    "#)
    .await;
}

#[tokio::test]
async fn next_tick_exceptions_fail_the_runtime_and_release_pending_ticks() {
    let mut runtime = tuki_runtime::builder().build().unwrap();
    let error = entry(
        &mut runtime,
        "main.mjs",
        r#"
        process.nextTick(() => {
            throw new Error('tick marker');
        });
        process.nextTick(() => {
            globalThis.ranAfterFailure = true;
        });
    "#,
    )
    .await
    .unwrap_err();

    assert!(error.to_string().contains("tick marker"), "{error}");

    // The runtime remains usable and the pending tick from the failed run was dropped.
    entry(
        &mut runtime,
        "next.mjs",
        "equal(globalThis.ranAfterFailure, undefined);",
    )
    .await
    .unwrap();
}

#[tokio::test]
async fn exit_is_uncatchable_and_cancels_pending_work() {
    let fixture = Fixture::new();
    let markers = fixture.path("markers");
    let names = ["timer", "tick", "caught", "finally", "continued"];
    let mut runtime = tuki_runtime::builder().build().unwrap();

    std::fs::create_dir(&markers).unwrap();

    // Markers are files because an exited runtime cannot run code to inspect its globals.
    let source = format!(
        r#"
        import {{ writeFileSync }} from 'node:fs';

        const mark = (name) => writeFileSync(`${{{markers}}}/${{name}}`, '');

        setTimeout(() => mark('timer'), 0);
        process.nextTick(() => mark('tick'));

        try {{
            process.exit(3);
        }} catch {{
            mark('caught');
        }} finally {{
            mark('finally');
        }}

        mark('continued');
    "#,
        markers = js_path(&markers),
    );
    let error = fixture
        .run_entry(&mut runtime, "main.mjs", &source)
        .await
        .unwrap_err();

    assert!(matches!(error, TukiError::Exit(3)), "{error}");

    for name in names {
        assert!(!markers.join(name).exists(), "{name}");
    }

    // LibJS interrupts are permanent, so the exited runtime refuses further work.
    let error = entry(&mut runtime, "next.mjs", "").await.unwrap_err();

    assert!(matches!(error, TukiError::Terminated), "{error}");
}

#[tokio::test]
async fn exit_escapes_async_functions_ticks_and_commonjs() {
    for (name, source, code) in [
        (
            "async.mjs",
            r#"
            (async () => {
                try {
                    await null;
                    process.exit(4);
                } catch {
                    console.log('caught');
                }
            })();
            setTimeout(() => {}, 1000);
            "#,
            4,
        ),
        ("tick.mjs", "process.nextTick(() => process.exit('5'));", 5),
        (
            "main.cjs",
            "process.exitCode = 6; require('node:process').exit();",
            6,
        ),
        ("negative.mjs", "process.exit(-1);", -1),
    ] {
        let mut runtime = tuki_runtime::builder().build().unwrap();
        let error = entry(&mut runtime, name, source).await.unwrap_err();

        assert!(
            matches!(error, TukiError::Exit(actual) if actual == code),
            "{name}: {error}"
        );
    }
}

#[tokio::test]
async fn exit_code_is_validated_and_reported_on_normal_completion() {
    let mut runtime = tuki_runtime::builder().build().unwrap();

    entry(
        &mut runtime,
        "main.mjs",
        r#"
        const failures = [];

        for (const value of ['x', true, 1.5, '1.5', {}]) {
            try {
                process.exitCode = value;
            } catch (error) {
                failures.push(error.code);
            }
        }

        equal(
            failures.join(','),
            'ERR_INVALID_ARG_TYPE,ERR_INVALID_ARG_TYPE,ERR_OUT_OF_RANGE,ERR_OUT_OF_RANGE,' +
                'ERR_INVALID_ARG_TYPE',
        );

        process.exitCode = ' 7';

        equal(process.exitCode, 7);

        process.exitCode = 2 ** 40;

        equal(process.exitCode, 0);

        process.exitCode = '9';
    "#,
    )
    .await
    .unwrap();

    assert_eq!(runtime.exit_code(), Some(9));
}

#[tokio::test]
async fn process_cwd_reports_the_host_working_directory() {
    let cwd = std::env::current_dir().unwrap();

    run(&format!("equal(process.cwd(), {});", js_path(&cwd))).await;
}

#[tokio::test]
async fn process_versions_report_the_build_commit_from_rust_metadata() {
    let version = tuki_runtime::version::version();
    let commit = match tuki_runtime::version::commit_hash() {
        Some(hash) => {
            assert!(matches!(hash.len(), 40 | 64), "{hash}");
            assert!(
                hash.bytes()
                    .all(|byte| byte.is_ascii_digit() || matches!(byte, b'a'..=b'f')),
                "{hash}"
            );

            format!("'{hash}'")
        }
        None => "undefined".to_owned(),
    };

    run(&format!(
        r#"
        equal(process.versions.tuki, '{version}');
        equal(process.versions.tukiCommitHash, {commit});
        equal('tukiCommitHash' in process.versions, {commit} !== undefined);
    "#
    ))
    .await;
}

#[tokio::test]
async fn portable_util_apis() {
    run(r#"
        import util, {
            promisify, callbackify, parseArgs, parseEnv, styleText,
            stripVTControlCharacters, types, TextEncoder as Encoder,
        } from 'node:util';

        equal(util.promisify, promisify);
        equal(Encoder, TextEncoder);
        equal(await promisify((value, cb) => cb(null, value * 2))(21), 42);
        equal(await new Promise(resolve => callbackify(async () => 42)((err, value) => {
            equal(err, null);
            resolve(value);
        })), 42);
        equal(await new Promise(resolve => callbackify(async () => { throw 0; })(err => {
            equal(err.code, 'ERR_FALSY_VALUE_REJECTION');
            equal(err.reason, 0);
            resolve(true);
        })), true);
        equal(util.toUSVString('\ud800'), '\ufffd');
        equal(stripVTControlCharacters('\x1b[31mred\x1b[39m'), 'red');
        equal(styleText('red', 'red', { validateStream: false }), '\x1b[31mred\x1b[39m');
        equal(types.isUint8Array(new Uint8Array()), true);
        equal(types.isMap(new Map()), true);
        equal(types.isMap({ [Symbol.toStringTag]: 'Map' }), false);
        equal(types.isBoxedPrimitive(Object(1)), true);
        equal(types.isBoxedPrimitive(1), false);
        equal(parseEnv('X=first\nX=last # comment').X, 'last');

        const parsed = parseArgs({
            args: ['-vv', '--name=Tuki', '--no-color', '--', 'arg'],
            options: {
                verbose: { type: 'boolean', short: 'v', multiple: true },
                name: { type: 'string' },
                color: { type: 'boolean' },
            },
            allowPositionals: true, allowNegative: true, tokens: true,
        });
        equal(parsed.values.verbose.length, 2);
        equal(parsed.values.name, 'Tuki');
        equal(parsed.values.color, false);
        equal(parsed.positionals[0], 'arg');
        equal(parsed.tokens.length, 6);
    "#)
    .await;
}

#[tokio::test]
async fn process_builtin_module_identity_and_dotenv_isolation() {
    let fixture = Fixture::new();
    let path = fixture.write(
        "local.env",
        "TUKI_TEST_EXISTING=file\nTUKI_TEST_NEW='hello # world'\n",
    );
    let mut runtime = configured(ProcessConfig {
        env: vec![("TUKI_TEST_EXISTING".into(), "host".into())],
        ..Default::default()
    });
    let source = format!(
        r#"
        import path from 'node:path';
        import {{ createRequire }} from 'node:module';
        const require = createRequire(import.meta.url);
        equal(process.getBuiltinModule('path'), path);
        equal(process.getBuiltinModule('node:path'), require('path'));
        equal(process.getBuiltinModule('missing-package'), undefined);
        equal(process.getBuiltinModule('tuki:core/ops'), undefined);
        process.loadEnvFile({});
        equal(process.env.TUKI_TEST_EXISTING, 'host');
        equal(process.env.TUKI_TEST_NEW, 'hello # world');
        let code;
        try {{ process.loadEnvFile({} + '.missing'); }} catch (error) {{ code = error.code; }}
        equal(code, 'ENOENT');
    "#,
        js_path(&path),
        js_path(&path)
    );
    fixture
        .run_entry(&mut runtime, "dotenv.mjs", &source)
        .await
        .unwrap();
    assert!(std::env::var_os("TUKI_TEST_NEW").is_none());
}

#[tokio::test]
async fn mime_types_share_fetch_parsing() {
    run(r#"
        import { MIMEType, MIMEParams } from 'node:util';

        const mime = new MIMEType('Text/HTML;Charset=UTF-8');
        equal(mime.essence, 'text/html');
        equal(mime.params instanceof MIMEParams, true);
        equal(mime.params, mime.params);
        equal(mime.params.get('charset'), 'UTF-8');
        equal(mime.params.get('CHARSET'), null);
        mime.subtype = 'PLAIN';
        mime.params.set('filename', 'two words');
        equal(mime.toString(), 'text/plain;charset=UTF-8;filename="two words"');
        equal(mime.toJSON(), mime.toString());
        equal(mime.params.entries, mime.params[Symbol.iterator]);
        equal(new Response('hello', { headers: { 'content-type': mime.toString() } }).headers.get('content-type'), mime.toString());
    "#)
    .await;
}
