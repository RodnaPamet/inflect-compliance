/**
 * The process entry of `scripts/file-store-probe.ts`. This file only runs it,
 * so the command can be imported by a test, and bundled by esbuild into
 * `dist/file-store-probe.mjs` for the production image, which carries no source
 * tree and no `tsx`.
 */
import { main } from './file-store-probe';

void main().then((code) => process.exit(code));
