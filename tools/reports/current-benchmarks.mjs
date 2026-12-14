// Only current release measurements belong on the public benchmark dashboard.
const runtimes = new Set(['tuki', 'node', 'bun', 'deno']);

export function currentBenchmarkCatalog(catalog) {
    if (catalog.schemaVersion !== 1 || !Array.isArray(catalog.datasets)) {
        throw new Error('Unsupported exported benchmark catalog');
    }
    return {
        schemaVersion: 1,
        datasets: catalog.datasets
            .filter((dataset) => !dataset.historical && dataset.recordedAt && dataset.tukiCommit)
            .map((dataset) => ({
                ...dataset,
                binaries: Object.fromEntries(
                    Object.entries(dataset.binaries).filter(([name]) => runtimes.has(name)),
                ),
                operations: dataset.operations
                    .map((operation) => ({
                        ...operation,
                        values: operation.values.filter((value) => runtimes.has(value.runtime)),
                        ...(operation.failures
                            ? {
                                  failures: operation.failures.filter((failure) =>
                                      runtimes.has(failure.runtime),
                                  ),
                              }
                            : {}),
                    }))
                    .filter((operation) => operation.values.length || operation.failures?.length),
            }))
            .filter((dataset) => dataset.binaries.tuki && dataset.operations.length),
    };
}
