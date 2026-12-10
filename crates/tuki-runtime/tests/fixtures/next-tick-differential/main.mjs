import { readFile } from 'node:fs/promises';
import { run } from './scenario.cjs';

run(readFile, import.meta.filename);
