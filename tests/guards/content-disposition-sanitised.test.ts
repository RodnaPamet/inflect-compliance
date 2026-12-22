/**
 * No route hand-builds a `Content-Disposition` filename.
 *
 * Seventeen sites interpolated a filename into `attachment; filename="${x}"`
 * and exactly ONE sanitised it. That ratio is the argument for a structural
 * guard rather than a behavioural one: the defect is not that any single route
 * was written wrong, it is that writing the next one correctly depended on
 * noticing what the sixteenth did.
 *
 * The dangerous characters are `"` (closes the quoted-string, so the rest of a
 * user-chosen name parses as further header parameters) and CR/LF (terminates
 * the header line — response splitting).
 *
 * @see src/lib/http/content-disposition.ts
 * @see tests/unit/content-disposition.test.ts — the behavioural half
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

// #2246 Class A — `codeOf` masks comments at the READ SEAM, so this guard can
// no longer be satisfied by a COMMENT naming the thing its assertion is about.
// EVERY read here is wrapped because every path this file reads is a
// TypeScript-alike — re-derived per file, not assumed from the directory — so
// there is no second language needing its own reader. String literals are KEPT.
import { codeOf, functionBodyOf } from '../helpers/source-blocks';

const ROOT = path.resolve(__dirname, '../..');
const SRC = path.join(ROOT, 'src');

function walk(dir: string, out: string[] = []): string[] {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) {
            if (e.name === 'node_modules' || e.name === '.next') continue;
            walk(p, out);
        } else if (/\.tsx?$/.test(e.name)) out.push(p);
    }
    return out;
}

const stripComments = (s: string) =>
    codeOf(s);

/**
 * `filename="${…}"` in a template literal — the exact shape that shipped
 * sixteen times. Deliberately also catches S3's `ResponseContentDisposition`,
 * which is the same injection laundered through a presigned URL: S3 echoes
 * the value back as a real `Content-Disposition` header, served from the
 * bucket's origin. A grep for the header NAME alone misses it, and did.
 */
const RAW_INTERPOLATION = /filename="\$\{/;

const ALLOWED: Record<string, string> = {
    'src/lib/http/content-disposition.ts':
        'The builder itself — the one place the quoting may be written by hand.',
};

describe('Content-Disposition filenames go through the shared builder', () => {
    const files = walk(SRC);

    it('no file interpolates a filename into the header by hand', () => {
        const offenders = files
            .filter((f) => {
                const rel = path.relative(ROOT, f);
                if (ALLOWED[rel]) return false;
                return RAW_INTERPOLATION.test(stripComments(codeOf(fs.readFileSync(f, 'utf8'))));
            })
            .map((f) => path.relative(ROOT, f));

        expect({ offenders }).toEqual({ offenders: [] });
    });

    it('the sanitiser still removes both dangerous character classes', () => {
        // A "simplification" that dropped either replace would leave the
        // helper looking correct at every call site while reopening the hole
        // at all of them at once — the cost of centralising.
        const src = codeOf(fs.readFileSync(
            path.join(SRC, 'lib/http/content-disposition.ts'),
            'utf8',
        ));
        // Read in the sanitiser's own body: the header beside it (A31b) names the
        // same range, and must not stand in for a lost replace here.
        // Non-printable ASCII → placeholder. This is the CR/LF defence.
        expect(functionBodyOf(src, 'sanitizeContentDispositionFilename')).toMatch(/\\x20-\\x7E/);
        // The quote that would end the quoted-string.
        expect(functionBodyOf(src, 'sanitizeContentDispositionFilename')).toMatch(/replace\(\/"\/g/);
    });

    it('every carve-out still exists and carries a reason', () => {
        for (const [rel, reason] of Object.entries(ALLOWED)) {
            expect(fs.existsSync(path.join(ROOT, rel))).toBe(true);
            expect(reason.length).toBeGreaterThan(20);
        }
    });
});
