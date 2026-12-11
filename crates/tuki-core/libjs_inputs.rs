use std::{collections::BTreeMap, fs, path::Path};

pub fn validate(source: &Path, snapshot: &Path) -> Result<(), Box<dyn std::error::Error>> {
    let expected: BTreeMap<String, String> = serde_json::from_str(&fs::read_to_string(snapshot)?)?;
    let mut actual = BTreeMap::new();

    for entry in fs::read_dir(source)? {
        let path = entry?.path();

        if path.is_file() {
            let name = path
                .file_name()
                .and_then(|name| name.to_str())
                .ok_or("Native source names must be UTF-8")?;

            actual.insert(name.to_owned(), fs::read_to_string(&path)?);
        }
    }

    if actual != expected {
        return Err("Native source contents differ from the cached build".into());
    }

    Ok(())
}
