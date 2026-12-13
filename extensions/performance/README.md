# tuki-performance

Per-runtime monotonic performance clock and user timing APIs.

## API

The global `performance`, `Performance`, `PerformanceEntry`, `PerformanceMark`,
`PerformanceMeasure`, `PerformanceObserver` and `PerformanceObserverEntryList`.
The same objects are exported by `node:perf_hooks` and its bare alias.

Supports `now()`, `timeOrigin`, marks, measures, querying and clearing the timeline,
and mark/measure observation (including buffered entries). Detail values use the
core structured serialization implementation. Observer delivery uses the runtime
microtask queue; Node's precise task ordering is not yet implemented. Native clock
resolution is retained; browser clock coarsening and shared Event.timeStamp origin
are not implemented. Resource timing, GC observations, event loop utilization,
histograms, timerify, nodeTiming and other engine-specific metrics are not exposed.

## Integration

Runtime extension name: `performance`. Required extensions: `events` and `webidl`.
Included by the standard runtime through the `performance` Cargo feature.
Embedders can select `tuki_performance::init()` with its dependencies.
