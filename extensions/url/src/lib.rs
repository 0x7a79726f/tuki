//! Native URL parsing, search parameters, IDNA, and URL patterns.

mod ops;
mod pattern;

use ops::{
    domain_to_ascii, domain_to_unicode, params_create, params_entries, params_get, params_get_all,
    params_has, params_mutate, params_size, params_string, url_can_parse, url_get, url_parse,
    url_set,
};
use pattern::{pattern_components, pattern_create, pattern_match};
use tuki_core::extension;

extension! {
    name = "url",
    dependencies = ["webidl"],
    grants = ["node-url"],
    ops = [
        url_parse, url_can_parse, url_get, url_set,
        params_create, params_entries, params_size, params_string,
        params_get, params_get_all, params_has, params_mutate,
        domain_to_ascii, domain_to_unicode,
        pattern_create, pattern_components, pattern_match,
    ],
}
