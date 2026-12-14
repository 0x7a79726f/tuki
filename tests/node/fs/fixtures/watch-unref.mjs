import fs from 'node:fs';

// A non-persistent watcher must not keep the process running.
fs.watch(process.argv[2], { persistent: false });
fs.watchFile(process.argv[2], { persistent: false }, () => {});
