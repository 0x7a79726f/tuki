//! An embedding probe for allocation and explicit collection, without adding a
//! production gc() global. URL and pattern state counts are checked by unit tests.

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut runtime = tuki_runtime::builder().build()?;

    println!("round,rss_kib");

    for round in 0..10 {
        runtime
            .execute_main(
                r#"
                for (let index = 0; index < 10_000; index++) {
                    const url = new URL('https://example.test/items?x=1&x=2');
                    const params = url.searchParams;
                    const pattern = new URLPattern({ pathname: '/:id' });

                    params.append('index', String(index));
                    pattern.test(url.href);
                }
            "#,
                None,
            )
            .await?;
        runtime.run_gc();
        // Finish the preceding collection's incremental sweep.
        runtime.run_gc();

        #[cfg(unix)]
        {
            let pid = std::process::id().to_string();
            let output = std::process::Command::new("ps")
                .args(["-o", "rss=", "-p", &pid])
                .output()?;

            if !output.status.success() {
                return Err("ps could not read the probe's RSS".into());
            }

            println!("{round},{}", String::from_utf8(output.stdout)?.trim());
        }

        #[cfg(not(unix))]
        println!("completed collection round {round}");
    }

    Ok(())
}
