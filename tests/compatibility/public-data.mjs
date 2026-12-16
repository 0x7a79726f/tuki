import os from 'node:os';
import { root } from '../runner/runtimes.mjs';

function publicText(value) {
    if (typeof value !== 'string') return value;
    let text = value;
    for (const prefix of [root, os.tmpdir(), os.homedir()]) {
        text = text.replaceAll(prefix.replace(/\/$/, ''), '<local>');
    }
    return text.replace(
        /(?:file:\/\/)?(?:\/Users\/|\/home\/|\/private\/var\/|\/var\/folders\/)[^\s"'<>]*/g,
        '<local>',
    );
}

export function publicResult(result) {
    // Never copy output, commands, diagnostic stacks, environment, or arbitrary
    // extra properties from a strict runner report into public static data.
    const fields = [
        'id',
        'suite',
        'file',
        'group',
        'applicability',
        'status',
        'rawStatus',
        'reason',
        'attempted',
        'assertionsExecuted',
        'durationMs',
        'subtestsComplete',
        'environment',
        'upstreamVariants',
        'upstreamType',
    ];
    const safe = {};
    for (const field of fields) {
        if (result[field] !== undefined) safe[field] = publicText(result[field]);
    }
    if (result.reference) safe.reference = { status: result.reference.status };
    if (result.variants)
        safe.variants = result.variants.map(({ search, environment, status }) => ({
            search: publicText(search),
            ...(environment === undefined ? {} : { environment }),
            status,
        }));
    if (result.subtests)
        safe.subtests = result.subtests.map(({ name, status, variant }) => ({
            name: publicText(name),
            status,
            ...(variant === undefined ? {} : { variant: publicText(variant) }),
        }));
    return safe;
}
