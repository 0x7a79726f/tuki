import { spawn } from 'node:child_process';

const child = spawn('git', ['status']);

child.stdout.pipe(process.stdout);
child.stderr.pipe(process.stderr);

child.on('close', (code) => {
    console.log('Exited:', code);
});
