//! Shared dotenv parser for util.parseEnv, process.loadEnvFile, and the CLI.

use std::collections::BTreeMap;

/// Parse environment assignments, including multiline quoted values and comments.
/// Duplicate names use the last assignment.
pub fn parse_env(input: &str) -> BTreeMap<String, String> {
    let input = input.strip_prefix('\u{feff}').unwrap_or(input);
    let mut entries = BTreeMap::new();
    let mut rest = input;
    while !rest.is_empty() {
        rest = rest.trim_start();
        let line_end = rest.find('\n').unwrap_or(rest.len());
        let line = &rest[..line_end];
        if line.starts_with('#') || !line.contains('=') {
            rest = &rest[(line_end + 1).min(rest.len())..];
            continue;
        }
        let equal = line.find('=').unwrap();
        let name = line[..equal].trim();
        let name = name.strip_prefix("export ").unwrap_or(name).trim();
        if name.is_empty() || name.contains('\0') || name.contains('#') {
            rest = &rest[(line_end + 1).min(rest.len())..];
            continue;
        }
        let tail = rest[equal + 1..].trim_start_matches([' ', '\t']);
        let (value, remaining) = match tail.as_bytes().first() {
            Some(quote @ (b'\'' | b'"' | b'\x60')) => {
                let quote = *quote as char;
                if let Some(end) = tail[1..].find(quote) {
                    let raw = &tail[1..end + 1];
                    let value = if quote == '"' {
                        raw.replace("\\n", "\n")
                    } else {
                        raw.to_owned()
                    };
                    let after = &tail[end + 2..];
                    let next = after.find('\n').map_or(after.len(), |i| i + 1);
                    (value, &after[next..])
                } else {
                    let next = tail.find('\n').unwrap_or(tail.len());
                    (tail[..next].trim().to_owned(), &tail[(next + 1).min(tail.len())..])
                }
            }
            _ => {
                let next = tail.find('\n').unwrap_or(tail.len());
                let line = &tail[..next];
                let value = line.split('#').next().unwrap_or("").trim();
                (value.to_owned(), &tail[(next + 1).min(tail.len())..])
            }
        };
        entries.insert(name.to_owned(), value);
        rest = remaining;
    }
    entries
}

#[cfg(test)]
mod tests {
    use super::parse_env;

    #[test]
    fn handles_quotes_comments_and_duplicates() {
        let vars = parse_env("A=old\nexport A=new # comment\nB='x#y'\nC=\"one\\ntwo\"\nD=\"line\nline\"\nE=\n");
        assert_eq!(vars["A"], "new");
        assert_eq!(vars["B"], "x#y");
        assert_eq!(vars["C"], "one\ntwo");
        assert_eq!(vars["D"], "line\nline");
        assert_eq!(vars["E"], "");
    }
}
