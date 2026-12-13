// Copyright Node.js contributors. All rights reserved.
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to
// deal in the Software without restriction, including without limitation the
// rights to use, copy, modify, merge, publish, distribute, sublicense, and/or
// sell copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in
// all copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
// FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS
// IN THE SOFTWARE.
//
// Adapted from Node.js v24.22.1, src/node_dotenv.cc.
// https://github.com/nodejs/node/blob/v24.22.1/src/node_dotenv.cc

//! Shared dotenv parser for util.parseEnv, process.loadEnvFile, and the CLI.
//!
//! Follow Node 24's src/node_dotenv.cc (MIT). Node's actual parser accepts some
//! names outside its documented grammar; preserve that behavior rather than
//! silently rejecting them. Whitespace here deliberately means space, tab, LF.

use std::collections::BTreeMap;

fn trim(value: &str) -> &str {
    value.trim_matches([' ', '\t', '\n'])
}

fn next_line(value: &str) -> &str {
    value.find('\n').map_or("", |index| &value[index + 1..])
}

/// Parse dotenv assignments with Node's quoting, comment and duplicate rules.
pub fn parse_env(input: &str) -> BTreeMap<String, String> {
    let lines = input.replace('\r', "");
    let mut content = trim(&lines);
    let mut entries = BTreeMap::new();

    while !content.is_empty() {
        if content.starts_with(['\n', '#']) {
            content = next_line(content);
            continue;
        }

        let Some(equal) = content.find(['=', '\n']) else {
            break;
        };
        if content.as_bytes()[equal] == b'\n' {
            content = trim(&content[equal + 1..]);
            continue;
        }

        let mut key = trim(&content[..equal]);
        content = &content[equal + 1..];

        // Node checks this before stripping the export prefix.
        if content.is_empty() || content.starts_with('\n') {
            entries.insert(key.to_owned(), String::new());
            continue;
        }

        content = trim(content);
        if key.is_empty() {
            continue;
        }
        if let Some(name) = key.strip_prefix("export ") {
            key = trim(name);
        }
        if content.is_empty() {
            entries.insert(key.to_owned(), String::new());
            break;
        }

        if let Some(quote @ ('\'' | '"' | '\x60')) = content.chars().next() {
            if let Some(end) = content[1..].find(quote) {
                let value = &content[1..end + 1];
                let value = if quote == '"' {
                    value.replace("\\n", "\n")
                } else {
                    value.to_owned()
                };
                entries.insert(key.to_owned(), value);
                content = next_line(&content[end + 2..]);
                continue;
            }

            let line = content.split('\n').next().unwrap_or("");
            entries.insert(key.to_owned(), line.to_owned());
            content = next_line(content);
        } else {
            let line = content.split('\n').next().unwrap_or("");
            let value = trim(line.split('#').next().unwrap_or(""));
            entries.insert(key.to_owned(), value.to_owned());
            content = next_line(content);
        }

        content = trim(content);
    }
    entries
}

#[cfg(test)]
mod tests {
    use super::parse_env;

    #[test]
    fn documented_dotenv_examples() {
        let vars = parse_env(concat!(
            "# comment\r\n",
            "MY_VAR_A = a simple single line variable\r\n",
            "MY_EQUALS_VAR = \"this variable contains an = sign!\"\n",
            "MY_HASH_VAR = 'this variable contains a # symbol!'\n",
            "MY_MULTILINE_VAR = 'one\r\ntwo'\n",
            "  MY_VAR_B = '  preserved  '\n",
            "export MY_VAR_C = true # comment\n",
            "NUMBER=0\nJSON={ \"hello\": \"world\" }\n",
            "EMPTY=\nDUP=first\nDUP=last\n"
        ));
        assert_eq!(vars["MY_VAR_A"], "a simple single line variable");
        assert_eq!(vars["MY_EQUALS_VAR"], "this variable contains an = sign!");
        assert_eq!(vars["MY_HASH_VAR"], "this variable contains a # symbol!");
        assert_eq!(vars["MY_MULTILINE_VAR"], "one\ntwo");
        assert_eq!(vars["MY_VAR_B"], "  preserved  ");
        assert_eq!(vars["MY_VAR_C"], "true");
        assert_eq!(vars["NUMBER"], "0");
        assert_eq!(vars["JSON"], "{ \"hello\": \"world\" }");
        assert_eq!(vars["EMPTY"], "");
        assert_eq!(vars["DUP"], "last");
    }

    #[test]
    fn node_parser_compatibility_edges() {
        let vars = parse_env("A=\"one\\ntwo\"\nB='one\\ntwo'\nC=\x60#hi\x60\nD='unterminated\n");
        assert_eq!(vars["A"], "one\ntwo");
        assert_eq!(vars["B"], "one\\ntwo");
        assert_eq!(vars["C"], "#hi");
        assert_eq!(vars["D"], "'unterminated");

        let vars = parse_env("1_VAR=x\nmy-var=y\nmy var=z\nexport EMPTY=\nNEXT=value");
        assert_eq!(vars["1_VAR"], "x");
        assert_eq!(vars["my-var"], "y");
        assert_eq!(vars["my var"], "z");
        assert_eq!(vars["export EMPTY"], "");
        assert_eq!(vars["NEXT"], "value");

        assert_eq!(parse_env("A=   \nB=value")["A"], "B=value");
        assert_eq!(parse_env("\u{feff}A=1")["\u{feff}A"], "1");
    }
}
