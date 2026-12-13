import { lazyModule } from 'tuki:core/lazy';
import { registerStdioFactory } from 'tuki:node/stdio-config';

const load = lazyModule<typeof import('tuki:node-stream/stdio')>('tuki:node-stream/stdio');
registerStdioFactory((fd) => load().createStdio(fd));
