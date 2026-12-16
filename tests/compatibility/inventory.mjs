import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { cacheRoot, command, sourcePin, verifySource } from './sources.mjs';
import { verifyWptTools } from './wpt-tools.mjs';
import { root } from '../runner/runtimes.mjs';

export function hash(value) {
    return createHash('sha256').update(value).digest('hex');
}

// Upstream Node tests are named `test-<subsystem>-<detail>`, so a group matches the
// subsystem at the start of the name. Matching anywhere would count, for example,
// test-http-buffer-sanity.js as Buffer and test-require-resolve-paths.js as Path.
// Benchmark tests are named after the module whose benchmarks they run.
const nodeGroups = [
    ['buffer', /^(?:buffer|blob)(?:-|$)/],
    ['console', /^console(?:-|$)/],
    ['assert', /^assert(?:-|$)/],
    ['path', /^path(?:-|$)/],
    ['os', /^os(?:-|$)/],
    ['url and querystring', /^(?:url|urlpattern|whatwg-url|querystring)(?:-|$)/],
    ['filesystem', /^(?:fs|file|dir|glob)(?:-|$)/],
    ['crypto', /^(?:crypto|webcrypto)(?:-|$)/],
    ['events', /^(?:events?|eventtarget|eventemitter|event-emitter|whatwg-events)(?:-|$)/],
    ['timers', /^(?:timers?|immediate)(?:-|$)/],
    ['process', /^(?:process|next-tick)(?:-|$)/],
    ['streams', /^(?:stream\d?|streams|readable|writable|duplex|transform|webstreams?)(?:-|$)/],
    [
        'streams',
        /^whatwg-(?:webstreams|readablestream|readablebytestream\w*|writablestream|transformstream)(?:-|$)/,
    ],
    ['http, https and http2', /^(?:https?|http2|fetch|undici|whatwg-headers)(?:-|$)/],
    ['tls', /^tls(?:-|$)/],
    ['dns', /^dns(?:-|$)/],
    ['networking', /^(?:net|socket|tcp-wrap|udp|dgram|pipe)(?:-|$)/],
    ['child processes', /^(?:child-process|spawn|fork|exec)(?:-|$)/],
    ['worker threads', /^worker(?:-|$)/],
    ['module loading', /^(?:module|require|import|esm|cjs|async-loader-hooks)(?:-|$)/],
    ['async hooks', /^(?:async-hooks|async-context|async-local-storage|async-wrap)(?:-|$)/],
    ['vm', /^vm(?:-|$)/],
];

export function nodeGroup(file) {
    const subsystem = path.posix
        .basename(file)
        .replace(/^test-/, '')
        .replace(/^benchmark-/, '')
        .replace(/\.[cm]?js$/, '');

    return (
        nodeGroups.find(([, pattern]) => pattern.test(subsystem))?.[0] ?? 'other runtime behavior'
    );
}

const runtimeStandards = [
    ['Web IDL', /^webidl\//],
    ['URL', /^url\//],
    ['URLPattern', /^urlpattern\//],
    ['Encoding', /^encoding\//],
    ['Events and abort signals', /^dom\/(?:events|abort)\//],
    ['Structured cloning', /^html\/webappapis\/structured-clone\//],
    ['Web Crypto', /^WebCryptoAPI\//],
    ['Streams', /^streams\//],
    ['Blob and File', /^FileAPI\//],
    ['Fetch', /^(?:fetch|cors)\//],
    ['MIME Sniffing', /^mimesniff\//],
    ['WebSocket', /^websockets\//],
    ['Timers', /^html\/webappapis\/timers\//],
    [
        'Performance',
        /^(?:hr-time|performance-timeline|user-timing|resource-timing|longtask-timing|timing-entrytypes-registry)\//,
    ],
    ['Compression Streams', /^compression\//],
    ['Console', /^console\//],
    ['WebAssembly', /^(?:wasm|WebAssembly)\//],
    ['Messaging', /^webmessaging\//],
    ['EventSource', /^eventsource\//],
    ['WebTransport', /^webtransport\//],
    ['Scheduling', /^(?:scheduler|web-locks)\//],
];

const browserStandards =
    /^(?:css|css-fonts|cssom|cssom-view|dom|html|svg|mathml|webgl|webgpu|webxr|webdriver|webdriver-bidi|uievents|pointerevents|touch-events|screen-orientation|screen-capture|fullscreen|intersection-observer|resize-observer|navigation-api|history|webaudio|audio-output|mediacapture-streams|mediacapture-record|encrypted-media|media-source|webcodecs|service-workers|workers|worklets|storage|IndexedDB|cookies|credential-management|permissions-policy|permissions|payment-request|web-animations|selection|editing|content-security-policy|reporting|secure-contexts|mixed-content|upgrade-insecure-requests|referrer-policy|shadow-dom|xhr|webrtc|trusted-types|scroll-animations|custom-elements|speculation-rules|webnn|core-aam|bluetooth|html-aam|client-hints|domparsing|soft-navigation-heuristics|connection-allowlist|layout-instability|fedcm|encoding-detection|largest-contentful-paint|webvtt|event-timing|preload|navigation-timing|signed-exchange|clipboard-apis|paint-timing|long-animation-frame|cookiestore|webauthn|webstorage|close-watcher|element-timing|loading|container-timing|import-maps|sanitizer-api|storage-access-api|webrtc-encoded-transform|focus|wai-aria|domxpath|device-bound-session-credentials|digital-credentials|webusb|inert|orientation-event|web-bundle|input-events|scroll-to-text-fragment|subresource-integrity|notifications|geolocation|animation-worklet|mediacapture-image|accname|document-picture-in-picture|requestidlecallback|visual-viewport|mediacapture-insertable-streams|secure-payment-confirmation|pointerlock|quirks|forced-colors-mode|picture-in-picture|screen-wake-lock|speech-api|battery-status|beacon|orientation-sensor|accelerometer|gyroscope|magnetometer|generic-sensor|background-fetch|background-sync|badging|compute-pressure|content-index|deprecation-reporting|intervention-reporting|device-memory|file-system-access|fs|gpc|measure-memory|media-capabilities|netinfo|periodic-background-sync|permissions-request|permissions-revoke|push-api|savedata|serial|server-timing|shape-detection|ua-client-hints|web-based-payment-handler|webhid)\//;

// The execution environment of each upstream variant URL. Window and jsshell variants
// run on the main thread. Dedicated worker variants run in the runtime's native Worker.
export function wptVariantEnvironment(url) {
    const pathname = url.replace(/[?#].*$/, '');

    if (/\.any\.html$/.test(pathname)) return 'window';
    if (/\.any\.js$/.test(pathname)) return 'jsshell';
    if (/\.any\.worker\.html$/.test(pathname)) return 'dedicatedworker';
    if (/\.any\.worker-module\.html$/.test(pathname)) return 'dedicatedworker-module';
    // Shared, service, and ShadowRealm workers, and module window documents.
    if (/\.any\.[\w-]+\.html$/.test(pathname)) return 'browser';
    if (/\.worker\.(?:html|js)$/.test(pathname)) return 'dedicatedworker-file';

    return 'document';
}

const environmentLabels = {
    window: 'window variant in a standalone shell projection',
    jsshell: 'standalone shell',
    dedicatedworker: 'dedicated Worker',
    'dedicatedworker-module': 'module dedicated Worker',
    'dedicatedworker-file': 'dedicated Worker',
};

export function wptRunnableEnvironment(environment) {
    return Object.hasOwn(environmentLabels, environment);
}

function wptEnvironments(file, variants) {
    const urls = variants.length ? variants.map(([url]) => url ?? file) : [file];

    return [...new Set(urls.map(wptVariantEnvironment))];
}

export function wptEnvironmentLabel(file, variants) {
    return [
        ...new Set(
            wptEnvironments(file, variants)
                .filter(wptRunnableEnvironment)
                .map((environment) => environmentLabels[environment]),
        ),
    ].join(', ');
}

export function wptRelevance(file, type, variants = []) {
    // Language conformance belongs to LibJS. Preserve the upstream inventory,
    // including Test262's harness files, without counting it as Web API coverage.
    if (type === 'test262' || /^(?:third_party\/test262|js|bigint)\//.test(file)) {
        return {
            group: 'ECMAScript',
            applicability: 'not-applicable',
            reason: 'JavaScript language conformance is owned by upstream LibJS',
        };
    }
    if (
        ['reftest', 'print-reftest', 'manual', 'visual', 'wdspec', 'crashtest', 'aamtest'].includes(
            type,
        )
    ) {
        return {
            group: file.split('/')[0],
            applicability: 'not-applicable',
            reason: `Upstream ${type} requires rendering, accessibility APIs, browser automation, or manual interaction`,
        };
    }
    if (/^infrastructure\//.test(file)) {
        return {
            group: 'infrastructure',
            applicability: 'not-applicable',
            reason: 'Self-tests of the WPT harness, server, and browser test assumptions',
        };
    }
    const standard = runtimeStandards.find(([, pattern]) => pattern.test(file))?.[0];
    // The manifest lists every variant URL. A test that runs only in documents or in
    // browser-only workers needs a browsing context that a runtime does not have.
    if (!wptEnvironments(file, variants).some(wptRunnableEnvironment)) {
        return {
            group: standard ?? file.split('/')[0],
            applicability: 'not-applicable',
            reason: 'Upstream metadata requires an HTML document or a browser-only worker',
        };
    }
    if (standard) return { group: standard, applicability: 'applicable' };
    if (browserStandards.test(file)) {
        return {
            group: file.split('/')[0],
            applicability: 'not-applicable',
            reason: 'Browser document, browsing context, rendering, or browser host subsystem',
        };
    }

    return {
        group: file.split('/')[0],
        applicability: 'review',
        reason: 'Standalone-runtime relevance has not been reviewed; included in provisional denominator',
    };
}

export function manifestFiles(manifest) {
    const entries = [];

    function visit(tree, prefix, type) {
        for (const [name, value] of Object.entries(tree)) {
            const file = prefix ? `${prefix}/${name}` : name;
            if (Array.isArray(value)) {
                if (type !== 'support') entries.push({ file, type, variants: value.slice(1) });
            } else {
                visit(value, file, type);
            }
        }
    }

    for (const [type, tree] of Object.entries(manifest.items)) visit(tree, '', type);
    return entries.sort((left, right) => left.file.localeCompare(right.file, 'en'));
}

async function nodeInventory(directory) {
    const listing = JSON.parse(
        await command(
            'python3',
            [path.join(root, 'tests/compatibility/node-inventory.py'), directory],
            { env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } },
        ),
    );
    if (listing.errors.length) {
        throw new Error(`Official Node inventory failed: ${JSON.stringify(listing.errors)}`);
    }

    const entries = [];
    for (const item of listing.entries) {
        const source = await fs.readFile(path.join(directory, item.file), 'utf8');
        const flags =
            source
                .match(/\/\/\s+Flags:(.*)/)?.[1]
                .trim()
                .split(/\s+/)
                .filter(Boolean) ?? [];
        const environment = source.match(/\/\/\s+Env:(.*)/)?.[1].trim() ?? '';
        const native = /^(?:test\/(?:addons|js-native-api|node-api|embedding|cctest|ffi)\/)/.test(
            item.file,
        );
        const internals =
            /(?:%[A-Z]\w*\(|--allow-natives-syntax|internalBinding\()/.test(source) ||
            /test-(?:internal-|v8-)/.test(item.file);
        let reason;
        if (native) reason = 'Node native ABI, embedding, or native-addon build contract';
        else if (internals) reason = 'Node or V8 private implementation test';
        entries.push({
            ...item,
            id: `node/${item.file}`,
            suite: 'node',
            group: nodeGroup(item.file),
            applicability: reason ? 'not-applicable' : 'applicable',
            ...(reason ? { reason } : {}),
            sha256: hash(source),
            flags: [...item.additionalFlags, ...flags],
            environment,
        });
    }

    // Native tests are not all registered by tools/test.py. Keep their translation
    // units accounted for without treating fixture/support source as test cases.
    const nativeFiles = (
        await command('git', ['ls-files', 'test/cctest', 'test/fuzzers'], {
            cwd: directory,
        })
    )
        .split('\n')
        .filter((file) => /\.(?:cc|cpp|c)$/.test(file));
    for (const file of nativeFiles) {
        entries.push({
            id: `node/${file}`,
            file,
            suite: 'node',
            group: 'native implementation',
            applicability: 'not-applicable',
            reason: 'Native Node implementation or fuzzing entrypoint',
            sha256: hash(await fs.readFile(path.join(directory, file))),
            flags: [],
        });
    }

    return {
        entries,
        method: 'Pinned tools/test.py TestRepository and suite ListTests; native test translation units separately',
    };
}

async function wptInventory(directory) {
    const manifestPath = path.join(path.dirname(directory), 'wpt-manifest.json');
    // The upstream generator reads metadata, test types, environments, and variants.
    // Do not replace this with discovery based only on filename suffixes.
    await command(
        'python3',
        [
            path.join(root, 'tests/compatibility/wpt-manifest.py'),
            directory,
            manifestPath,
            await verifyWptTools(cacheRoot),
        ],
        { cwd: directory },
    );
    const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
    const entries = [];

    for (const item of manifestFiles(manifest)) {
        const relevance = wptRelevance(item.file, item.type, item.variants);
        entries.push({
            ...item,
            ...relevance,
            id: `wpt/${item.file}`,
            suite: 'wpt',
            sha256: hash(await fs.readFile(path.join(directory, item.file))),
            environment: wptEnvironmentLabel(item.file, item.variants) || 'browser only',
        });
    }

    return {
        entries,
        method: `Official WPT manifest v${manifest.version}; file units with upstream URL variants retained`,
        manifestSha256: hash(await fs.readFile(manifestPath)),
    };
}

export async function inventory(suite) {
    const pin = await sourcePin(suite);
    const directory = await verifySource(pin);
    const result =
        suite === 'node' ? await nodeInventory(directory) : await wptInventory(directory);
    result.entries.sort((left, right) => left.id.localeCompare(right.id, 'en'));
    if (new Set(result.entries.map((entry) => entry.id)).size !== result.entries.length) {
        throw new Error('Duplicate upstream inventory identifiers');
    }

    const files = await command('git', ['ls-files'], {
        cwd: directory,
        maxOutput: 64 * 1024 * 1024,
    });
    return {
        schemaVersion: 1,
        source: pin,
        ...result,
        sourceFileCount: files.split('\n').length,
        digest: hash(JSON.stringify(result.entries)),
    };
}
