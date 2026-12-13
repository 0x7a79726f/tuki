export type BenchmarkValue = {
    runtime: string;
    minimum: number;
    median: number;
    maximum: number;
    count: number;
    standardDeviation?: number;
    clientLimited?: boolean;
};

export type BenchmarkOperation = {
    id: string;
    label: string;
    unit: string;
    iterations?: number;
    metric?: string;
    metricLabel?: string;
    connections?: number;
    direction?: 'higher' | 'lower' | 'neutral';
    description?: string;
    failures?: {
        runtime: string;
        attempted: number;
        expected: number;
        failed: number;
        reasons: string[];
    }[];
    checksum?: number;
    values: BenchmarkValue[];
};

export type BenchmarkDataset = {
    kind?: 'http';
    id: string;
    title: string;
    historical: boolean;
    platform: string;
    rounds: number;
    source: { file: string; sha256: string };
    binaries: Record<string, { bytes: number; sha256: string; version: string | null }>;
    recordedAt: string | null;
    tukiCommit: string | null;
    libjsRevision: string | null;
    operations: BenchmarkOperation[];
    limitations: string[];
};

export type BenchmarkCatalog = { schemaVersion: number; datasets: BenchmarkDataset[] };
