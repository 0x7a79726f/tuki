use crate::support::Fixture;

pub async fn run(source: &str) {
    Fixture::new()
        .run_entry(
            &mut tuki_runtime::builder().build().unwrap(),
            "main.js",
            source,
        )
        .await
        .unwrap();
}
