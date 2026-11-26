import { build } from 'esbuild';
import { readdirSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

rmSync('.test', { recursive: true, force: true });
const files = readdirSync('tests').filter(f => f.endsWith('.test.ts'));
await build({ entryPoints: files.map(f => `tests/${f}`), outdir: '.test', outExtension: { '.js': '.mjs' }, bundle: true, platform: 'node', format: 'esm', packages: 'external', logLevel: 'warning' });
process.exit(spawnSync(process.execPath, ['--test', ...files.map(f => `.test/${f.replace('.ts', '.mjs')}`)], { stdio: 'inherit' }).status ?? 1);
