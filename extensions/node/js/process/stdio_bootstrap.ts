import { lazyModule } from 'tuki:core/lazy';
import { registerStdioFactory } from 'tuki:node/stdio-config';

const load = lazyModule<typeof import('tuki:node-stream/stdio')>('tuki:node-stream/stdio');
registerStdioFactory((fd) => load().createStdio(fd));

import { ipcChild } from 'tuki:node-stream/ops';
const loadIpc = lazyModule<typeof import('tuki:node-stream/ipc')>('tuki:node-stream/ipc');
const parent = ipcChild();
if (parent !== undefined) loadIpc().attachParent(parent);
