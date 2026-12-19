/**
 * What goes into a code sandbox and what comes back out — bounded both ways.
 * Agent code execution, Step 1 (`docs/agent-code-execution-design.md`).
 *
 * ═══ THE PROTOCOL WITH THE IMAGE ═══
 *
 * Two execs per code call, both through the transport's `execSandbox`, both
 * answered by the fixed entrypoint `deploy/code-runner/code-runner` that the
 * pinned image carries:
 *
 *   `code-runner run`      reads a tar from STDIN (built by `buildStagingTar`):
 *                          `program.py` and up to ten `in/<name>.json`. It
 *                          unpacks them under `/work`, refusing anything it
 *                          does not expect, then runs the program with `/work`
 *                          as its working directory. The program's stdout and
 *                          stderr are the exec's; each is cut at
 *                          `CODE_STREAM_LIMIT_BYTES` by the TRANSPORT
 *                          (`outputLimitBytes`), which drains and discards the
 *                          rest rather than holding it.
 *   `code-runner collect`  writes a tar of `/work/out` to STDOUT as base64
 *                          (the transport decodes stdout as UTF-8 text, so raw
 *                          tar bytes would not survive it). At most ten
 *                          regular files and 5 MiB; anything it leaves out is
 *                          signalled by a final empty member named
 *                          `READBACK_TRUNCATED_MARKER`.
 *
 * ═══ EVERY CAP IS APPLIED BEFORE THE BYTES IT LIMITS ARE READ ═══
 *
 * The same discipline as `src/lib/mcp/client/`'s byte-capped body reads:
 * measuring after reading makes a cap a report rather than a defence. Here:
 *
 *   - the TRANSPORT keeps at most `CODE_READBACK_STDOUT_LIMIT_BYTES` of the
 *     collect exec's stdout, and drops the rest as it arrives;
 *   - `parseReadBack` cuts the text to that limit BEFORE decoding it, in case a
 *     caller handed it more;
 *   - each tar member's DECLARED size is checked against the files-left and
 *     bytes-left budget BEFORE its data is sliced. A member that does not fit
 *     is never read: it is skipped, and the result says `truncated`.
 *
 * The image bounds its own output too, and the parser does not rely on that:
 * the image is ours, but `/work/out` is the program's, and a cap that holds
 * only while the other side cooperates is not a cap.
 *
 * ═══ NEVER A SILENT CUT ═══
 *
 * Anything left out sets `truncated` and names why in `reasons`. Anything
 * refused (a link, a directory, a device, an absolute or `..` path, a name
 * outside the rule) is counted in `refused` with its reason, and its bytes are
 * not returned.
 *
 * @module lib/agentic/openshell/code-staging
 */
import { createHash } from 'node:crypto';

import { MAX_EXEC_STDIN_BYTES } from './transport';

// ─── the limits (design: "The tool") ────────────────────────────────────────

/** The program, in UTF-8 bytes. */
export const CODE_PROGRAM_MAX_BYTES = 64 * 1024;
/** How many earlier tool results one call may copy in. */
export const CODE_INPUT_MAX_FILES = 10;
/**
 * One input, in bytes. Not in the design: Step 1's choice, sized so that ten
 * inputs, the program and the tar framing fit inside `MAX_EXEC_STDIN_BYTES`
 * with room to spare only when most inputs are small. The total is checked
 * separately, so the per-file figure cannot be multiplied past the transport.
 */
export const CODE_INPUT_MAX_BYTES = 1024 * 1024;
/** The whole staging tar, which is the exec's stdin. */
export const CODE_STAGING_MAX_BYTES = MAX_EXEC_STDIN_BYTES;
/** Each of stdout and stderr, kept by the transport. */
export const CODE_STREAM_LIMIT_BYTES = 64 * 1024;
/** How many files one call may read back from `/work/out`. */
export const CODE_OUTPUT_MAX_FILES = 10;
/** Their total size. */
export const CODE_OUTPUT_MAX_BYTES = 5 * 1024 * 1024;
/** The gateway-side deadline of one exec (design: "per call a 60-second deadline"). */
export const CODE_CALL_TIMEOUT_MS = 60_000;

/** A staged input's name, before `.json` is appended. */
export const CODE_INPUT_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
/**
 * A read-back file's name: one path segment, starting with a letter or digit,
 * so it can never be `.`, `..`, hidden, or the marker below.
 */
export const CODE_OUTPUT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

/** The entrypoint the pinned image carries, and its two verbs. */
export const CODE_RUNNER_ENTRYPOINT = '/usr/local/bin/code-runner';
export const CODE_RUNNER_RUN_ARGS = ['run'] as const;
export const CODE_RUNNER_COLLECT_ARGS = ['collect'] as const;

/**
 * The empty member the image appends when it left a file out. Its name fails
 * `CODE_OUTPUT_NAME` (it starts with a dot), so no file the program writes can
 * be mistaken for it.
 */
export const READBACK_TRUNCATED_MARKER = '.code-runner-truncated';

const BLOCK = 512;

/** The largest tar `collect` can write: the files, their headers and padding, the marker, the end. */
export const CODE_READBACK_TAR_MAX_BYTES =
    CODE_OUTPUT_MAX_BYTES + (CODE_OUTPUT_MAX_FILES + 1) * (BLOCK + (BLOCK - 1)) + 2 * BLOCK;
/** The same, as the base64 text on the collect exec's stdout. */
export const CODE_READBACK_STDOUT_LIMIT_BYTES = 4 * Math.ceil(CODE_READBACK_TAR_MAX_BYTES / 3);

// ─── staging: the tar that goes in ─────────────────────────────────────────

export type CodeStagingRefusal =
    | 'PROGRAM_TOO_LARGE'
    | 'PROGRAM_EMPTY'
    | 'TOO_MANY_INPUTS'
    | 'INPUT_NAME_INVALID'
    | 'INPUT_NAME_DUPLICATED'
    | 'INPUT_TOO_LARGE'
    | 'STAGING_TOO_LARGE';

/** Raised when what a caller asked to stage breaks a limit. Nothing is sent. */
export class CodeStagingRefusedError extends Error {
    constructor(
        readonly reason: CodeStagingRefusal,
        detail: string,
    ) {
        super(`the code call was not staged (${reason}): ${detail}`);
        this.name = 'CodeStagingRefusedError';
    }
}

export interface CodeStagingInput {
    /** The program text. */
    readonly program: string;
    /** Up to ten named inputs, each copied in as `/work/in/<name>.json`. */
    readonly inputs: ReadonlyArray<{ readonly name: string; readonly content: Uint8Array }>;
}

function writeOctal(buf: Buffer, offset: number, width: number, value: number): void {
    // `width - 1` octal digits, zero-padded, then NUL — the ustar form.
    const digits = value.toString(8).padStart(width - 1, '0');
    if (digits.length > width - 1) throw new RangeError(`${value} does not fit a ${width}-byte tar field`);
    buf.write(digits, offset, width - 1, 'ascii');
    buf[offset + width - 1] = 0;
}

/** One ustar header for a regular file. Fixed owner, mode and time, so the bytes are deterministic. */
function tarHeader(name: string, size: number): Buffer {
    const h = Buffer.alloc(BLOCK);
    h.write(name, 0, 100, 'utf8');
    writeOctal(h, 100, 8, 0o644);
    writeOctal(h, 108, 8, 0);
    writeOctal(h, 116, 8, 0);
    writeOctal(h, 124, 12, size);
    writeOctal(h, 136, 12, 0);
    h.fill(0x20, 148, 156);
    h.write('0', 156, 1, 'ascii');
    h.write('ustar\0', 257, 6, 'ascii');
    h.write('00', 263, 2, 'ascii');
    let sum = 0;
    for (const b of h) sum += b;
    h.write(sum.toString(8).padStart(6, '0'), 148, 6, 'ascii');
    h[154] = 0;
    h[155] = 0x20;
    return h;
}

function padding(size: number): Buffer {
    const rem = size % BLOCK;
    return Buffer.alloc(rem === 0 ? 0 : BLOCK - rem);
}

/** A ustar archive of regular files, in the order given. */
export function buildTar(members: ReadonlyArray<{ readonly name: string; readonly content: Uint8Array }>): Buffer {
    const parts: Buffer[] = [];
    for (const m of members) {
        parts.push(tarHeader(m.name, m.content.byteLength), Buffer.from(m.content), padding(m.content.byteLength));
    }
    parts.push(Buffer.alloc(2 * BLOCK));
    return Buffer.concat(parts);
}

/**
 * The exec's stdin for `code-runner run`. Every limit is checked on the INPUT,
 * before any archive bytes exist, and a breach is a refusal: nothing is cut to
 * fit, because a program run on part of what it was given answers a question
 * nobody asked.
 */
export function buildStagingTar(input: CodeStagingInput): Buffer {
    const program = Buffer.from(input.program, 'utf8');
    if (program.byteLength === 0) {
        throw new CodeStagingRefusedError('PROGRAM_EMPTY', 'the program is empty');
    }
    if (program.byteLength > CODE_PROGRAM_MAX_BYTES) {
        throw new CodeStagingRefusedError(
            'PROGRAM_TOO_LARGE',
            `the program is ${program.byteLength} bytes; the most is ${CODE_PROGRAM_MAX_BYTES}`,
        );
    }
    if (input.inputs.length > CODE_INPUT_MAX_FILES) {
        throw new CodeStagingRefusedError(
            'TOO_MANY_INPUTS',
            `${input.inputs.length} inputs; the most is ${CODE_INPUT_MAX_FILES}`,
        );
    }
    const seen = new Set<string>();
    for (const i of input.inputs) {
        if (!CODE_INPUT_NAME.test(i.name)) {
            throw new CodeStagingRefusedError('INPUT_NAME_INVALID', `input name ${JSON.stringify(i.name)} breaks the name rule`);
        }
        if (seen.has(i.name)) {
            throw new CodeStagingRefusedError('INPUT_NAME_DUPLICATED', `input name ${i.name} appears twice`);
        }
        seen.add(i.name);
        if (i.content.byteLength > CODE_INPUT_MAX_BYTES) {
            throw new CodeStagingRefusedError(
                'INPUT_TOO_LARGE',
                `input ${i.name} is ${i.content.byteLength} bytes; the most is ${CODE_INPUT_MAX_BYTES}`,
            );
        }
    }
    const tar = buildTar([
        { name: 'program.py', content: program },
        ...input.inputs.map((i) => ({ name: `in/${i.name}.json`, content: i.content })),
    ]);
    if (tar.byteLength > CODE_STAGING_MAX_BYTES) {
        throw new CodeStagingRefusedError(
            'STAGING_TOO_LARGE',
            `the staged archive is ${tar.byteLength} bytes; the most an exec carries is ${CODE_STAGING_MAX_BYTES}`,
        );
    }
    return tar;
}

// ─── read-back: the tar that comes out ─────────────────────────────────────

export type ReadBackTruncation =
    /** The transport cut the collect exec's stdout at its limit. */
    | 'STREAM_CUT'
    /** The archive ended before a member it declared did. */
    | 'ARCHIVE_INCOMPLETE'
    /** More regular files than `CODE_OUTPUT_MAX_FILES`. */
    | 'TOO_MANY_FILES'
    /** A file whose declared size did not fit the bytes left. */
    | 'OVER_TOTAL_BYTES'
    /** The image itself left a file out and said so. */
    | 'RUNNER_OMITTED';

export type ReadBackRefusal =
    | 'NOT_A_REGULAR_FILE'
    | 'UNSAFE_NAME'
    | 'DUPLICATE_NAME'
    | 'BAD_HEADER'
    | 'NOT_BASE64';

export interface ReadBackFile {
    readonly name: string;
    readonly size: number;
    /** Hex SHA-256 of `content`. */
    readonly sha256: string;
    readonly content: Buffer;
}

export interface ReadBack {
    readonly files: readonly ReadBackFile[];
    /** True when anything was left out, for any reason in `reasons`. Never a silent cut. */
    readonly truncated: boolean;
    readonly reasons: readonly ReadBackTruncation[];
    /** Members refused for their shape. Their bytes are not returned. */
    readonly refused: ReadonlyArray<{ readonly reason: ReadBackRefusal }>;
}

/** Read a NUL-terminated ASCII field. */
function field(h: Uint8Array, start: number, len: number): string {
    const end = h.subarray(start, start + len).indexOf(0);
    return Buffer.from(h.subarray(start, end === -1 ? start + len : start + end)).toString('latin1');
}

/** A ustar octal number, or null for anything else (base-256 included: never produced, never accepted). */
function octal(h: Uint8Array, start: number, len: number): number | null {
    const text = field(h, start, len).trim();
    if (!/^[0-7]{1,12}$/.test(text)) return null;
    const n = parseInt(text, 8);
    return Number.isSafeInteger(n) ? n : null;
}

function checksumOk(h: Uint8Array): boolean {
    const stored = octal(h, 148, 8);
    if (stored === null) return false;
    let sum = 0;
    for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 0x20 : h[i];
    return sum === stored;
}

/**
 * Parse the collect exec's stdout. Pure: no I/O, no throw for anything the
 * program could have caused — a malformed archive is a truncated or refused
 * result, never an exception the caller has to tell apart from a bug.
 *
 * `streamCut` is the transport's `stdoutTruncated` for that exec.
 */
export function parseReadBack(stdout: string, streamCut: boolean): ReadBack {
    const reasons = new Set<ReadBackTruncation>();
    const refused: Array<{ reason: ReadBackRefusal }> = [];
    if (streamCut) reasons.add('STREAM_CUT');

    // THE CAP BEFORE THE DECODE. A caller that bypassed the transport's limit
    // still has its text cut here before a byte of it is decoded.
    let text = stdout;
    if (text.length > CODE_READBACK_STDOUT_LIMIT_BYTES) {
        text = text.slice(0, CODE_READBACK_STDOUT_LIMIT_BYTES);
        reasons.add('STREAM_CUT');
    }
    text = text.trimEnd();
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(text)) {
        return { files: [], truncated: true, reasons: [...reasons, 'ARCHIVE_INCOMPLETE'], refused: [{ reason: 'NOT_BASE64' }] };
    }
    // A cut stream can end mid-quad; only whole quads decode to whole bytes.
    if (text.length % 4 !== 0) {
        text = text.slice(0, text.length - (text.length % 4));
        reasons.add('ARCHIVE_INCOMPLETE');
    }
    const tar = Buffer.from(text, 'base64');

    const files: ReadBackFile[] = [];
    const names = new Set<string>();
    let bytesLeft = CODE_OUTPUT_MAX_BYTES;
    let offset = 0;
    let ended = false;
    while (offset + BLOCK <= tar.byteLength) {
        const h = tar.subarray(offset, offset + BLOCK);
        if (h.every((b) => b === 0)) {
            ended = true;
            break;
        }
        const size = octal(h, 124, 12);
        if (!checksumOk(h) || size === null) {
            // A header that cannot be trusted means no later offset can be
            // either. Stop here, say why, and keep what was already read.
            refused.push({ reason: 'BAD_HEADER' });
            reasons.add('ARCHIVE_INCOMPLETE');
            ended = true;
            break;
        }
        const dataStart = offset + BLOCK;
        const next = dataStart + size + ((BLOCK - (size % BLOCK)) % BLOCK);
        const name = field(h, 0, 100);
        const prefix = field(h, 345, 155);
        const type = String.fromCharCode(h[156]);
        offset = next;

        if (name === READBACK_TRUNCATED_MARKER && size === 0 && prefix === '') {
            reasons.add('RUNNER_OMITTED');
            continue;
        }
        if (type !== '0' && type !== '\0') {
            refused.push({ reason: 'NOT_A_REGULAR_FILE' });
            continue;
        }
        if (prefix !== '' || !CODE_OUTPUT_NAME.test(name)) {
            refused.push({ reason: 'UNSAFE_NAME' });
            continue;
        }
        if (names.has(name)) {
            refused.push({ reason: 'DUPLICATE_NAME' });
            continue;
        }
        names.add(name);
        // THE CAPS BEFORE THE READ. The declared size is all that is consulted
        // until the member is known to fit; an oversized member's data is
        // never sliced.
        if (files.length >= CODE_OUTPUT_MAX_FILES) {
            reasons.add('TOO_MANY_FILES');
            continue;
        }
        if (size > bytesLeft) {
            reasons.add('OVER_TOTAL_BYTES');
            continue;
        }
        if (dataStart + size > tar.byteLength) {
            reasons.add('ARCHIVE_INCOMPLETE');
            ended = true;
            break;
        }
        const content = Buffer.from(tar.subarray(dataStart, dataStart + size));
        bytesLeft -= size;
        files.push({ name, size, sha256: createHash('sha256').update(content).digest('hex'), content });
    }
    if (!ended) reasons.add('ARCHIVE_INCOMPLETE');

    const list = [...reasons];
    return { files, truncated: list.length > 0, reasons: list, refused };
}
