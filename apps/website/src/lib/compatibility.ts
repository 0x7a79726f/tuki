export const outcomeLabels = {
    passed: 'Passed',
    failed: 'Failed',
    'expected-failure': 'Expected failure',
    'unexpected-pass': 'Unexpected pass',
    unsupported: 'Unsupported API or module',
    blocked: 'Blocked by infrastructure',
    timeout: 'Timeout',
    crash: 'Crash',
    'platform-skip': 'Platform or build skip',
    'not-applicable': 'Not applicable',
    'not-executed': 'Not yet executed',
} as const;

export type Outcome = keyof typeof outcomeLabels;
export type Ratio = { numerator: number; denominator: number; percent: number | null };
export type Totals = {
    inventory: number;
    applicable: number;
    unreviewed: number;
    executed: number;
    attempted: number;
    counts: Record<Outcome, number>;
    metrics: Record<
        'applicableCoverage' | 'executionCoverage' | 'executedPassRate' | 'overallProgress',
        Ratio
    >;
    subtests: {
        known: number;
        passed: number;
        filesWithUnknownInventory: number;
        observedPassRate: Ratio;
    };
};

export type Source = { suite: string; revision: string; repository: string; version?: string };
export type Completeness = {
    inventory: string;
    run?: string;
    execution: string;
    classification: string;
    subtests: string;
};
export type Snapshot = {
    key: string;
    snapshotId: string;
    suite: string;
    platform: string;
    architecture: string;
    build: { configuration: string };
    generatedAt: string;
    commit: string;
    source: Source;
    totals: Totals;
    completeness: Completeness;
    upstreamChanged: boolean;
    denominatorChanged: boolean;
    summary: string;
};
export type Catalog = {
    schemaVersion: number;
    reports: Snapshot[];
    latest: Record<string, string>;
};
export type Summary = {
    metadata: {
        tuki: { commit: string; version: string };
        libjsRevision: string;
        references?: { node: Source; wpt: Source };
    };
    totals: Totals;
    groups: Record<string, Totals>;
    details: Record<string, string[]>;
    limitations: string[];
    wallTimeMs: number;
    completeness: Completeness;
};
export type TestResult = {
    id: string;
    file: string;
    status: Outcome;
    reason?: string;
    group: string;
    environment?: string;
    upstreamVariants?: number;
    subtestsComplete: boolean;
    subtests?: { name: string; status: Outcome; variant?: string }[];
};

export function formatRatio(value: Ratio) {
    const counts = `${value.numerator.toLocaleString('en-US')} / ${value.denominator.toLocaleString('en-US')}`;
    return value.percent === null
        ? `${counts} (unavailable)`
        : `${counts} (${value.percent.toFixed(2)}%)`;
}

export function dataUrl(relative: string) {
    if (!/^[a-zA-Z0-9_./-]+$/.test(relative) || relative.split('/').includes('..')) {
        throw new Error('Invalid compatibility data path');
    }
    return `${process.env.NEXT_PUBLIC_BASE_PATH || ''}/compatibility-data/${relative}`;
}
