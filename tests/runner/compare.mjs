import { isDeepStrictEqual } from 'node:util';
import { processFailure } from './execute.mjs';

export function compare(entry, actual, expected) {
    if (expected.failure || expected.signal) return `Node: ${processFailure(expected)}`;

    for (const marker of entry.stderrIncludes ?? []) {
        if (!expected.stderr.includes(marker))
            return `Node stderr missing ${JSON.stringify(marker)}`;
    }

    if (entry.difference === 'concurrent-dynamic') {
        if (
            actual.code !== 0 ||
            actual.stdout.replaceAll('\r\n', '\n') !== '[true,true,true,true,1,1]\n'
        )
            return 'Tuki concurrent dynamic identity changed';
        if (
            expected.code !== 1 ||
            expected.stdout !== '' ||
            !expected.stderr.includes("code: 'ERR_REQUIRE_ESM_RACE_CONDITION'")
        )
            return 'Node concurrent dynamic expectation changed';
        return null;
    }
    if (actual.code !== expected.code)
        return `Exit status differs: Tuki ${actual.code}, Node ${expected.code}`;
    const firstText = actual.stdout.replaceAll('\r\n', '\n');
    const secondText = expected.stdout.replaceAll('\r\n', '\n');

    if (firstText.endsWith('\n') !== secondText.endsWith('\n')) return 'Output termination differs';

    const first = (firstText.endsWith('\n') ? firstText.slice(0, -1) : firstText).split('\n');
    const second = (secondText.endsWith('\n') ? secondText.slice(0, -1) : secondText).split('\n');
    if (
        entry.lines !== undefined &&
        (first.length !== entry.lines || second.length !== entry.lines)
    )
        return `Expected ${entry.lines} output records, received Tuki ${first.length}, Node ${second.length}`;
    if (first.length !== second.length) return 'Output record counts differ';

    for (let index = 0; index < first.length; index++) {
        if (entry.difference === 'jose-jwt') {
            const node = JSON.parse(second[index]);

            const tuki = JSON.parse(first[index]);
            if (node.name === 'jose JWT claims') {
                if (
                    !isDeepStrictEqual(tuki, {
                        name: 'jose JWT claims',
                        value: { error: "ReferenceError: 'structuredClone' is not defined" },
                    })
                )
                    return 'jose JWT expectation changed. Review structuredClone compatibility';
                if (
                    !Array.isArray(node.value) ||
                    node.value[1]?.sub !== 'tuki' ||
                    node.value[1]?.iat !== 1700000000
                )
                    return 'Unexpected Node jose JWT result';
                continue;
            }
        }
        if (first[index] !== second[index])
            return `Output record ${index + 1} differs\nTuki: ${first[index]}\nNode: ${second[index]}`;
    }

    return null;
}
