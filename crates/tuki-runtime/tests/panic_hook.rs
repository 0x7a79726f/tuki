//! Embedding Tuki must leave the application's panic hook in place. This file holds a
//! single test because panic hooks are process-wide.

use std::sync::{
    Arc,
    atomic::{AtomicUsize, Ordering},
};

#[tokio::test]
async fn building_and_running_a_runtime_keeps_the_embedder_panic_hook() {
    let calls = Arc::new(AtomicUsize::new(0));
    let observed = calls.clone();

    std::panic::set_hook(Box::new(move |_| {
        observed.fetch_add(1, Ordering::SeqCst);
    }));

    let mut runtime = tuki_runtime::builder().build().unwrap();

    runtime
        .execute_main("await Promise.resolve(1);", None)
        .await
        .unwrap();
    drop(runtime);

    let result = std::panic::catch_unwind(|| panic!("embedder panic"));

    let _ = std::panic::take_hook();

    assert!(result.is_err());
    assert_eq!(calls.load(Ordering::SeqCst), 1);
}
