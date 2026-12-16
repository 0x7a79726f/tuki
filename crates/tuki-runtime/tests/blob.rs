#![cfg(all(feature = "blob", feature = "url", feature = "structured-clone"))]

//! Embedding contracts of the blob extension: its dependencies, the per-runtime object URL
//! store, and release of blob contents. Script behavior is covered by the conformance tests
//! in `tests/web/blob`.

use std::{
    sync::{Arc, Mutex, Weak},
    time::Duration,
};

use tuki_blob::BlobData;
use tuki_runtime::{RuntimeBuilder, Tuki};

const ASSERT: &str = r#"
    function assert(condition, message = 'Assertion failed') {
        if (!condition) {
            throw new Error(message);
        }
    }
"#;

/// Blob contents that the probe saw, held weakly so the test can tell when they are freed.
#[derive(Clone, Default)]
struct Watched(Arc<Mutex<Vec<Weak<BlobData>>>>);

impl Watched {
    fn alive(&self) -> usize {
        self.0
            .lock()
            .unwrap()
            .iter()
            .filter(|data| data.strong_count() > 0)
            .count()
    }
}

mod probe {
    use std::sync::Arc;

    use tuki_blob::{BlobHandle, blob_data, resolve_object_url};
    use tuki_core::{
        extension, op, state,
        values::{Ctx, NativeObject, Result},
    };

    use super::Watched;

    #[op]
    fn has_object_url(ctx: Ctx<'_>, url: String) -> Result<bool> {
        Ok(resolve_object_url(ctx, &url)?.is_some())
    }

    #[op]
    fn watch_blob(ctx: Ctx<'_>, blob: NativeObject<'_, BlobHandle>) -> Result<()> {
        let data = blob_data(&blob)?;

        state::with_state(ctx, |state| {
            state
                .get::<Watched>()?
                .0
                .lock()
                .unwrap()
                .push(Arc::downgrade(&data));

            Ok(())
        })
    }

    extension! {
        name = "blob-probe",
        dependencies = ["blob"],
        ops = [has_object_url, watch_blob],
        modules = {
            tuki {
                Private "blob-probe/bootstrap" => js("fixtures/embedding/blob/probe.js"),
            }
        },
        bootstrap = ["tuki:blob-probe/bootstrap"],
    }
}

fn base() -> RuntimeBuilder {
    Tuki::builder()
        .extension(tuki_webidl::init())
        .extension(tuki_events::init())
        .extension(tuki_encoding::init())
        .extension(tuki_streams::init())
}

fn runtime(watched: &Watched) -> Tuki {
    // The probe reads blob handles, so the embedder grants it the private blob module.
    let mut blob = tuki_blob::init();

    blob.grants = &["blob-url", "blob-probe"];

    base()
        .extension(tuki_url::init())
        .extension(tuki_structured_clone::init())
        .extension(blob)
        .extension(tuki_blob::url::init())
        .extension(probe::init())
        .state(watched.clone())
        .build()
        .unwrap()
}

async fn execute(runtime: &mut Tuki, source: &str) {
    tokio::time::timeout(
        Duration::from_secs(5),
        runtime.execute_main(&format!("{ASSERT}\n{source}"), None),
    )
    .await
    .unwrap()
    .unwrap();
}

#[test]
fn blob_requires_streams_and_encoding() {
    let error = Tuki::builder()
        .extension(tuki_webidl::init())
        .extension(tuki_blob::init())
        .build()
        .err()
        .unwrap()
        .to_string();

    assert!(error.contains("Missing extension dependency"), "{error}");
}

#[tokio::test]
async fn blobs_work_without_the_url_extension() {
    let mut runtime = base().extension(tuki_blob::init()).build().unwrap();

    execute(
        &mut runtime,
        r#"
        assert(typeof URL === 'undefined', 'no URL');
        assert((await new Blob(['ok']).text()) === 'ok', 'blob');
        "#,
    )
    .await;
}

#[tokio::test]
async fn object_urls_are_stored_per_runtime_until_revoked() {
    let watched = Watched::default();
    let mut first = runtime(&watched);
    let mut second = runtime(&watched);

    execute(
        &mut first,
        r#"
        globalThis.url = URL.createObjectURL(new Blob(['contents']));
        assert(blobProbe.hasObjectUrl(url), 'stored');
        "#,
    )
    .await;
    execute(
        &mut second,
        r#"
        const url = URL.createObjectURL(new Blob(['other']));

        assert(blobProbe.hasObjectUrl(url), 'stored in the second runtime');
        "#,
    )
    .await;
    execute(
        &mut first,
        r#"
        URL.revokeObjectURL(url.toUpperCase());
        assert(blobProbe.hasObjectUrl(url), 'an unknown URL leaves the entry');

        // The store key is the serialized URL, so a fragment names a different entry.
        URL.revokeObjectURL(url + '#fragment');
        assert(blobProbe.hasObjectUrl(url), 'a URL with a fragment leaves the entry');

        URL.revokeObjectURL(url);
        assert(!blobProbe.hasObjectUrl(url), 'revoked');
        "#,
    )
    .await;
}

#[tokio::test]
async fn object_urls_keep_contents_until_the_runtime_is_dropped() {
    let watched = Watched::default();

    {
        let mut runtime = runtime(&watched);

        execute(
            &mut runtime,
            r#"
            const blob = new Blob([new Uint8Array(1024)]);

            blobProbe.watch(blob);
            URL.createObjectURL(blob);
            "#,
        )
        .await;

        runtime.run_gc();
        assert_eq!(watched.alive(), 1, "the object URL keeps the contents");
    }

    assert_eq!(
        watched.alive(),
        0,
        "dropping the runtime frees the contents"
    );
}

#[tokio::test]
async fn slices_and_clones_share_contents() {
    let watched = Watched::default();
    let mut runtime = runtime(&watched);

    execute(
        &mut runtime,
        r#"
        const blob = new Blob(['shared contents']);
        const copy = structuredClone(blob);

        blobProbe.watch(blob);
        blobProbe.watch(copy);
        assert((await blob.slice(7).text()) === 'contents', 'slice');
        "#,
    )
    .await;

    let watched = watched.0.lock().unwrap();

    assert!(
        Weak::ptr_eq(&watched[0], &watched[1]),
        "a clone shares the contents"
    );
}
