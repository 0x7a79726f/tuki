import { lazyModule } from 'tuki:core/lazy';
import { defineGlobal } from 'tuki:core/bootstrap';
import { CompressionStream, DecompressionStream } from 'tuki:node-stream/compression';
import { registerStdioFactory } from 'tuki:node/stdio-config';

const load = lazyModule<typeof import('tuki:node-stream/stdio')>('tuki:node-stream/stdio');
registerStdioFactory((fd) => load().createStdio(fd));

import { ipcChild } from 'tuki:node-stream/ops';
const loadIpc = lazyModule<typeof import('tuki:node-stream/ipc')>('tuki:node-stream/ipc');
const parent = ipcChild();
if (parent !== undefined) loadIpc().attachParent(parent);

// Node exposes these as globals. The classes load zlib only when a stream is constructed.
defineGlobal('CompressionStream', CompressionStream);
defineGlobal('DecompressionStream', DecompressionStream);
