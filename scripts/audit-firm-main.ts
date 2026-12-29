/**
 * The process entry of `scripts/audit-firm.ts`, bundled by
 * `scripts/build-worker.mjs` into `dist/audit-firm.mjs` for the production
 * image. The command module only exports, so a test can import it.
 */
import { main } from './audit-firm';

void main(process.argv.slice(2)).then((code) => process.exit(code));
