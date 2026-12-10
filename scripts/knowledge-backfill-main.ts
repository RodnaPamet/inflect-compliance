/**
 * The process entry of the knowledge backfill command. Everything it does is
 * `scripts/knowledge-backfill.ts`; this file only runs it, so the command
 * module can be imported by a test, and bundled by esbuild into
 * `dist/knowledge-backfill.mjs` for the production image, which carries no
 * source tree and no `tsx`.
 */
import { main } from './knowledge-backfill';

void main(process.argv.slice(2)).then((code) => process.exit(code));
