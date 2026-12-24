/**
 * Property tests of the PM module's public intake surface (Islestone module
 * A9b; Islestone's `tests/unit/intake/fuzz/{form-token,capped-body,
 * requester-name,form-definition}.test.ts`, its Hardening H2f, same licensor).
 * Islestone draws its inputs with fast-check; this repository does not declare
 * it, so they are drawn from fixed seeds (`tests/helpers/pm-seeded-random.ts`)
 * and a failure names the seed that repeats it. The examples that fuzzing
 * found there are kept at the end of each part.
 */
import { createHash } from 'node:crypto';

import sanitizeHtml from 'sanitize-html';

import { AppError } from '@/lib/errors/types';
import {
    compileIntakeRequestSchema,
    compilePublicIntakeRequestSchema,
    INTAKE_FIELD_KINDS,
    INTAKE_LIMITS,
    INTAKE_REQUESTER_ASKS,
    IntakeFormDefinitionSchema,
    type IntakeFormDefinition,
    type IntakeFormField,
} from '@/lib/pm/intake/form-definition';
import { INTAKE_POW_BITS, INTAKE_POW_MAX_COUNTER, leadingZeroBits } from '@/lib/pm/intake/pow';
import { readCappedBody, readCappedBytes, readCappedJson } from '@/lib/pm/intake/public/capped-body';
import { FORM_TOKEN_MAX_AGE_MS, FORM_TOKEN_MIN_AGE_MS, issueFormToken, verifyFormToken, verifyProofOfWork } from '@/lib/pm/intake/public/form-token';
import { cleanRequesterName } from '@/lib/pm/intake/requester-name';

import { draw, holds, type Draw } from '../../helpers/pm-seeded-random';

/** base64url's alphabet, in its value order. */
const B64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const NOW = 1_800_000_000_000;

const chars = (d: Draw, alphabet: string, n: number) => Array.from({ length: n }, () => d.pick(alphabet.split(''))).join('');
/** Text of any code units: mostly printable, some control, astral and lone surrogates. */
const text = (d: Draw, max: number) =>
    Array.from({ length: d.int(0, max) }, () =>
        d.chance(0.7) ? String.fromCharCode(d.int(0x20, 0x7e)) : d.chance(0.5) ? String.fromCharCode(d.int(0, 0xffff)) : String.fromCodePoint(d.int(0x10000, 0x10ffff)),
    ).join('');
const publicId = (d: Draw) => chars(d, B64URL, 22);
const version = (d: Draw) => d.int(1, 999_999_999);
const age = (d: Draw) => d.int(FORM_TOKEN_MIN_AGE_MS, FORM_TOKEN_MAX_AGE_MS);

/** The best of three runs: a bound on the work, not on the machine's mood. */
function bestTimeMs(f: () => unknown): number {
    let best = Infinity;
    for (let i = 0; i < 3; i++) {
        const t0 = performance.now();
        f();
        best = Math.min(best, performance.now() - t0);
    }
    return best;
}

describe('the signed form token (seeded)', () => {
    it('verifies as issued, for any form, version and age within the window', () => {
        holds(500, (d) => {
            const [id, v, a] = [publicId(d), version(d), age(d)];
            expect(verifyFormToken(issueFormToken(id, v, NOW - a), id, v, NOW)).toMatchObject({ ok: true, definitionVersion: v, issuedAt: NOW - a });
        });
    });

    it('never verifies with any single byte changed', () => {
        holds(2_000, (d) => {
            const [id, v] = [publicId(d), version(d)];
            const token = issueFormToken(id, v, NOW - age(d));
            const i = d.int(0, token.length - 1);
            const byte = d.chance(0.5) ? d.int(0, 255) : d.pick(B64URL.split('')).charCodeAt(0);
            if (token.charCodeAt(i) === byte) return 'skip';
            expect(verifyFormToken(token.slice(0, i) + String.fromCharCode(byte) + token.slice(i + 1), id, v, NOW).ok).toBe(false);
        });
    });

    it('never verifies with anything appended or removed at its end', () => {
        holds(1_000, (d) => {
            const [id, v] = [publicId(d), version(d)];
            const token = issueFormToken(id, v, NOW - age(d));
            const extra = Array.from({ length: d.int(1, 8) }, () => String.fromCharCode(d.int(0, 127))).join('');
            expect(verifyFormToken(token + extra, id, v, NOW).ok).toBe(false);
            expect(verifyFormToken(token.slice(0, -d.int(1, 8)), id, v, NOW).ok).toBe(false);
        });
    });

    it('never verifies for another form or another version, or outside the age window', () => {
        holds(500, (d) => {
            const [id, other, v, w] = [publicId(d), publicId(d), version(d), version(d)];
            const token = issueFormToken(id, v, NOW - age(d));
            if (other !== id) expect(verifyFormToken(token, other, v, NOW)).toEqual({ ok: false, reason: 'BAD_SIGNATURE' });
            if (w !== v) expect(verifyFormToken(token, id, w, NOW)).toEqual({ ok: false, reason: 'STALE_FORM' });
            const off = d.int(1, 10 * FORM_TOKEN_MAX_AGE_MS);
            expect(verifyFormToken(issueFormToken(id, v, NOW - (off % FORM_TOKEN_MIN_AGE_MS)), id, v, NOW)).toEqual({ ok: false, reason: 'TOO_FAST' });
            expect(verifyFormToken(issueFormToken(id, v, NOW - FORM_TOKEN_MAX_AGE_MS - off), id, v, NOW)).toEqual({ ok: false, reason: 'EXPIRED' });
        });
    });

    it('refuses any string that is not one of its own tokens, in bounded time', () => {
        holds(300, (d) => {
            const [id, s] = [publicId(d), text(d, d.chance(0.05) ? 20_000 : 300)];
            expect(verifyFormToken(s, id, 1, NOW).ok).toBe(false);
            expect(bestTimeMs(() => verifyFormToken(s, id, 1, NOW))).toBeLessThanOrEqual(10);
        });
    });

    it('refuses a token whose signature is a different spelling of the same bytes (found by Islestone\'s fuzzing)', () => {
        // The last of the 43 characters carries two bits no byte uses, and
        // Node's decoder ignores a character outside the alphabet.
        const id = 'abcdefghijklmnopqrstuv';
        const token = issueFormToken(id, 1, NOW - 10_000);
        const sameBytes = B64URL[B64URL.indexOf(token.at(-1)!) ^ 1]!;
        for (const t of [token.slice(0, -1) + sameBytes, `${token}!`, `${token}=`]) expect(verifyFormToken(t, id, 1, NOW).ok).toBe(false);
    });
});

describe('the proof-of-work (seeded)', () => {
    /** The leading zero bits of a digest, counted bit by bit. */
    const zeroBits = (digest: Uint8Array) => {
        const bits = [...digest].map((b) => b.toString(2).padStart(8, '0')).join('');
        const one = bits.indexOf('1');
        return one < 0 ? bits.length : one;
    };

    it('counts leading zero bits as a bit-by-bit count does', () => {
        holds(1_000, (d) => {
            const digest = Uint8Array.from({ length: d.int(0, 40) }, () => (d.chance(0.6) ? 0 : d.int(0, 255)));
            expect(leadingZeroBits(digest)).toBe(zeroBits(digest));
        });
    });

    it('verifies exactly the counters in range whose hash meets the difficulty, and nothing that is not a counter', () => {
        const odd: unknown[] = [-1, INTAKE_POW_MAX_COUNTER + 1, 0.5, Number.NaN, Infinity, -0, 2 ** 53, '1', null, undefined, {}, [1], true];
        holds(2_000, (d) => {
            const token = text(d, 200);
            const counter: unknown = d.chance(0.2) ? d.pick(odd) : d.int(0, INTAKE_POW_MAX_COUNTER);
            const inRange = typeof counter === 'number' && Number.isInteger(counter) && counter >= 0 && counter <= INTAKE_POW_MAX_COUNTER;
            const solves = inRange && zeroBits(new Uint8Array(createHash('sha256').update(`${token}:${counter}`).digest())) >= INTAKE_POW_BITS;
            expect(verifyProofOfWork(token, counter)).toBe(solves);
        });
    });
});

// ─── The capped body ─────────────────────────────────────────────────

/** A body source whose stream hands out `chunks` one per pull, counting what was pulled. */
function source(chunks: Uint8Array[], contentLength: string | null) {
    const pulled = { bytes: 0, cancelled: false, maxChunk: chunks.reduce((m, c) => Math.max(m, c.byteLength), 0) };
    let i = 0;
    // A high-water mark of zero: the stream pulls only when the reader asks.
    const body = new ReadableStream<Uint8Array<ArrayBuffer>>(
        {
            pull(controller) {
                if (i >= chunks.length) return controller.close();
                const c = chunks[i++]!;
                pulled.bytes += c.byteLength;
                controller.enqueue(new Uint8Array(c));
            },
            cancel() {
                pulled.cancelled = true;
            },
        },
        { highWaterMark: 0 },
    );
    const headers = new Headers();
    if (contentLength !== null) headers.set('content-length', contentLength);
    return { src: { headers, body }, pulled };
}

function drawBytes(d: Draw): Uint8Array {
    if (d.chance(0.4)) return new TextEncoder().encode(text(d, 500));
    return Uint8Array.from({ length: d.int(0, 1_200) }, () => d.int(0, 255));
}

/** The bytes in chunks cut anywhere, none empty. */
function split(d: Draw, bytes: Uint8Array): Uint8Array[] {
    const out: Uint8Array[] = [];
    let from = 0;
    while (from < bytes.byteLength) {
        const to = Math.min(bytes.byteLength, from + d.int(1, Math.max(1, Math.ceil(bytes.byteLength / 4))));
        out.push(bytes.slice(from, to));
        from = to;
    }
    return out;
}

const isUtf8 = (b: Uint8Array) => {
    try {
        new TextDecoder('utf-8', { fatal: true }).decode(b);
        return true;
    } catch {
        return false;
    }
};

const outcome = async <T>(p: Promise<T>): Promise<T | AppError> =>
    p.catch((err: unknown) => {
        expect(err).toBeInstanceOf(AppError);
        return err as AppError;
    });

describe('the capped body reader (seeded)', () => {
    it('reads a body within the cap whole, refuses a longer one early with the typed 413, and lets no header widen the cap', async () => {
        for (let seed = 1; seed <= 600; seed++) {
            const d = draw(seed);
            const bytes = drawBytes(d);
            const cap = d.int(0, 600);
            const declared = d.pick([null, String(bytes.byteLength), String(d.int(0, 2_000)), d.pick(['', 'abc', '-1', '1e3', ' 5', '5 ', '0x10', '99999999999999999999'])]);
            const { src, pulled } = source(split(d, bytes), declared);
            // As the reader sees it: a header value is trimmed when it is set.
            const seen = src.headers.get('content-length');
            const declaredOver = seen !== null && /^\d+$/.test(seen) && Number(seen) > cap;
            const result = await outcome(readCappedBytes(src, cap));
            if (!declaredOver && bytes.byteLength <= cap) {
                expect({ seed, same: result instanceof Uint8Array && Buffer.from(result).equals(Buffer.from(bytes)) }).toEqual({ seed, same: true });
                continue;
            }
            expect({ seed, status: (result as AppError).status, code: (result as AppError).code }).toEqual({ seed, status: 413, code: 'PAYLOAD_TOO_LARGE' });
            if (declaredOver) expect(pulled.bytes).toBe(0);
            else {
                expect(pulled.bytes).toBeLessThanOrEqual(cap + pulled.maxChunk);
                expect(pulled.cancelled).toBe(true);
            }
        }
    });

    it('decodes valid UTF-8 exactly, and refuses anything else with a typed 400', async () => {
        for (let seed = 1; seed <= 400; seed++) {
            const d = draw(seed);
            const bytes = drawBytes(d);
            const result = await outcome(readCappedBody(source(split(d, bytes), null).src, 10_000));
            if (isUtf8(bytes)) expect({ seed, result }).toEqual({ seed, result: new TextDecoder('utf-8').decode(bytes) });
            else expect({ seed, code: (result as AppError).code, status: (result as AppError).status }).toEqual({ seed, code: 'INVALID_UTF8', status: 400 });
        }
    });

    it('parses JSON or refuses with a typed 400 or 413, for any bytes', async () => {
        const nested = (n: number) => new TextEncoder().encode(`${'['.repeat(n)}${']'.repeat(n)}`);
        for (let seed = 1; seed <= 300; seed++) {
            const d = draw(seed);
            const bytes = d.chance(0.2) ? nested(d.int(0, 20_000)) : drawBytes(d);
            const result = await outcome(readCappedJson(source(split(d, bytes), null).src, 32 * 1024));
            if (result instanceof AppError) expect([400, 413]).toContain(result.status);
        }
        const bad = source([Uint8Array.from([0x7b, 0x22, 0x61, 0x22, 0x3a, 0x22, 0xff, 0x22, 0x7d])], null);
        await expect(readCappedJson(bad.src, 100)).rejects.toMatchObject({ status: 400, code: 'INVALID_UTF8' });
    });
});

// ─── The requester's name ────────────────────────────────────────────

const RLO = '\u202e';
const HOSTILE = ['<script>alert(1)</script>', '<img src=x onerror=alert(1)>', '<scr<script>ipt>', '&lt;svg onload=alert(1)&gt;', 'javascript:alert(1)', "'; DROP TABLE x; --", '\r\n', '\u0000', RLO, '\u2066', '\u200b', '\u0085', '<i>', '"><', 'Ada'];

/** How many elements an HTML reading of `value` holds. */
function elementsIn(value: string): number {
    let n = 0;
    sanitizeHtml(value, {
        allowedTags: false,
        allowedAttributes: false,
        allowVulnerableTags: true,
        transformTags: {
            '*': (tagName, attribs) => {
                n++;
                return { tagName, attribs };
            },
        },
    });
    return n;
}

describe('the stored requester name (seeded)', () => {
    it('is null or at most 100 characters, with no control or bidirectional character and no element', () => {
        holds(1_000, (d) => {
            const raw = d.chance(0.5) ? text(d, 300) : Array.from({ length: d.int(0, 30) }, () => d.pick(HOSTILE)).join('');
            const name = cleanRequesterName(raw);
            if (name === null) return;
            expect(name.length).toBeGreaterThanOrEqual(1);
            expect(name.length).toBeLessThanOrEqual(INTAKE_LIMITS.requesterName);
            expect(name).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/);
            expect(name).toBe(name.trim());
            expect(elementsIn(name)).toBe(0);
        });
    });

    it('cleans a 10 MB name in milliseconds', () => {
        for (const unit of ['<i>', '<b>x', '<', 'a', '&lt;', RLO]) {
            const raw = unit.repeat(Math.ceil((10 * 1024 * 1024) / unit.length));
            expect(bestTimeMs(() => cleanRequesterName(raw))).toBeLessThanOrEqual(100);
        }
    });

    it('drops a right-to-left override and NUL, and folds a header break (found by Islestone\'s fuzzing)', () => {
        expect(cleanRequesterName(`Mallory ${RLO}evil\u202c\u0000`)).toBe('Mallory evil');
        expect(cleanRequesterName('Ada\r\nBcc: victim@example.com')).toBe('Ada Bcc: victim@example.com');
        expect(cleanRequesterName('   ')).toBeNull();
        expect(cleanRequesterName('<script>alert(1)</script>')).toBeNull();
    });
});

// ─── The compiled request schema ─────────────────────────────────────

const HOSTILE_KEYS = ['__proto__', 'constructor', 'prototype', 'toString', 'hasOwnProperty', 'f999', 'F1', ' f1', 'f01'];

function drawDefinition(d: Draw): IntakeFormDefinition {
    const fields = Array.from({ length: d.int(0, 8) }, (_, i): IntakeFormField => {
        const kind = d.pick(INTAKE_FIELD_KINDS);
        const options = kind === 'SELECT' || kind === 'MULTI_SELECT' ? { options: Array.from({ length: d.int(1, 6) }, (_o, n) => `Option ${n}`) } : {};
        return { id: `f${i + 1}`, kind, label: `Field ${i + 1}`, required: d.chance(0.4), ...options };
    });
    return { intro: '', confirmation: '', fields, requester: { name: d.pick(INTAKE_REQUESTER_ASKS), email: d.pick(INTAKE_REQUESTER_ASKS) } };
}

/** A value a person filling `f` in could send, sometimes past its limit. */
function wellFormed(d: Draw, f: IntakeFormField): unknown {
    const over = d.chance(0.1);
    switch (f.kind) {
        case 'SHORT_TEXT':
            return 'x'.repeat(over ? INTAKE_LIMITS.shortText + 1 : d.int(1, INTAKE_LIMITS.shortText));
        case 'LONG_TEXT':
            return 'x'.repeat(over ? INTAKE_LIMITS.longText + 1 : d.int(1, INTAKE_LIMITS.longText));
        case 'SELECT':
            return d.pick(f.options!);
        case 'MULTI_SELECT':
            return Array.from({ length: over ? INTAKE_LIMITS.multiSelectValues + 1 : d.int(1, 6) }, () => d.pick(f.options!));
        case 'DATE':
            return new Date(Date.UTC(2020, 0, d.int(1, 3_000))).toISOString().slice(0, 10);
        case 'NUMBER':
            return over ? 2e9 : d.chance(0.5) ? d.int(-999_999, 999_999) : String(d.int(-999, 999));
        case 'URL':
            return `https://example.com/${'a'.repeat(over ? INTAKE_LIMITS.url : d.int(0, 100))}`;
        case 'CHECKBOX':
            return d.chance(0.5);
    }
}

const junk = (d: Draw): unknown =>
    d.pick<unknown>([null, true, 1e400, -1, 'not an option', '2026-02-30', '9999-12-31', ' 2026-01-01', 'javascript:alert(1)', 'http://x', 'ftp://x.example', '0x10', [], ['x'], {}, { a: { b: 1 } }, 'x'.repeat(2_001)]);

/** A JSON body as a client could send it: parsed from text, so `__proto__` is an own key. */
function drawRequest(d: Draw, def: IntakeFormDefinition): unknown {
    const object = (pairs: Array<[string, unknown]>) => `{${pairs.map(([k, v]) => `${JSON.stringify(k)}:${k === 'answers' ? String(v) : JSON.stringify(v ?? null)}`).join(',')}}`;
    const answers = def.fields.flatMap((f): Array<[string, unknown]> => (d.chance(0.15) ? [] : [[f.id, d.chance(0.08) ? junk(d) : wellFormed(d, f)]]));
    if (d.chance(0.15)) answers.push([d.pick(HOSTILE_KEYS), junk(d)]);
    const pairs: Array<[string, unknown]> = [
        ['title', d.chance(0.1) ? d.pick(['   ', '', 'x'.repeat(201)]) : 'x'.repeat(d.int(1, 200))],
        ['answers', object(answers)],
    ];
    if (d.chance(0.5)) pairs.push(['body', 'y'.repeat(d.chance(0.1) ? INTAKE_LIMITS.body + 1 : d.int(0, 300))]);
    if (def.requester.name !== 'OFF' ? d.chance(0.8) : d.chance(0.1)) pairs.push(['requesterName', d.chance(0.1) ? 'n'.repeat(101) : `Ada ${d.int(1, 99)}`]);
    if (def.requester.email !== 'OFF' ? d.chance(0.8) : d.chance(0.1)) pairs.push(['requesterEmail', d.chance(0.15) ? d.pick(['nope', 'a@b', 'a@example.com\n', `${'a'.repeat(250)}@b.co`]) : `ada${d.int(1, 99)}@example.com`]);
    if (d.chance(0.1)) pairs.push([d.pick(HOSTILE_KEYS), junk(d)]);
    return JSON.parse(object(pairs)) as unknown;
}

describe("a form's compiled schema (seeded)", () => {
    it("never throws; what it accepts holds only the form's keys, within every limit, and pollutes no prototype", () => {
        let accepted = 0;
        let refused = 0;
        holds(3_000, (d) => {
            const def = drawDefinition(d);
            const raw = drawRequest(d, def);
            const parsed = compilePublicIntakeRequestSchema(def).safeParse(raw);
            expect(({} as Record<string, unknown>).a).toBeUndefined();
            if (!parsed.success) {
                refused += 1;
                return;
            }
            accepted += 1;
            const v = parsed.data as { title: string; body?: string; answers: Record<string, unknown>; requesterName?: string; requesterEmail?: string };
            const allowed = new Set(['title', 'body', 'answers', ...(def.requester.name !== 'OFF' ? ['requesterName'] : []), ...(def.requester.email !== 'OFF' ? ['requesterEmail', 'wantsUpdates'] : [])]);
            expect(Object.keys(v).filter((k) => !allowed.has(k))).toEqual([]);
            const byId = new Map(def.fields.map((f) => [f.id, f]));
            expect(Object.getOwnPropertyNames(v.answers).filter((k) => !byId.has(k))).toEqual([]);
            expect(v.title.length).toBeGreaterThanOrEqual(1);
            expect(v.title.length).toBeLessThanOrEqual(INTAKE_LIMITS.title);
            expect((v.body ?? '').length).toBeLessThanOrEqual(INTAKE_LIMITS.body);
            expect((v.requesterName ?? '').length).toBeLessThanOrEqual(INTAKE_LIMITS.requesterName);
            if (def.requester.name === 'REQUIRED') expect(v.requesterName).toBeTruthy();
            if (def.requester.email === 'REQUIRED') expect(v.requesterEmail).toMatch(/^[^@\s]+@[^@\s]+$/);
            for (const f of def.fields) {
                const a = v.answers[f.id];
                if (a === undefined) {
                    expect({ id: f.id, required: f.required }).toEqual({ id: f.id, required: false });
                    continue;
                }
                if (f.kind === 'SHORT_TEXT') expect((a as string).length).toBeLessThanOrEqual(INTAKE_LIMITS.shortText);
                if (f.kind === 'LONG_TEXT') expect((a as string).length).toBeLessThanOrEqual(INTAKE_LIMITS.longText);
                if (f.kind === 'SELECT') expect(f.options).toContain(a);
                if (f.kind === 'MULTI_SELECT') {
                    expect((a as string[]).length).toBeLessThanOrEqual(INTAKE_LIMITS.multiSelectValues);
                    expect((a as string[]).every((o) => f.options!.includes(o))).toBe(true);
                }
                if (f.kind === 'NUMBER') expect(Math.abs(a as number)).toBeLessThan(INTAKE_LIMITS.numberAbs);
                if (f.kind === 'URL') expect(['http:', 'https:']).toContain(new URL(a as string).protocol);
                if (f.kind === 'CHECKBOX') expect(a).toBe(true);
            }
        });
        // The draw reaches both answers often enough to mean something.
        expect(accepted).toBeGreaterThan(300);
        expect(refused).toBeGreaterThan(300);
    });

    it("the members' schema never takes a requester field, whatever the form asks", () => {
        holds(300, (d) => {
            const def = drawDefinition(d);
            expect(compileIntakeRequestSchema({ ...def, fields: [] }).safeParse({ title: 'x', [d.pick(['requesterName', 'requesterEmail', 'wantsUpdates'])]: 'Ada' }).success).toBe(false);
        });
    });

    it('a definition past any of its limits is refused when saved', () => {
        const base: IntakeFormDefinition = { intro: '', confirmation: '', fields: [], requester: { name: 'OFF', email: 'OFF' } };
        const field = (over: Partial<IntakeFormField> = {}): IntakeFormField => ({ id: 'f1', kind: 'SHORT_TEXT', label: 'Where', required: false, ...over });
        const bad: unknown[] = [
            { ...base, intro: 'x'.repeat(INTAKE_LIMITS.intro + 1) },
            { ...base, confirmation: 'x'.repeat(INTAKE_LIMITS.confirmation + 1) },
            { ...base, fields: Array.from({ length: INTAKE_LIMITS.fields + 1 }, (_, i) => field({ id: `f${i + 1}` })) },
            { ...base, fields: [field({ label: 'x'.repeat(INTAKE_LIMITS.label + 1) })] },
            { ...base, fields: [field({ help: 'x'.repeat(INTAKE_LIMITS.help + 1) })] },
            { ...base, fields: [field({ kind: 'SELECT', options: Array.from({ length: INTAKE_LIMITS.options + 1 }, (_, i) => `o${i}`) })] },
            { ...base, fields: [field({ kind: 'SELECT', options: ['a', 'A'] })] },
            { ...base, fields: [field(), field()] },
            { ...base, extra: 1 },
        ];
        for (const b of bad) expect(IntakeFormDefinitionSchema.safeParse(b).success).toBe(false);
        expect(IntakeFormDefinitionSchema.safeParse({ ...base, fields: [field()] }).success).toBe(true);
    });
});
