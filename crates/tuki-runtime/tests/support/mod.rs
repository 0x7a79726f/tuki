use std::{
    fs,
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
    time::Duration,
};

use tuki_runtime::{Tuki, types::Result};

pub const ASSERT: &str = r#"
    function assert(condition, message = 'Assertion failed') {
        if (!condition) throw new Error(message);
    }

    function equal(actual, expected) {
        if (!Object.is(actual, expected)) throw new Error('Values differ');
    }
"#;

pub struct Fixture(PathBuf);

impl Fixture {
    pub fn new() -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(0);

        loop {
            let path = std::env::temp_dir().join(format!(
                "tuki-test-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));

            match fs::create_dir(&path) {
                Ok(()) => return Self(fs::canonicalize(path).unwrap()),
                Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(err) => panic!("Cannot create fixture: {err}"),
            }
        }
    }

    pub fn path(&self, name: &str) -> PathBuf {
        self.0.join(name)
    }

    pub fn write(&self, name: &str, source: &str) -> PathBuf {
        let path = self.path(name);

        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, source).unwrap();

        path
    }

    pub async fn run(&self, runtime: &mut Tuki, source: &str) -> Result<()> {
        self.run_entry(runtime, "main.js", source).await
    }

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

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

pub fn js_path(path: &Path) -> String {
    format!(
        "'{}'",
        path.to_str()
            .unwrap()
            .replace('\\', "\\\\")
            .replace('\'', "\\'")
    )
}

pub async fn run(source: &str) {
    Fixture::new()
        .run(&mut tuki_runtime::builder().build().unwrap(), source)
        .await
        .unwrap();
}
