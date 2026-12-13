# node:trace_events

Supports runtime-local tracing category accounting: createTracing, enable, disable, enabled, categories and getEnabledCategories. Overlapping enabled tracing objects retain shared categories until all owners disable them.

Native trace event production, CLI tracing flags and Chrome trace JSON files are not implemented.
