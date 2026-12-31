/**
 * Ceilings on the ways round the type checker, the lint rules and the
 * source guards, in `src/`.
 *
 * `as any` is held at zero by `no-explicit-any-ratchet.test.ts`. The other
 * escapes had no ceiling, and they grew: a forced conversion through
 * `unknown`, an `eslint-disable` directive, and a `guardrail-allow:` pragma
 * that exempts a line from a guard in `tests/`. Each can be right, and each
 * is a place where a check that would have spoken was told not to. This file
 * does not judge any one of them. It only refuses MORE of them.
 *
 * ## Policy
 *
 *   • `CEILINGS` below is the most of each that `src/` may hold. A diff that
 *     adds one fails here, naming the files that hold the most.
 *   • A ceiling only moves DOWN. When a diff removes some, it lowers the
 *     ceiling in the same diff. The slack sentinel fails once a count sits more
 *     than `SLACK` below its ceiling, so unused room cannot pile up for the
 *     next diff to spend without anybody seeing it.
 *   • `SLACK` is small but not 0: unlike the assertion-reach ratchets, these
 *     counts move with ordinary feature work, and a removal should not turn an
 *     unrelated pull request red.
 *
 * ## How to fix a failure
 *
 *   1. A forced conversion (`x as unknown as T`): type the value properly, or
 *      narrow it with a type guard or a schema parse.
 *   2. An `eslint-disable`: fix what the rule reported. A rule that is wrong
 *      for a whole folder is a change to `eslint.config.mjs`, reviewed there.
 *   3. A `guardrail-allow:`: bound the read, or hoist the query, as the guard's
 *      own message says.
 *   4. Raising a ceiling is a decision for the owner, never a fix.
 *
 * Comments are not code: a conversion is counted in code only (`codeOf`), and
 * a directive or a pragma only where a comment opens with it (`commentsOf`), so
 * prose that NAMES one is not counted.
 */
import * as fs from 'fs';

import { repoFiles, repoRelative } from '../helpers/repo-files';
import { codeOf, commentsOf } from '../helpers/source-blocks';

interface Escape {
    readonly label: string;
    /** Which text of a file the pattern is matched against. */
    readonly view: 'code' | 'comments';
    readonly pattern: RegExp;
}

const ESCAPES: readonly Escape[] = [
    {
        label: 'as unknown as',
        view: 'code',
        pattern: /\bas\s+unknown\s+as\b/g,
    },
    {
        label: 'eslint-disable',
        view: 'comments',
        // A directive opens its comment: `// eslint-disable-next-line …`,
        // `/* eslint-disable … */`. A sentence that mentions one does not.
        pattern: /(?:\/\/|\/\*+)[ \t]*eslint-disable(?:-next-line|-line)?(?![\w-])/g,
    },
    {
        label: 'guardrail-allow',
        view: 'comments',
        pattern: /(?:\/\/|\/\*+)[ \t]*guardrail-allow:/g,
    },
];

/**
 * The most of each escape `src/` may hold. Only ever lowered.
 *
 * History:
 *   • 2026-12-31: first ceilings, at the counts on `main` that day (at 9abaeedd).
 *   • 2027-01-01: `eslint-disable` 242 → 231, with the filter picker and its pills written anew.
 *   • 2027-01-01: `eslint-disable` 231 → 225, with the combobox written anew.
 */
const CEILINGS: Readonly<Record<string, number>> = {
    'as unknown as': 505,
    'eslint-disable': 225,
    'guardrail-allow': 412,
};

/** How far a count may sit below its ceiling before the ceiling must follow. */
const SLACK = 5;

const FILES = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] });

function countIn(text: string, pattern: RegExp): number {
    return (text.match(new RegExp(pattern.source, 'g')) ?? []).length;
}

/** Per escape: the total, and the count in each file that holds any. */
function measure(): Map<string, { total: number; byFile: Map<string, number> }> {
    const out = new Map<string, { total: number; byFile: Map<string, number> }>();
    for (const e of ESCAPES) out.set(e.label, { total: 0, byFile: new Map() });

    for (const file of FILES) {
        const src = fs.readFileSync(file, 'utf-8');
        const views = { code: codeOf(src), comments: commentsOf(src) };
        for (const e of ESCAPES) {
            const n = countIn(views[e.view], e.pattern);
            if (n === 0) continue;
            const m = out.get(e.label)!;
            m.total += n;
            m.byFile.set(repoRelative(file), n);
        }
    }
    return out;
}

const measured = measure();

describe('escapes from the type and lint rules stay under their ceilings', () => {
    it('reads the source files', () => {
        // An empty population would pass every ceiling while checking nothing.
        expect(FILES.length).toBeGreaterThan(1000);
    });

    it('names a ceiling for every escape, and an escape for every ceiling', () => {
        expect(Object.keys(CEILINGS).sort()).toEqual(ESCAPES.map((e) => e.label).sort());
    });

    it.each(ESCAPES.map((e) => e.label))('%s does not rise above its ceiling', (label) => {
        const { total, byFile } = measured.get(label)!;
        const ceiling = CEILINGS[label];
        if (total > ceiling) {
            const top = [...byFile.entries()]
                .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
                .slice(0, 15)
                .map(([f, n]) => `  ${n}  ${f}`);
            throw new Error(
                [
                    `"${label}" rose to ${total} in src/ (ceiling ${ceiling}).`,
                    `Remove the one this diff added; see the header of this file for how.`,
                    `Files holding the most:`,
                    ...top,
                ].join('\n'),
            );
        }
        expect(total).toBeLessThanOrEqual(ceiling);
    });

    it.each(ESCAPES.map((e) => e.label))('%s ceiling follows the count down', (label) => {
        const { total } = measured.get(label)!;
        const ceiling = CEILINGS[label];
        if (ceiling - total > SLACK) {
            throw new Error(
                `"${label}" is at ${total}, ${ceiling - total} below its ceiling of ${ceiling}. ` +
                    `Lower CEILINGS['${label}'] to ${total} in this diff, with a History line.`,
            );
        }
        expect(ceiling - total).toBeLessThanOrEqual(SLACK);
    });
});

describe('the patterns count escapes, not sentences', () => {
    const count = (label: string, src: string): number => {
        const e = ESCAPES.find((x) => x.label === label)!;
        return countIn(e.view === 'code' ? codeOf(src) : commentsOf(src), e.pattern);
    };

    it('counts a forced conversion in code', () => {
        expect(count('as unknown as', 'const x = y as unknown as Foo;\n')).toBe(1);
        expect(count('as unknown as', 'const x = (y as\n  unknown as Foo);\n')).toBe(1);
    });

    it('does not count a forced conversion named in a comment', () => {
        expect(count('as unknown as', '// never write y as unknown as Foo\nconst a = 1;\n')).toBe(0);
    });

    it('counts each form of eslint directive', () => {
        const src = [
            '// eslint-disable-next-line no-console',
            'console.log(1); // eslint-disable-line no-console',
            '/* eslint-disable no-console */',
            '/** eslint-disable */',
        ].join('\n');
        expect(count('eslint-disable', src)).toBe(4);
    });

    it('does not count a directive a sentence mentions, or the re-enable', () => {
        const src = [
            '// The old code carried an eslint-disable here; it is gone.',
            '/* eslint-enable no-console */',
            'const s = "// eslint-disable-next-line";',
        ].join('\n');
        expect(count('eslint-disable', src)).toBe(0);
    });

    it('counts a guardrail-allow pragma and not a mention of one', () => {
        expect(count('guardrail-allow', '// guardrail-allow: unbounded — a fixed list\n')).toBe(1);
        expect(count('guardrail-allow', '// see the guardrail-allow: rule in the guard\n')).toBe(0);
    });
});
