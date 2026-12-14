// Each integration test binary uses its own subset of these helpers.
#![allow(dead_code)]

use std::time::Duration;

mod fixture;
pub use fixture::Fixture;

use tuki_runtime::{Tuki, types::Result};

pub const ASSERT: &str = r#"
    function assert(condition, message = 'Assertion failed') {
        if (!condition) throw new Error(message);
    }

    function equal(actual, expected) {
        if (!Object.is(actual, expected)) throw new Error('Values differ');
    }
"#;

impl Fixture {
    pub async fn run_entry(&self, runtime: &mut Tuki, name: &str, source: &str) -> Result<()> {
        let path = self.write(name, &format!("{ASSERT}\n{source}"));

        tokio::time::timeout(
            Duration::from_secs(5),
            runtime.execute_main_module(path.to_str().unwrap()),
        )
        .await
        .expect("Runtime failed to terminate")
    }
}
