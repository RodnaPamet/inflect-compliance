/**
 * The pdf.js worker a browser runs is the installed `pdfjs-dist`'s (Islestone
 * module A31c; Islestone's `tests/unit/files/pdfjs-assets.test.ts`, sub-phase
 * 4.4b, same licensor). The file is committed under `public/vendor/pdfjs/`, as
 * Swagger UI's are, so a bump that forgets `npm run pdfjs:vendor` would leave
 * the page with a library and a worker of two versions, which pdf.js refuses,
 * and `npm audit` reading a version nobody runs.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { PDF_WORKER_SRC, PDFJS_VERSION } from '@/lib/pm/files/pdf-assets';

import { REPO_ROOT } from '../helpers/repo-files';

const REVENDOR = 'Set PDFJS_VERSION in src/lib/pm/files/pdf-assets.ts, run `npm run pdfjs:vendor` and commit public/vendor/pdfjs/.';
const json = (file: string) => JSON.parse(readFileSync(file, 'utf8')) as { version: string; dependencies: Record<string, string> };

describe("pdf.js's worker", () => {
    it('is the installed version, the declared one and the one the preview asks for', () => {
        const declared = json(path.join(REPO_ROOT, 'package.json')).dependencies['pdfjs-dist'];
        const installed = json(require.resolve('pdfjs-dist/package.json')).version;
        expect({ REVENDOR, declared, installed }).toEqual({ REVENDOR, declared: PDFJS_VERSION, installed: PDFJS_VERSION });
    });

    it('is served as the package ships it, with its licence and no other version beside it', () => {
        const installed = path.dirname(require.resolve('pdfjs-dist/package.json'));
        const served = path.join(REPO_ROOT, 'public', PDF_WORKER_SRC);
        const same = (ours: string, theirs: string) => readFileSync(ours).equals(readFileSync(path.join(installed, theirs)));
        expect(readdirSync(path.join(REPO_ROOT, 'public/vendor/pdfjs'))).toEqual([PDFJS_VERSION]);
        expect({ REVENDOR, worker: same(served, 'build/pdf.worker.min.mjs'), licence: same(path.join(path.dirname(served), 'LICENSE'), 'LICENSE') }).toEqual({ REVENDOR, worker: true, licence: true });
    });
});
