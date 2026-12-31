/**
 * A PDF is read from memory of its own.
 *
 * pdf.js 1.10, inside pdf-parse, takes the memory behind a Buffer from its first
 * byte. Node cuts a small Buffer out of a block it shares with others, so a PDF under
 * 32 KB handed over as it is parses only while another copy of it stands at the start
 * of that block. Otherwise the reader stops with "bad XRef entry", or reads what
 * stands there instead.
 *
 * Two files copy the bytes first, and only they name the library: the app's reader
 * (`src/app-layer/services/pdf-text.ts`) and the tests' (`tests/helpers/read-pdf.ts`).
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import { repoRelativeFiles, REPO_ROOT } from '../helpers/repo-files';

const READERS = ['src/app-layer/services/pdf-text.ts', 'tests/helpers/read-pdf.ts'];
/** An import, a `require` or an `import()` of the library, by any of its paths. */
const LOADS = /\b(?:from|import|require)\s*\(?\s*['"]pdf-parse(?:\/[^'"]*)?['"]/;
const SELF = path.relative(REPO_ROOT, __filename).split(path.sep).join('/');
const read = (file: string) => fs.readFileSync(path.join(REPO_ROOT, file), 'utf8');

describe('pdf-parse is given a copy of the bytes', () => {
    it('is loaded by the two readers alone', () => {
        const loads = repoRelativeFiles().filter((f) => f !== SELF && /^(src|tests|scripts|prisma|deploy)\/.*\.(ts|tsx|mts|cts|js|mjs|cjs)$/.test(f) && LOADS.test(read(f)));
        expect(loads).toEqual(READERS);
    });

    it('gets a Uint8Array copy from each of them', () => {
        expect(READERS.filter((f) => !/new Uint8Array\((?:file|bytes)\)/.test(read(f)))).toEqual([]);
    });

    it.each(["import pdfParse from 'pdf-parse/lib/pdf-parse.js';", "const p = require('pdf-parse');", "await import('pdf-parse')", 'import "pdf-parse/index.js";'])('sees %s', (line) => {
        expect(LOADS.test(line)).toBe(true);
    });
});
