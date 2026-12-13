//! A portable polling supervisor. Each restart creates a fresh process and VM.
use std::{
    collections::BTreeMap,
    env, fs, io,
    path::{Path, PathBuf},
    process::{Child, Command},
    thread,
    time::{Duration, SystemTime},
};

type Snapshot = BTreeMap<PathBuf, (Option<SystemTime>, u64)>;

fn scan(path: &Path, result: &mut Snapshot, all_files: bool) {
    let Ok(metadata) = fs::symlink_metadata(path) else {
        return;
    };
    if metadata.is_dir() {
        if let Ok(entries) = fs::read_dir(path) {
            for entry in entries.flatten() {
                if matches!(entry.file_name().to_str(), Some(".git" | "node_modules" | "target")) {
                    continue;
                }
                scan(&entry.path(), result, all_files);
            }
        }
    } else if metadata.is_file()
        && (all_files || matches!(path.extension().and_then(|ext| ext.to_str()),
            Some("js" | "mjs" | "cjs" | "ts" | "mts" | "cts" | "json")))
    {
        result.insert(path.to_owned(), (metadata.modified().ok(), metadata.len()));
    }
}

fn snapshot(directory: &Path, explicit: &[PathBuf]) -> Snapshot {
    let mut result = Snapshot::new();
    scan(directory, &mut result, false);
    for path in explicit {
        scan(path, &mut result, true);
    }
    result
}

struct Worker(Option<Child>);

impl Worker {
    fn stop(&mut self) {
        if let Some(mut child) = self.0.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

impl Drop for Worker {
    fn drop(&mut self) {
        self.stop();
    }
}

pub fn run(file: &str, paths: &[String], required: &[String], optional: &[String]) -> io::Result<()> {
    let entry = fs::canonicalize(file)?;
    let directory = entry.parent().unwrap_or(Path::new("."));
    let mut explicit = vec![entry.clone()];
    for path in paths.iter().chain(required).chain(optional) {
        explicit.push(std::path::absolute(path)?);
    }

    // Remove supervisor-only arguments before the entrypoint, preserving all script args.
    // Clap's accepted forms are --watch-path PATH and --watch-path=PATH.
    let mut args = Vec::new();
    let mut input = env::args_os().skip(1);
    let mut parsing_options = true;
    while let Some(arg) = input.next() {
        if parsing_options && arg == "--watch" {
            continue;
        }
        if parsing_options && arg == "--watch-path" {
            input.next();
            continue;
        }
        if parsing_options && arg.to_string_lossy().starts_with("--watch-path=") {
            continue;
        }
        if parsing_options && (arg == file || arg == "--") {
            parsing_options = false;
        }
        args.push(arg);
    }

    let binary = env::current_exe()?;
    let spawn = || Command::new(&binary).args(&args).spawn();
    let mut previous = snapshot(directory, &explicit);
    let mut worker = Worker(Some(spawn()?));

    loop {
        thread::sleep(Duration::from_millis(250));
        if let Some(child) = &mut worker.0 {
            if let Some(status) = child.try_wait()? {
                worker.0 = None;
                eprintln!("Script exited ({status}); waiting for file changes");
            }
        }

        let current = snapshot(directory, &explicit);
        if current != previous {
            previous = current;
            worker.stop();
            eprintln!("Restarting {file}");
            worker.0 = Some(spawn()?);
        }
    }
}
