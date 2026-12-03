/**
 * The compiled `globals.css` parses under the strict CSS parser that
 * `next dev` uses.
 *
 * `next dev` bundles with Turbopack, which parses CSS with lightningcss and
 * REFUSES a malformed declaration: the whole stylesheet fails and every page
 * answers 500 in development. `next build --webpack` runs the postcss chain
 * alone, which passes the same declaration through without a word, so
 * neither the build nor any other check ever saw it.
 *
 * Tailwind writes those declarations itself. Its automatic source detection
 * reads every file git tracks, comments and prose included, and turns any
 * class-shaped string into a rule. A `text-` class whose arbitrary value
 * was `var(--brand-*)`, written in a design doc to name a family of
 * classes, became `color: var(--brand-*)`; a `bg-` class whose value was
 * `var(…)`, written in a test comment, became `background-color: var(…)`.
 * Both reached the dev server at once. (Even this comment avoids spelling
 * them as classes: Tailwind scans this file too.)
 * `globals.css` now keeps markdown out of the scan, but a comment in any
 * source file can still do it, so this compiles the sheet through the real
 * plugin chain and parses the output the way Turbopack does.
 *
 * A hit names the generated selector. Find the string that made it with
 * `git grep -F` on the class (the selector without its backslashes), and
 * reword it so it is no longer a class: the fix is in the source, never an
 * allowlist here.
 */
import { execFileSync } from 'node:child_process';
import * as path from 'node:path';
import { transform } from 'lightningcss';

const ROOT = path.resolve(__dirname, '../..');

interface Problem {
    message: string;
    line: number;
}

function strictParseProblems(css: string): Problem[] {
    const { warnings } = transform({
        filename: 'globals.css',
        code: Buffer.from(css),
        errorRecovery: true,
    });
    return warnings.map((w) => ({ message: w.message, line: w.loc.line }));
}

describe('compiled globals.css parses under the strict CSS parser', () => {
    // Compiled in a child process: `@tailwindcss/postcss` calls
    // `module.registerHooks()` on import, which Jest refuses (see
    // tests/helpers/compile-globals-css.mjs).
    let css = '';

    beforeAll(() => {
        css = execFileSync(
            process.execPath,
            [path.join(ROOT, 'tests/helpers/compile-globals-css.mjs')],
            { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
        );
    }, 180_000);

    it('compiles to something substantial (floor on the collector)', () => {
        // An empty or truncated compile parses cleanly and proves nothing.
        expect(css.length).toBeGreaterThan(50_000);
    });

    it('the parser refuses both shapes that broke next dev (control)', () => {
        // If these stop being refused, the check below is checking nothing.
        expect(strictParseProblems('.a { color: var(--brand-*); }')).not.toEqual([]);
        expect(strictParseProblems('.b { background-color: var(…); }')).not.toEqual([]);
        expect(strictParseProblems('.c { color: var(--brand-default); }')).toEqual([]);
    });

    it('every generated rule parses', () => {
        const lines = css.split('\n');
        const offenders = strictParseProblems(css).map(({ message, line }) => {
            // The parser points at the declaration; the selector is the
            // nearest line above it that opens a rule.
            let i = line - 1;
            while (i > 0 && !lines[i].includes('{')) i -= 1;
            const selector = (lines[i] ?? '').trim();
            const declaration = (lines[line - 1] ?? '').trim();
            return `${selector} ${declaration}  <- ${message}`;
        });
        if (offenders.length > 0) {
            throw new Error(
                'globals.css compiles to CSS that `next dev` cannot parse. Tailwind ' +
                    'generated these rules from class-shaped text in a file it scans; ' +
                    '`git grep -F` the class (selector minus backslashes) and reword it:\n  ' +
                    offenders.join('\n  '),
            );
        }
        expect(offenders).toEqual([]);
    });
});
