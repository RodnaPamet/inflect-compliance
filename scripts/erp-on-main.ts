/**
 * The process entry of `scripts/erp-on.ts`, bundled by
 * `scripts/build-worker.mjs` into `dist/erp-on.mjs` for the production
 * image. The command module only exports, so a test can import it.
 */
import { main } from './erp-on';

void main(process.argv.slice(2)).then((code) => process.exit(code));
