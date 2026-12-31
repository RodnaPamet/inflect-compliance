/**
 * The process entry of the move to the files bucket. Everything it does is
 * `scripts/files-to-bucket.ts`; this file only runs it, so the program can be
 * imported by a test, and bundled by esbuild into `dist/files-to-bucket.mjs` for
 * the production image, which carries no source tree and no `tsx`.
 */
import { main } from './files-to-bucket';

void main(process.argv.slice(2)).then((code) => process.exit(code));
