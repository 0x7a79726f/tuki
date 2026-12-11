#![cfg(feature = "standard")]

mod support;

use support::Fixture;

#[tokio::test]
async fn decoder_state_is_independent_across_instances_and_runtimes() {
    let mut first = tuki_runtime::builder().build().unwrap();
    let mut second = tuki_runtime::builder().build().unwrap();
    Fixture::new()
        .run_entry(
            &mut first,
            "main.js",
            r#"
                globalThis.decoder = new TextDecoder();

                equal(decoder.decode(new Uint8Array([0xf0, 0x9f]), { stream: true }), '');

                const other = new TextDecoder();

                equal(other.decode(new Uint8Array([65])), 'A');
            "#,
        )
        .await
        .unwrap();
    Fixture::new()
        .run_entry(
            &mut second,
            "main.js",
            r#"
                assert(!('decoder' in globalThis));
                equal(new TextDecoder().decode(new Uint8Array([0x92, 0xa9])), '\ufffd\ufffd');
            "#,
        )
        .await
        .unwrap();
    Fixture::new()
        .run_entry(
            &mut first,
            "main.js",
            "equal(decoder.decode(new Uint8Array([0x92,0xa9])), '💩');",
        )
        .await
        .unwrap();
    first.run_gc();
    second.run_gc();
}
