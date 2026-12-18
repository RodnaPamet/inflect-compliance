/**
 * The collector image's powerpipe is only ever run as a one-shot CLI,
 * `powerpipe benchmark run`, and never as a server.
 *
 * It holds up the `.trivyignore` entries for CVE-2026-97044, -97047, -97048,
 * -97049 and -97053, exempted (owner decision, 2026-12-18) while no powerpipe
 * release is built with a fixed Go standard library and golang.org/x/net. The
 * flaws are in Go's HTTP and HTML handling; the exemption's reason is that the
 * binary serves nothing and is handed no untrusted HTTP to parse, so the
 * premise is a test, as `runtime-image-never-resumes-ftp.test.ts` is:
 *
 *   - every place the application runs powerpipe passes `benchmark run` first;
 *   - nothing in the image (Dockerfile, wrapper, smoke script) starts
 *     `powerpipe server` or `powerpipe service`;
 *   - the exemption names the powerpipe version it was judged against, so a
 *     version bump fails here until somebody decides whether the entries go.
 */
import * as fs from 'fs';
import * as path from 'path';

import { REPO_ROOT, repoRelativeFiles } from '../helpers/repo-files';

const CVES = [
    'CVE-2026-97044',
    'CVE-2026-97047',
    'CVE-2026-97048',
    'CVE-2026-97049',
    'CVE-2026-97053',
] as const;

/** The powerpipe release the exemption was judged against. */
const JUDGED_VERSION = 'v1.9.0';

const read = (rel: string) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');

/** Lines with shell comments removed. */
const codeLines = (text: string) =>
    text
        .split('\n')
        .map((l) => l.replace(/(^|\s)#.*$/, '').trim())
        .filter((l) => l.length > 0);

/** The argv arrays passed after a `'powerpipe'` executable name in TS source. */
export function powerpipeArgvs(source: string): string[] {
    const out: string[] = [];
    const re = /['"]powerpipe['"]\s*,\s*\[([^\]]*)\]/g;
    for (let m = re.exec(source); m; m = re.exec(source)) out.push(m[1]);
    return out;
}

/** An argv's first two literal words are `benchmark` then `run`. */
export function isBenchmarkRun(argv: string): boolean {
    return /^\s*['"]benchmark['"]\s*,\s*['"]run['"]/.test(argv);
}

/** A shell line starts powerpipe as a server. */
export function startsServer(line: string): boolean {
    return /\bpowerpipe(?:[-_]real)?["']?\s+(?:server|service)\b/.test(line)
        || /\$\{?REAL\}?["']?\s+(?:server|service)\b/.test(line);
}

const SRC_FILES = repoRelativeFiles().filter((f) => /^src\/.*\.tsx?$/.test(f));
const IMAGE_FILES = repoRelativeFiles().filter((f) => /^deploy\/collector\//.test(f));

describe('the collector runs powerpipe only as `benchmark run`', () => {
    it('finds the application call sites, so the check below checks something', () => {
        const sites = SRC_FILES.flatMap((f) => powerpipeArgvs(read(f)));
        expect(sites.length).toBeGreaterThanOrEqual(2);
    });

    it('every application call passes `benchmark run` first', () => {
        const bad = SRC_FILES.flatMap((f) =>
            powerpipeArgvs(read(f)).filter((a) => !isBenchmarkRun(a)).map((a) => `${f}: [${a.trim()}]`),
        );
        expect(bad).toEqual([]);
    });

    it('nothing in the image starts powerpipe as a server', () => {
        expect(IMAGE_FILES.length).toBeGreaterThan(0);
        const bad = IMAGE_FILES.flatMap((f) =>
            codeLines(read(f)).filter(startsServer).map((l) => `${f}: ${l}`),
        );
        expect(bad).toEqual([]);
    });
});

describe('the exemption is tied to the version it was judged against', () => {
    const ignore = read('.trivyignore');
    const dockerfile = read('deploy/collector/Dockerfile');
    const pinned = dockerfile.match(/^ARG POWERPIPE_VERSION=(\S+)$/m)?.[1];

    it('every exempted id is in .trivyignore with an expiry', () => {
        const entries = new Map(
            ignore
                .split('\n')
                .map((l) => l.trim().split(/\s+/))
                .filter((parts) => /^CVE-/.test(parts[0] ?? ''))
                .map((parts) => [parts[0], parts.slice(1).join(' ')] as const),
        );
        for (const cve of CVES) {
            expect(entries.get(cve)).toMatch(/^exp:\d{4}-\d{2}-\d{2}$/);
        }
    });

    it('the Dockerfile still pins the judged release; a bump decides the entries again', () => {
        // When powerpipe moves, read its build (`go version -m`) and either
        // delete the five entries (a fixed Go and x/net) or re-judge them and
        // move JUDGED_VERSION. Never move the constant alone.
        expect(pinned).toBe(JUDGED_VERSION);
    });
});

describe('the detectors', () => {
    it('reads an argv after the executable name', () => {
        expect(powerpipeArgvs(`exec('powerpipe', ['benchmark', 'run', id])`)).toHaveLength(1);
        expect(isBenchmarkRun(`'benchmark', 'run', id`)).toBe(true);
        expect(isBenchmarkRun(`'server', '--port', '9033'`)).toBe(false);
        expect(isBenchmarkRun(`'run', 'benchmark'`)).toBe(false);
    });

    it('sees a server start through the wrapper or the real binary', () => {
        expect(startsServer('powerpipe server --port 9033')).toBe(true);
        expect(startsServer('exec "${REAL}" service start')).toBe(true);
        expect(startsServer('exec "${REAL}" "$@"')).toBe(false);
        expect(startsServer('powerpipe benchmark run aws_compliance')).toBe(false);
    });
});
