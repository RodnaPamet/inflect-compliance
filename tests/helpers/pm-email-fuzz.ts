/**
 * What the PM inbound email property tests draw and measure with (Islestone
 * module A9c; Islestone's `tests/helpers/fuzz.ts` and
 * `tests/unit/intake/fuzz/email-corpus.ts`, its Hardening H2f, same licensor).
 * The inputs are drawn from fixed seeds (`pm-seeded-random.ts`), so a failure
 * names the seed that repeats it.
 *
 * The corpus is the raw messages the parsers' properties mutate: files under
 * `tests/fixtures/pm-intake-email-corpus/` in the shapes the common clients
 * send (Gmail, Outlook, Apple Mail, a nested mixed/related/alternative
 * message, a forwarded `message/rfc822`, an unknown charset with bad base64
 * padding, bidirectional controls and NUL bytes, an auto-reply and a bounce),
 * and two that are large by construction, built here. A NUL byte is written
 * `{NUL}` in a file, because a raw one makes the file binary to `grep`.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { Draw } from './pm-seeded-random';

const DIR = join(__dirname, '..', 'fixtures', 'pm-intake-email-corpus');

/** A message of 1,000 parts, past the parser's 200. */
function thousandParts(): Uint8Array {
    let m = 'From: Many <many@example.com>\r\nSubject: A thousand parts\r\nContent-Type: multipart/mixed; boundary="p"\r\n\r\n';
    for (let i = 0; i < 1_000; i++) m += `--p\r\nContent-Type: ${i % 3 === 0 ? 'text/plain' : 'application/octet-stream'}\r\n\r\npart ${i}\r\n`;
    return Buffer.from(`${m}--p--\r\n`, 'latin1');
}

/** A `Subject` folded over 100 KB of continuation lines, and a `From` nearly as long. */
function foldedHeaders(): Uint8Array {
    const subject = Array.from({ length: 14_000 }, (_, i) => `word${i}`).join('\r\n ');
    return Buffer.from(`From: "${'Ada '.repeat(10_000)}" <ada@example.com>\r\nSubject: ${subject}\r\nContent-Type: text/plain\r\n\r\nbody\r\n`, 'latin1');
}

/** A corpus file's bytes, `{NUL}` read as the byte. */
function readMessage(name: string): Uint8Array {
    return Buffer.from(readFileSync(join(DIR, name)).toString('latin1').replaceAll('{NUL}', '\0'), 'latin1');
}

export interface CorpusMessage {
    name: string;
    bytes: Uint8Array;
}

export function loadEmailCorpus(): CorpusMessage[] {
    const files = readdirSync(DIR)
        .filter((f) => f.endsWith('.eml'))
        .sort()
        .map((name) => ({ name, bytes: readMessage(name) }));
    return [...files, { name: 'generated:1000-parts', bytes: thousandParts() }, { name: 'generated:folded-100kb', bytes: foldedHeaders() }];
}

/**
 * The best time of up to `runs` runs, stopping at the first inside `boundMs`:
 * a bound on the work done, not on how busy the machine is.
 */
export function bestTimeMs(f: () => unknown, boundMs: number, runs = 8): number {
    let best = Infinity;
    for (let i = 0; i < runs && best > boundMs; i++) {
        const t0 = performance.now();
        f();
        best = Math.min(best, performance.now() - t0);
    }
    return best;
}

/** Zero to `max` things drawn one after another. */
export const listOf = <T>(d: Draw, min: number, max: number, one: (d: Draw) => T): T[] => Array.from({ length: d.int(min, max) }, () => one(d));
/** `n` characters of `alphabet`. */
export const chars = (d: Draw, alphabet: string, n: number): string => Array.from({ length: n }, () => alphabet[d.int(0, alphabet.length - 1)]!).join('');
/** Text of any code units: mostly printable, some control, astral and lone surrogates. */
export const anyText = (d: Draw, max: number): string =>
    listOf(d, 0, max, () =>
        d.chance(0.7) ? String.fromCharCode(d.int(0x20, 0x7e)) : d.chance(0.5) ? String.fromCharCode(d.int(0, 0xffff)) : String.fromCodePoint(d.int(0x10000, 0x10ffff)),
    ).join('');
/** Printable ASCII. */
export const printable = (d: Draw, min: number, max: number): string => listOf(d, min, max, () => String.fromCharCode(d.int(0x20, 0x7e))).join('');
/** The pieces of `from`, up to `max` of them, joined. */
export const pieces = (d: Draw, from: readonly string[], min: number, max: number): string => listOf(d, min, max, () => d.pick(from)).join('');
/**
 * A short prefix, one short unit repeated to between `least` and `most`
 * characters, a short suffix: the shape that makes a backtracking pattern try
 * every start in a long run.
 */
export function hostileRun(d: Draw, from: readonly string[], least: number, most: number): string {
    const unit = pieces(d, from, 1, 2);
    return pieces(d, from, 0, 2) + unit.repeat(Math.ceil(d.int(least, most) / unit.length)) + pieces(d, from, 0, 2);
}
