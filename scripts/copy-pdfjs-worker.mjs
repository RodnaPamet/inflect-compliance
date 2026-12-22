#!/usr/bin/env node
/**
 * Copy pdf.js's worker into `public/` (Islestone module A31c; Islestone's
 * `scripts/pdfjs-assets.mjs`, sub-phase 4.4b, same licensor).
 *
 * The PM module's PDF preview runs pdf.js in the browser and its worker must
 * come from this app's own origin. This copies the installed `pdfjs-dist`'s
 * `build/pdf.worker.min.mjs` and its licence into
 * `public/vendor/pdfjs/<version>/`, named `.js` so it is served as a static
 * file, and removes any other version's folder. The two files are COMMITTED, as
 * Swagger UI's and tldraw's are: after bumping `pdfjs-dist`, set
 * `PDFJS_VERSION` in `src/lib/pm/files/pdf-assets.ts`, run
 * `npm run pdfjs:vendor` and commit the diff.
 * `tests/guards/pm-pdfjs-worker-vendored.test.ts` fails until it is done.
 */
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const packageFile = createRequire(import.meta.url).resolve('pdfjs-dist/package.json');
const installed = path.dirname(packageFile);
const { version } = JSON.parse(fs.readFileSync(packageFile, 'utf8'));

const vendor = path.join(ROOT, 'public', 'vendor', 'pdfjs');
const target = path.join(vendor, version);
fs.rmSync(vendor, { recursive: true, force: true });
fs.mkdirSync(target, { recursive: true });
fs.copyFileSync(path.join(installed, 'build', 'pdf.worker.min.mjs'), path.join(target, 'pdf.worker.min.js'));
fs.copyFileSync(path.join(installed, 'LICENSE'), path.join(target, 'LICENSE'));
console.log(`copied pdf.js ${version}'s worker into ${path.relative(ROOT, target)}`);
