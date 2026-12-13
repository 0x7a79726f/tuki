// META: {"upstreamManifest":"tests/node/url/manifest.json"}
import { runUpstream } from '../../upstream/node.mjs';

runUpstream(globalThis.__tukiUpstreamSource);
