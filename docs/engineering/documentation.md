# Documentation

## Documentation location

User-facing documentation lives under `apps/website/content/docs` and is published through
the existing Fumadocs website. Update those MDX files when behavior changes. Do not add
redirect documents under `docs`. That directory contains machine-readable benchmark results
and the internal engineering guides in `docs/engineering`.

## Documentation standards

- Write for the reader of the document, not for the agent or developer who just made a change. Public documentation describes the runtime as it exists, how to use it, and its actual limitations.
- Never put task instructions, test reminders, implementation-session summaries, acceptance criteria, unverified package claims, or statements about what must be tested before making a claim in public documentation. Use an issue, pull request, test plan, or the engineering guides for maintainer instructions. A contributor guide may explain a repeatable verification procedure.
- Check the implementation, exported types, CLI help, tests and release workflows before describing behavior. Update every affected README and documentation page in the same change. Remove obsolete limitations and future-tense descriptions of shipped features.
- Explain unsupported behavior in terms of its effect on the user. Do not hide real limitations or imply complete compatibility. Link to published compatibility results for measured package and standards support.
- Write natural sentences. Do not use em dashes or semicolons as a shortcut for joining separate thoughts. Split the sentence or rewrite it around the actual relationship between the ideas. Preserve punctuation required by code, commands, quoted text and formal notices.
- Use plain, specific technical English. Avoid promotional language, filler, redundant caveats, changelog-style narration, artificial contrasts and headings that merely repeat the text. Prefer a short working example to a list of vague capabilities.
- Keep the root README focused on what Tuki is, installation, a quick example and links to the documentation. Extension and crate READMEs explain their purpose, APIs and relevant implementation details. Keep detailed API references in the website documentation and avoid maintaining conflicting copies.
- Preserve license notices, attribution and historical benchmark provenance. Clearly label historical measurements with their version and conditions. Do not present them as current results.
- Before submitting documentation changes, check examples, commands, links, feature names and consistency across the affected pages. Run the website type check and build when available. Report checks not run in the pull request or handoff, not in the documentation.
