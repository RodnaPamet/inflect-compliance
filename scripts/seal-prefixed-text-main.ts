/**
 * The process entry of `scripts/seal-prefixed-text.ts`. This file only runs it,
 * so the command can be imported by a test, and bundled by esbuild into
 * `dist/seal-prefixed-text.mjs` for the production image, which carries no
 * source tree and no `tsx`.
 */
import { main } from './seal-prefixed-text';

void main(process.argv.slice(2)).then((code) => process.exit(code));
