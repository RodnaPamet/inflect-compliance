/**
 * Property tests of who sent an intake email and to which address (Islestone
 * module A9c; Islestone's `tests/unit/intake/fuzz/{svix,address,auth-results}.test.ts`,
 * its Hardening H2f, same licensor):
 *
 *   - the webhook's Svix signature: a delivery signed with the secret
 *     verifies, whichever place its entry takes in the header; any change to
 *     the body, id, timestamp or signature refuses, and so does any timestamp
 *     more than five minutes either side of now;
 *   - the address parser accepts exactly `<token>@<domain>` and
 *     `<token>+r<replyToken>@<domain>` on the configured domain, in any letter
 *     case and with surrounding whitespace, never a look-alike domain or a
 *     Unicode homoglyph, and finds it in a header list with any text around it;
 *   - the sender check is the rule of Islestone's decision 123 read off the
 *     topmost header of the trusted server, whatever other headers say;
 *   - each reads in time linear in its input.
 *
 * The examples that fuzzing found there are kept at the end of each part.
 */
import { addressesIn, ADDRESS_TOKEN_LENGTH, mailboxOf, parseIntakeAddress, REPLY_TOKEN_LENGTH, TOKEN_ALPHABET } from '@/lib/pm/intake/email/address';
import { senderCheckFrom, type SenderCheck } from '@/lib/pm/intake/email/auth-results';
import { svixSignature, SVIX_TOLERANCE_SECONDS, verifySvixSignature } from '@/lib/pm/intake/email/svix';

import { anyText, bestTimeMs, chars, hostileRun, listOf, pieces, printable } from '../../helpers/pm-email-fuzz';
import { holds, type Draw } from '../../helpers/pm-seeded-random';

const NOW = 1_800_000_000;
/** 20 KB in 25 ms is about a microsecond a character: a quadratic read takes seconds. */
const READ_MS = 25;

const bytesOf = (d: Draw, min: number, max: number) => Buffer.from(listOf(d, min, max, () => d.int(0, 255)));

describe('the Svix signature (seeded)', () => {
    const secretOf = (d: Draw) => `whsec_${bytesOf(d, 24, 32).toString('base64')}`;
    const idOf = (d: Draw) => (d.chance(0.5) ? `msg_${chars(d, 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789', 24)}` : printable(d, 1, 40));
    const bodyOf = (d: Draw) => (d.chance(0.5) ? JSON.stringify({ type: anyText(d, 20), data: { n: d.int(0, 9_999), to: [anyText(d, 30)] } }) : anyText(d, 400));
    const skewOf = (d: Draw) => d.int(-SVIX_TOLERANCE_SECONDS, SVIX_TOLERANCE_SECONDS);
    /** Another entry a header may carry beside the real one: another secret's, another version, nonsense. */
    const otherEntry = (d: Draw) => (d.chance(0.4) ? `v1,${bytesOf(d, 32, 32).toString('base64')}` : d.chance(0.5) ? `v2,${printable(d, 0, 50)}` : printable(d, 0, 50).replace(/ /g, ''));

    it('verifies a delivery signed with the secret, wherever its entry sits among others', () => {
        holds(1_000, (d) => {
            const [secret, id, rawBody, ts] = [secretOf(d), idOf(d), bodyOf(d), String(NOW + skewOf(d))];
            const list = listOf(d, 0, 3, otherEntry);
            list.splice(d.int(0, list.length), 0, `v1,${svixSignature(secret, id, ts, rawBody)}`);
            expect(verifySvixSignature({ secret, id, timestamp: ts, signature: list.join(' '), rawBody, nowSeconds: NOW })).toEqual({ ok: true });
        });
    });

    it('refuses any change to the body, the id or the timestamp', () => {
        holds(1_000, (d) => {
            const [secret, id, rawBody, skew] = [secretOf(d), idOf(d), bodyOf(d), skewOf(d)];
            const ts = String(NOW + skew);
            const base = { secret, id, timestamp: ts, signature: `v1,${svixSignature(secret, id, ts, rawBody)}`, rawBody, nowSeconds: NOW };
            const [otherBody, otherId, otherSkew] = [bodyOf(d), idOf(d), skewOf(d)];
            // Lone surrogates both read as U+FFFD in UTF-8, so compare what is signed.
            if (!Buffer.from(otherBody).equals(Buffer.from(rawBody))) expect(verifySvixSignature({ ...base, rawBody: otherBody }).ok).toBe(false);
            if (otherId !== id) expect(verifySvixSignature({ ...base, id: otherId }).ok).toBe(false);
            if (otherSkew !== skew) expect(verifySvixSignature({ ...base, timestamp: String(NOW + otherSkew) }).ok).toBe(false);
        });
    });

    it('refuses a character of the signature replaced, added or removed anywhere', () => {
        holds(2_000, (d) => {
            const [secret, id, rawBody, ts] = [secretOf(d), idOf(d), bodyOf(d), String(NOW)];
            const value = svixSignature(secret, id, ts, rawBody);
            const i = d.int(0, value.length - 1);
            const ch = String.fromCharCode(d.int(0x21, 0x7e));
            const how = d.pick(['replace', 'insert', 'remove']);
            const changed = value.slice(0, i) + (how === 'remove' ? '' : ch) + value.slice(how === 'insert' ? i : i + 1);
            if (changed === value) return 'skip';
            expect(verifySvixSignature({ secret, id, timestamp: ts, signature: `v1,${changed}`, rawBody, nowSeconds: NOW }).ok).toBe(false);
        });
    });

    it('refuses any timestamp more than five minutes either side of now, correctly signed', () => {
        holds(500, (d) => {
            const [secret, id, rawBody] = [secretOf(d), idOf(d), bodyOf(d)];
            const off = d.int(SVIX_TOLERANCE_SECONDS + 1, 10 * 365 * 86_400);
            const ts = String(d.chance(0.5) ? NOW + off : NOW - off);
            expect(verifySvixSignature({ secret, id, timestamp: ts, signature: `v1,${svixSignature(secret, id, ts, rawBody)}`, rawBody, nowSeconds: NOW })).toEqual({ ok: false, reason: 'STALE_TIMESTAMP' });
        });
    });

    it('refuses a signature with a character inserted that a base64 decoder skips (found by fuzzing)', () => {
        const secret = 'whsec_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'; // pragma: allowlist secret — a test secret of zeros
        const value = svixSignature(secret, ' ', String(NOW), '{}');
        const check = (v: string) => verifySvixSignature({ secret, id: ' ', timestamp: String(NOW), signature: `v1,${v}`, rawBody: '{}', nowSeconds: NOW });
        expect(check(value)).toEqual({ ok: true });
        for (const v of [`!${value}`, `${value.slice(0, 10)}\u0000${value.slice(10)}`, value.replace(/=$/, '')]) expect(check(v)).toEqual({ ok: false, reason: 'BAD_SIGNATURE' });
    });
});

describe('intake addresses (seeded)', () => {
    const DOMAIN = 'in.islestone.cloud';
    const tokenOf = (d: Draw) => chars(d, TOKEN_ALPHABET, ADDRESS_TOKEN_LENGTH);
    const replyOf = (d: Draw) => (d.chance(0.5) ? chars(d, TOKEN_ALPHABET, REPLY_TOKEN_LENGTH) : null);
    const randomCase = (d: Draw, s: string) => [...s].map((c) => (d.chance(0.5) ? c.toUpperCase() : c)).join('');
    const space = (d: Draw) => pieces(d, [' ', '\t', '\n', '\r'], 0, 3);
    const addressOf = (token: string, reply: string | null, domain = DOMAIN) => `${token}${reply ? `+r${reply}` : ''}@${domain}`;

    /** The reference grammar: ASCII only, compared after ASCII lower-casing. */
    function referenceParse(address: string): { token: string; replyToken: string | null } | null {
        const t = address.trim();
        if (!/^[\x21-\x7e]+$/.test(t)) return null;
        const lower = t.replace(/[A-Z]/g, (c) => c.toLowerCase());
        const m = new RegExp(`^([${TOKEN_ALPHABET}]{${ADDRESS_TOKEN_LENGTH}})(?:\\+r([${TOKEN_ALPHABET}]{${REPLY_TOKEN_LENGTH}}))?@(.+)$`).exec(lower);
        return !m || m[3] !== DOMAIN ? null : { token: m[1]!, replyToken: m[2] ?? null };
    }

    /** Characters outside ASCII that lower-case onto an ASCII letter: the Kelvin sign, İ, and friends. */
    const HOMOGLYPHS = [...Array(0x10000).keys()].map((c) => String.fromCharCode(c)).filter((c) => c.charCodeAt(0) > 0x7f && /[a-z]/.test(c.toLowerCase()));

    it('parses an intake or reply address on the domain in any case and with surrounding whitespace', () => {
        holds(1_000, (d) => {
            const [token, replyToken] = [tokenOf(d), replyOf(d)];
            expect(parseIntakeAddress(space(d) + randomCase(d, addressOf(token, replyToken)) + space(d), DOMAIN)).toEqual({ token, replyToken });
        });
    });

    it('accepts exactly what the reference grammar accepts, for any string', () => {
        holds(3_000, (d) => {
            let s = anyText(d, 60);
            if (d.chance(0.7)) {
                s = addressOf(tokenOf(d), replyOf(d), d.pick([DOMAIN, `x${DOMAIN}`, `${DOMAIN}.evil.example`, 'in.islestone.c1oud', 'in-islestone.cloud', DOMAIN.toUpperCase()]));
                const i = d.int(0, s.length);
                s = s.slice(0, i) + anyText(d, d.chance(0.5) ? 0 : 6) + s.slice(i);
            }
            expect(parseIntakeAddress(s, DOMAIN)).toEqual(referenceParse(s));
        });
    });

    it('never matches when a letter of the token or the domain is a Unicode homoglyph', () => {
        expect(HOMOGLYPHS.length).toBeGreaterThan(1);
        holds(300, (d) => {
            const address = addressOf(tokenOf(d), replyOf(d));
            const glyph = d.pick(HOMOGLYPHS);
            const at = [...address.matchAll(/[a-z]/g)].map((m) => m.index).filter((i) => glyph.toLowerCase().includes(address[i]!));
            if (at.length === 0) return 'skip';
            const i = d.pick(at);
            expect(parseIntakeAddress(address.slice(0, i) + glyph + address.slice(i + 1), DOMAIN)).toBeNull();
        });
    });

    it('finds an address in a header list with any text around it, and parses it as the same address', () => {
        holds(1_000, (d) => {
            const token = tokenOf(d);
            const address = randomCase(d, addressOf(token, null));
            const name = printable(d, 0, 20).replace(/[<>"\\,()@]/g, '');
            const mailbox = d.pick([`${name} <${address}>`, `"${name}, ${name}" <${address}>`, `${address} (${name})`, address]);
            const list = d.chance(0.5) ? `other@example.com, ${mailbox}, "x, y" <third@example.org>` : mailbox;
            expect(addressesIn(list).map((a) => parseIntakeAddress(a, DOMAIN)).filter((a) => a !== null)).toEqual([{ token, replyToken: null }]);
        });
    });

    it('reads a header list or a mailbox in time linear in its length', () => {
        const from = ['a', '@', '<', '>', '"', '(', ')', ',', ' ', '.', 'x@y', '\\'];
        holds(300, (d) => {
            const value = d.chance(0.8) ? hostileRun(d, from, 5_000, 20_000) : anyText(d, 2_000);
            expect(bestTimeMs(() => addressesIn(value), READ_MS)).toBeLessThanOrEqual(READ_MS);
            expect(bestTimeMs(() => mailboxOf(value), READ_MS)).toBeLessThanOrEqual(READ_MS);
        });
    });

    it('finds the same address as the patterns the one-pass reader replaced, in a short ASCII value', () => {
        // Quotes and comments are left out: an address inside one is not the
        // address (the examples below), where the old reader took it.
        const legacy = (v: string) => (/<([^<>\s]+@[^<>\s]+)>/.exec(v) ?? /([^\s<>"(),;:]+@[^\s<>"(),;:]+)/.exec(v))?.[1]?.toLowerCase();
        holds(3_000, (d) => {
            const value = pieces(d, ['a', 'B', '@', '<', '>', ' ', '.', ';', ':', '\t', 'x@y'], 0, 30);
            const found = legacy(value);
            expect(addressesIn(value)).toEqual(found === undefined ? [] : [found]);
        });
    });

    it('refuses the Kelvin sign for k, also through the header list (found by fuzzing)', () => {
        expect(parseIntakeAddress('6a5a76kaaaaa@in.islestone.cloud', DOMAIN)).toEqual({ token: '6a5a76kaaaaa', replyToken: null });
        expect(parseIntakeAddress('6a5a76\u212aaaaaa@in.islestone.cloud', DOMAIN)).toBeNull();
        expect(parseIntakeAddress('abcdefghjkmn@\u0130n.islestone.cloud', DOMAIN)).toBeNull();
        expect(addressesIn('Support <6a5a76\u212aaaaaa@in.islestone.cloud>').map((a) => parseIntakeAddress(a, DOMAIN))).toEqual([null]);
    });

    it('takes no address from inside a comment or a quoted display name (found by fuzzing)', () => {
        expect(addressesIn('aaaaaaaaaaaa@in.islestone.cloud (<#@#>)')).toEqual(['aaaaaaaaaaaa@in.islestone.cloud']);
        expect(addressesIn('"victim@corp.example <victim@corp.example>" <mallory@evil.example>')).toEqual(['mallory@evil.example']);
        expect(mailboxOf('"victim@corp.example" <mallory@evil.example>').address).toBe('mallory@evil.example');
        // A quoted string or a comment left open reads as ordinary text.
        expect(addressesIn('"Ada <ada@x.io>')).toEqual(['ada@x.io']);
        expect(addressesIn('ada@x.io (unclosed')).toEqual(['ada@x.io']);
    });

    it('reads a long run with no @, or an unclosed bracket full of @, in linear time (found by fuzzing)', () => {
        for (const v of ['a'.repeat(20_000), `<${'a@'.repeat(10_000)}`, `"${'a'.repeat(20_000)}`]) {
            expect(bestTimeMs(() => addressesIn(v), READ_MS)).toBeLessThanOrEqual(READ_MS);
            expect(bestTimeMs(() => mailboxOf(v), READ_MS)).toBeLessThanOrEqual(READ_MS);
        }
    });
});

describe('the sender check (seeded)', () => {
    const TRUSTED = 'mx.kinbound.test';
    const FROM = 'kexample.com';
    const KELVIN_FROM = '\u212aexample.com';

    interface Method {
        method: string;
        result: string;
        props: Array<[string, string]>;
    }
    interface Header {
        id: string;
        methods: Method[];
    }

    const DOMAINS = [FROM, FROM.toUpperCase(), `mail.${FROM}`, 'example.com', 'other.org', 'com', `${FROM}.evil.test`, KELVIN_FROM, `x${FROM}`];
    const RESULTS = ['pass', 'pass', 'pass', 'fail', 'none', 'neutral', 'softfail', 'temperror', 'permerror', 'policy'];
    const methodOf = (d: Draw): Method => {
        const result = d.pick(RESULTS);
        const kind = d.pick(['dmarc', 'dkim', 'other']);
        const maybe = (key: string, at = ''): Array<[string, string]> => (d.chance(0.6) ? [[key, at + d.pick(DOMAINS)]] : []);
        if (kind === 'dmarc') return { method: 'dmarc', result, props: maybe('header.from') };
        if (kind === 'dkim') return { method: 'dkim', result, props: [...maybe('header.d'), ...maybe('header.i', '@')] };
        return { method: d.pick(['spf', 'arc', 'iprev', 'auth']), result, props: [['smtp.mailfrom', `x@${d.pick(DOMAINS)}`]] };
    };
    const asciiLower = (s: string) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());
    /** Another server's id: a random one, a near miss, or a look-alike that lower-cases onto the trusted one. */
    const otherId = (d: Draw): string => {
        const id = d.chance(0.5)
            ? printable(d, 1, 20).replace(/[\s;()]/g, 'x')
            : d.pick([`${TRUSTED}.evil`, `x${TRUSTED}`, TRUSTED.replace('k', '\u212a'), TRUSTED.replace('i', '\u0130'), 'mx.kinbound.tes', '']);
        return asciiLower(id) === TRUSTED ? 'other.test' : id;
    };
    const headerOf = (d: Draw, id: string): Header => ({ id, methods: listOf(d, 0, 5, methodOf) });
    const recase = (d: Draw, s: string) => [...s].map((c) => (d.chance(0.3) && /[a-z]/.test(c) ? c.toUpperCase() : c)).join('');

    /** A header's text: the id, then each method, with any case, spacing, quoting and comments. */
    const textOf = (d: Draw, h: Header): string => {
        const space = () => d.pick([' ', '  ', '\t', '']);
        const comment = () => (d.chance(0.3) ? ` (${printable(d, 0, 12).replace(/[;()\\]/g, '')}) ` : '');
        const parts = h.methods.map((m) => {
            const props = m.props.map(([k, v]) => `${recase(d, k)}${space()}=${space()}${d.chance(0.3) ? `"${v}"` : v}`).join(' ');
            return `${space()}${recase(d, m.method)}=${recase(d, m.result)}${comment()}${props ? ` ${props}` : ''}${comment()}`;
        });
        return [`${recase(d, h.id)}${comment()}`, ...parts].join(';');
    };

    /** The rule of decision 123, read off a structured header (never parsed). */
    function referenceVerdict(methods: readonly Method[]): SenderCheck {
        const prop = (m: Method, k: string) => {
            const found = m.props.filter(([key]) => key === k);
            return found.length > 0 ? asciiLower(found[found.length - 1]![1]) : undefined;
        };
        const dmarc = methods.find((m) => m.method === 'dmarc');
        if (dmarc) {
            if (dmarc.result === 'fail') return 'FAILED';
            if (dmarc.result !== 'pass') return 'NONE';
            const from = prop(dmarc, 'header.from');
            return !from || from === FROM ? 'VERIFIED' : 'NONE';
        }
        const aligned = methods.some((m) => {
            if (m.method !== 'dkim' || m.result !== 'pass') return false;
            const raw = prop(m, 'header.d') ?? prop(m, 'header.i');
            if (!raw) return false;
            const signer = raw.slice(raw.lastIndexOf('@') + 1);
            return signer === FROM || FROM.endsWith(`.${signer}`);
        });
        return aligned ? 'VERIFIED' : 'NONE';
    }

    it('decides by the topmost trusted header, by the rule read off it, whatever else is around it', () => {
        const seen = new Set<SenderCheck>();
        holds(3_000, (d) => {
            const others = () => listOf(d, 0, 3, () => headerOf(d, otherId(d)));
            const trusted = headerOf(d, TRUSTED);
            const headers = [...others(), trusted, ...listOf(d, 0, 2, () => headerOf(d, TRUSTED)), ...others()].map((h) => textOf(d, h));
            const want = referenceVerdict(trusted.methods);
            seen.add(want);
            expect(senderCheckFrom(headers, TRUSTED, FROM)).toBe(want);
            // The configured id is matched in any case.
            expect(senderCheckFrom(headers, TRUSTED.toUpperCase(), FROM)).toBe(want);
        });
        expect([...seen].sort()).toEqual(['FAILED', 'NONE', 'VERIFIED']);
    });

    it('never verifies a header from any other server, look-alikes of the trusted id included', () => {
        holds(1_000, (d) => {
            expect(senderCheckFrom(listOf(d, 1, 5, () => textOf(d, headerOf(d, otherId(d)))), TRUSTED, FROM)).toBe('NONE');
        });
    });

    it('is NONE with no trusted id configured or no From domain', () => {
        holds(300, (d) => {
            const headers = listOf(d, 0, 3, () => textOf(d, headerOf(d, TRUSTED)));
            expect(senderCheckFrom(headers, d.pick([undefined, '']), FROM)).toBe('NONE');
            expect(senderCheckFrom(headers, TRUSTED, null)).toBe('NONE');
        });
    });

    it('reads headers in time linear in their length', () => {
        const from = ['a', '-', '.', '=', '(', ')', '"', ';', ' ', 'header.d', 'dkim=pass ', '@'];
        holds(300, (d) => {
            const value = `${TRUSTED}; ${hostileRun(d, from, 5_000, 20_000)}`;
            expect(bestTimeMs(() => senderCheckFrom([value], TRUSTED, FROM), READ_MS)).toBeLessThanOrEqual(READ_MS);
        });
    });

    it('trusts neither an authserv-id nor a domain spelt with the Kelvin sign for k (found by fuzzing)', () => {
        expect(senderCheckFrom([`${TRUSTED}; dmarc=pass`], TRUSTED, FROM)).toBe('VERIFIED');
        expect(senderCheckFrom(['mx.\u212ainbound.test; dmarc=pass'], TRUSTED, FROM)).toBe('NONE');
        expect(senderCheckFrom([`${TRUSTED}; dmarc=pass header.from=${KELVIN_FROM}`], TRUSTED, FROM)).toBe('NONE');
        expect(senderCheckFrom([`${TRUSTED}; dkim=pass header.d=${KELVIN_FROM}`], TRUSTED, FROM)).toBe('NONE');
    });

    it('reads an unclosed comment run, a long word and a 10 MB header, deciding by its start (found by fuzzing)', () => {
        for (const run of ['('.repeat(20_000), `dkim=pass ${'a'.repeat(20_000)}`]) {
            expect(bestTimeMs(() => senderCheckFrom([`${TRUSTED}; ${run}`], TRUSTED, FROM), READ_MS)).toBeLessThanOrEqual(READ_MS);
        }
        expect(() => senderCheckFrom([`${TRUSTED}; dkim=pass ${'a'.repeat(10_000_000)}`], TRUSTED, FROM)).not.toThrow();
        expect(senderCheckFrom([`${TRUSTED}; dmarc=pass header.from=${FROM}; ${'x'.repeat(10_000_000)}`], TRUSTED, FROM)).toBe('VERIFIED');
    });
});
