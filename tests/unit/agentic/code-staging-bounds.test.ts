/**
 * What goes into a code sandbox and what comes back out are bounded, and a
 * bound is never a silent cut.
 *
 * `code-staging.ts` builds the tar a code call stages on stdin and parses the
 * tar `code-runner collect` writes back. The design's limits
 * (`docs/agent-code-execution-design.md`, "The tool"): a program of at most
 * 64 KiB, at most ten inputs, stdout and stderr at most 64 KiB each, at most
 * ten output files and 5 MiB in total.
 *
 * Step 1's "done when" for this module: an over-cap output is CUT and FLAGGED,
 * never read whole. The parser's evidence that it did not read an oversized
 * member is structural: the member's data is ABSENT from the archive, so a
 * parser that tried to read it would report an incomplete archive rather than
 * the over-budget reason it reports. The transport's half of the same
 * property is in `openshell-exec-stdin-and-bounds.test.ts`.
 *
 * The image's half of the protocol is exercised by `deploy/code-runner/
 * smoke.sh`, and the two sides were checked against each other when this was
 * written: the parser read the real `collect` output and its SHA-256s matched
 * Python's.
 *
 * @module unit/agentic/code-staging-bounds
 */
import { createHash } from 'node:crypto';

import {
    CODE_INPUT_MAX_BYTES,
    CODE_INPUT_MAX_FILES,
    CODE_OUTPUT_MAX_BYTES,
    CODE_OUTPUT_MAX_FILES,
    CODE_PROGRAM_MAX_BYTES,
    CODE_READBACK_STDOUT_LIMIT_BYTES,
    CODE_READBACK_TAR_MAX_BYTES,
    CODE_STAGING_MAX_BYTES,
    CODE_STREAM_LIMIT_BYTES,
    CodeStagingRefusedError,
    READBACK_TRUNCATED_MARKER,
    buildStagingTar,
    buildTar,
    parseReadBack,
} from '@/lib/agentic/openshell/code-staging';
import { MAX_EXEC_STDIN_BYTES } from '@/lib/agentic/openshell/transport';

const BLOCK = 512;
const b64 = (b: Buffer) => b.toString('base64');
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

/** The members of a ustar archive as `[name, content]`, read the plain way. */
function members(tar: Buffer): Array<[string, string]> {
    const out: Array<[string, string]> = [];
    for (let off = 0; off + BLOCK <= tar.length; ) {
        const h = tar.subarray(off, off + BLOCK);
        if (h.every((x) => x === 0)) break;
        const name = h.subarray(0, 100).toString('utf8').split('\0')[0];
        const size = parseInt(h.subarray(124, 136).toString('ascii').split('\0')[0], 8);
        out.push([name, tar.subarray(off + BLOCK, off + BLOCK + size).toString('utf8')]);
        off += BLOCK + Math.ceil(size / BLOCK) * BLOCK;
    }
    return out;
}

/** Rewrite one header field of the member at `index` and fix the checksum. */
function patch(tar: Buffer, index: number, edit: (h: Buffer) => void): Buffer {
    const out = Buffer.from(tar);
    let off = 0;
    for (let i = 0; i < index; i++) {
        const size = parseInt(out.subarray(off + 124, off + 136).toString('ascii').split('\0')[0], 8);
        off += BLOCK + Math.ceil(size / BLOCK) * BLOCK;
    }
    const h = out.subarray(off, off + BLOCK);
    edit(h);
    h.fill(0x20, 148, 156);
    let sum = 0;
    for (const x of h) sum += x;
    h.write(sum.toString(8).padStart(6, '0'), 148, 6, 'ascii');
    h[154] = 0;
    return out;
}

const file = (name: string, content: string | Buffer) => ({
    name,
    content: typeof content === 'string' ? Buffer.from(content) : content,
});

describe('the limits are the design\'s, and fit the transport', () => {
    it('program 64 KiB, streams 64 KiB, ten inputs, ten outputs, 5 MiB out', () => {
        expect({
            program: CODE_PROGRAM_MAX_BYTES,
            stream: CODE_STREAM_LIMIT_BYTES,
            inputs: CODE_INPUT_MAX_FILES,
            outputs: CODE_OUTPUT_MAX_FILES,
            outputBytes: CODE_OUTPUT_MAX_BYTES,
        }).toEqual({ program: 65536, stream: 65536, inputs: 10, outputs: 10, outputBytes: 5 * 1024 * 1024 });
    });

    it('staging never exceeds what one exec may carry on stdin', () => {
        expect(CODE_STAGING_MAX_BYTES).toBeLessThanOrEqual(MAX_EXEC_STDIN_BYTES);
    });

    it('the read-back stdout limit holds the largest archive collect can write, base64-encoded', () => {
        expect(CODE_READBACK_STDOUT_LIMIT_BYTES).toBeGreaterThanOrEqual(Math.ceil(CODE_READBACK_TAR_MAX_BYTES / 3) * 4);
    });
});

describe('staging: refused on the input, never cut to fit', () => {
    const refusal = (f: () => unknown) => {
        try {
            f();
        } catch (e) {
            return e instanceof CodeStagingRefusedError ? e.reason : `other: ${String(e)}`;
        }
        return 'staged';
    };

    it.each([
        ['an empty program', { program: '', inputs: [] }, 'PROGRAM_EMPTY'],
        ['a program one byte over', { program: 'x'.repeat(CODE_PROGRAM_MAX_BYTES + 1), inputs: [] }, 'PROGRAM_TOO_LARGE'],
        [
            'eleven inputs',
            { program: 'p', inputs: Array.from({ length: 11 }, (_, i) => file(`i${i}`, '{}')) },
            'TOO_MANY_INPUTS',
        ],
        ['a .. name', { program: 'p', inputs: [file('..', '{}')] }, 'INPUT_NAME_INVALID'],
        ['a path name', { program: 'p', inputs: [file('a/b', '{}')] }, 'INPUT_NAME_INVALID'],
        ['a hidden name', { program: 'p', inputs: [file('.x', '{}')] }, 'INPUT_NAME_INVALID'],
        ['a name with its own extension', { program: 'p', inputs: [file('x.json', '{}')] }, 'INPUT_NAME_INVALID'],
        ['a duplicated name', { program: 'p', inputs: [file('a', '{}'), file('a', '{}')] }, 'INPUT_NAME_DUPLICATED'],
        [
            'an input one byte over',
            { program: 'p', inputs: [file('big', Buffer.alloc(CODE_INPUT_MAX_BYTES + 1))] },
            'INPUT_TOO_LARGE',
        ],
        [
            'inputs that each fit but together do not',
            { program: 'p', inputs: [0, 1, 2].map((i) => file(`f${i}`, Buffer.alloc(CODE_INPUT_MAX_BYTES))) },
            'STAGING_TOO_LARGE',
        ],
    ])('%s', (_label, input, reason) => {
        expect(refusal(() => buildStagingTar(input))).toBe(reason);
    });

    it('a program exactly at the limit is staged', () => {
        expect(refusal(() => buildStagingTar({ program: 'x'.repeat(CODE_PROGRAM_MAX_BYTES), inputs: [] }))).toBe('staged');
    });

    it('stages program.py first, then in/<name>.json for each input, byte for byte', () => {
        const tar = buildStagingTar({
            program: 'print("ü")',
            inputs: [file('rows', '[1,2]'), file('meta', '{"a":1}')],
        });
        expect(members(tar)).toEqual([
            ['program.py', 'print("ü")'],
            ['in/rows.json', '[1,2]'],
            ['in/meta.json', '{"a":1}'],
        ]);
        expect(tar.length % BLOCK).toBe(0);
    });
});

describe('read-back: every cap before the bytes it limits, and never a silent cut', () => {
    it('returns each file with its size and SHA-256, and says nothing was left out', () => {
        const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 255]);
        const r = parseReadBack(b64(buildTar([file('chart.png', png), file('out.csv', 'a,b\n1,2\n')])) + '\n', false);
        expect({
            files: r.files.map((f) => ({ name: f.name, size: f.size, sha256: f.sha256, same: f.content.equals(f.name === 'chart.png' ? png : Buffer.from('a,b\n1,2\n')) })),
            truncated: r.truncated,
            reasons: r.reasons,
            refused: r.refused,
        }).toEqual({
            files: [
                { name: 'chart.png', size: 8, sha256: sha(png), same: true },
                { name: 'out.csv', size: 8, sha256: sha(Buffer.from('a,b\n1,2\n')), same: true },
            ],
            truncated: false,
            reasons: [],
            refused: [],
        });
    });

    it('an empty /work/out is no files and NOT truncated', () => {
        expect(parseReadBack(b64(buildTar([])), false)).toEqual({ files: [], truncated: false, reasons: [], refused: [] });
    });

    it('an over-cap file is NOT READ: skipped on its declared size, and the result is flagged', () => {
        /*
            The member DECLARES more than the 5 MiB budget and its data is not
            in the archive at all. A parser that read before measuring would run
            off the end and report only an incomplete archive. This one checks
            the declared size first, so it reports the budget, keeps the small
            file BEFORE it, and returns no bytes for the large one.
        */
        const full = buildTar([file('small.txt', 'ok'), file('huge.bin', Buffer.alloc(0))]);
        const declared = patch(full, 1, (h) => h.write((CODE_OUTPUT_MAX_BYTES + 1).toString(8).padStart(11, '0'), 124, 11, 'ascii'));
        // Cut the archive right after the huge member's header: its "data" does not exist.
        const headerEnd = BLOCK + BLOCK + BLOCK;
        const r = parseReadBack(b64(declared.subarray(0, headerEnd)), false);
        expect({
            files: r.files.map((f) => f.name),
            truncated: r.truncated,
            overBudget: r.reasons.includes('OVER_TOTAL_BYTES'),
        }).toEqual({ files: ['small.txt'], truncated: true, overBudget: true });
    });

    it('the byte budget is shared: files that fit alone do not all fit together', () => {
        const third = Buffer.alloc(Math.floor(CODE_OUTPUT_MAX_BYTES / 3) + 1);
        const r = parseReadBack(b64(buildTar([file('a', third), file('b', third), file('c', third)])), false);
        expect({ files: r.files.map((f) => f.name), reasons: r.reasons }).toEqual({
            files: ['a', 'b'],
            reasons: ['OVER_TOTAL_BYTES'],
        });
    });

    it('more than ten files: the first ten, and TOO_MANY_FILES', () => {
        const r = parseReadBack(b64(buildTar(Array.from({ length: 12 }, (_, i) => file(`f${String(i).padStart(2, '0')}`, 'x')))), false);
        expect({ count: r.files.length, last: r.files.at(-1)?.name, reasons: r.reasons }).toEqual({
            count: 10,
            last: 'f09',
            reasons: ['TOO_MANY_FILES'],
        });
    });

    it('a stream the transport cut is flagged, and only whole bytes are decoded', () => {
        const text = b64(buildTar([file('a.txt', 'x'.repeat(2000))]));
        const r = parseReadBack(text.slice(0, 1001), true);
        expect({ files: r.files, cut: r.reasons.includes('STREAM_CUT'), incomplete: r.reasons.includes('ARCHIVE_INCOMPLETE') }).toEqual({
            files: [],
            cut: true,
            incomplete: true,
        });
    });

    it('text past the read-back limit is cut BEFORE it is decoded, even if the transport did not cut it', () => {
        const r = parseReadBack('A'.repeat(CODE_READBACK_STDOUT_LIMIT_BYTES + 4), false);
        expect(r.reasons).toContain('STREAM_CUT');
        expect(r.truncated).toBe(true);
    });

    it('the image\'s own omission marker is a reason, never a file', () => {
        const r = parseReadBack(b64(buildTar([file('a.txt', 'x'), file(READBACK_TRUNCATED_MARKER, '')])), false);
        expect({ files: r.files.map((f) => f.name), reasons: r.reasons }).toEqual({ files: ['a.txt'], reasons: ['RUNNER_OMITTED'] });
    });

    it.each([
        ['a symlink', (h: Buffer) => h.write('2', 156, 1, 'ascii'), 'NOT_A_REGULAR_FILE'],
        ['a directory', (h: Buffer) => h.write('5', 156, 1, 'ascii'), 'NOT_A_REGULAR_FILE'],
        ['a character device', (h: Buffer) => h.write('3', 156, 1, 'ascii'), 'NOT_A_REGULAR_FILE'],
        ['a hard link', (h: Buffer) => h.write('1', 156, 1, 'ascii'), 'NOT_A_REGULAR_FILE'],
        ['a .. name', (h: Buffer) => h.fill(0, 0, 100).write('../escape', 0, 'utf8'), 'UNSAFE_NAME'],
        ['an absolute name', (h: Buffer) => h.fill(0, 0, 100).write('/etc/passwd', 0, 'utf8'), 'UNSAFE_NAME'],
        ['a nested name', (h: Buffer) => h.fill(0, 0, 100).write('sub/x.txt', 0, 'utf8'), 'UNSAFE_NAME'],
        ['a hidden name', (h: Buffer) => h.fill(0, 0, 100).write('.bashrc', 0, 'utf8'), 'UNSAFE_NAME'],
        ['a ustar prefix', (h: Buffer) => h.write('etc', 345, 'utf8'), 'UNSAFE_NAME'],
    ])('%s is refused, and its bytes are not returned', (_label, edit, reason) => {
        const tar = patch(buildTar([file('bad', 'SECRET'), file('good.txt', 'ok')]), 0, edit);
        const r = parseReadBack(b64(tar), false);
        expect({
            files: r.files.map((f) => f.name),
            refused: r.refused,
            leaked: r.files.some((f) => f.content.toString().includes('SECRET')),
        }).toEqual({ files: ['good.txt'], refused: [{ reason }], leaked: false });
    });

    it('a second member with the same name is refused', () => {
        const r = parseReadBack(b64(buildTar([file('a.txt', 'one'), file('a.txt', 'two')])), false);
        expect({ files: r.files.map((f) => f.content.toString()), refused: r.refused }).toEqual({
            files: ['one'],
            refused: [{ reason: 'DUPLICATE_NAME' }],
        });
    });

    it('a header whose checksum fails stops the parse: nothing after it is trusted', () => {
        const tar = Buffer.from(buildTar([file('a.txt', 'one'), file('b.txt', 'two')]));
        tar[2 * BLOCK + 10] ^= 0xff; // corrupt the second header without fixing its checksum
        const r = parseReadBack(b64(tar), false);
        expect({ files: r.files.map((f) => f.name), refused: r.refused, truncated: r.truncated }).toEqual({
            files: ['a.txt'],
            refused: [{ reason: 'BAD_HEADER' }],
            truncated: true,
        });
    });

    it('stdout that is not base64 is refused whole', () => {
        const r = parseReadBack('not base64 at all!', false);
        expect({ files: r.files, refused: r.refused, truncated: r.truncated }).toEqual({
            files: [],
            refused: [{ reason: 'NOT_BASE64' }],
            truncated: true,
        });
    });
});
