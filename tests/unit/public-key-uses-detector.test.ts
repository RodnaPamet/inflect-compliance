/**
 * The public-key detector behind the cryptography inventory guardrail (#6087).
 *
 * Each case is a source the guardrail must see, or must not: a detector that
 * misses an aliased import would let a new signature through, and one that
 * counts hashes would drown the inventory in uses that need no change.
 */
import { findPublicKeyUses } from '../helpers/public-key-uses';

const names = (src: string, literals = true) =>
    findPublicKeyUses('x.ts', src, { literals }).map((u) => `${u.kind}:${u.name}`);

describe('findPublicKeyUses', () => {
    it('finds a named import of a public-key function, aliased or not', () => {
        expect(names(`import { sign } from 'node:crypto';`)).toEqual(['crypto-function:sign']);
        expect(names(`import { verify as v, createHash } from 'crypto';`)).toEqual(['crypto-function:verify']);
    });

    it('finds a call on a namespace, default or required binding of the module', () => {
        expect(names(`import * as c from 'node:crypto'; c.generateKeyPairSync('ed25519');`, false)).toEqual([
            'crypto-function:generateKeyPairSync',
        ]);
        expect(names(`import nodeCrypto from 'crypto'; nodeCrypto.publicEncrypt(k, b);`)).toEqual([
            'crypto-function:publicEncrypt',
        ]);
        // Compiled CommonJS, as the scanent package ships it.
        expect(names(`const crypto_1 = require("crypto"); (0, crypto_1.verify)(null, m, k, s);`)).toEqual([
            'crypto-function:verify',
        ]);
        expect(names(`const { createECDH } = require('node:crypto');`)).toEqual(['crypto-function:createECDH']);
    });

    it('does not count symmetric cryptography or hashes', () => {
        expect(
            names(`
                import { createHash, createHmac, createCipheriv, hkdfSync, randomBytes } from 'node:crypto';
                const d = await crypto.subtle.digest('SHA-256', data);
                createHmac('sha256', key);
            `),
        ).toEqual([]);
    });

    it('counts every Web Crypto operation but digest', () => {
        expect(names(`await crypto.subtle.importKey('raw', k, alg, false, ['verify']);`, false)).toEqual([
            'web-crypto:subtle.importKey',
        ]);
        expect(names(`await globalThis.crypto.subtle.sign(alg, key, data);`, false)).toEqual(['web-crypto:subtle.sign']);
    });

    it('finds a signature or token library import, but not a type-only one', () => {
        expect(names(`import { jwtVerify } from 'jose';`)).toEqual(['library-import:jose']);
        expect(names(`import { ed25519 } from '@noble/curves/ed25519';`, false)).toEqual(['library-import:@noble/curves/ed25519']);
        expect(names(`import type { JWTPayload } from 'jose';`)).toEqual([]);
    });

    it('finds algorithm literals only when asked, and ignores comments', () => {
        const src = `
            // crypto.sign('RS256') in a comment is not a use
            const alg = 'ES256';
            const curve = \`Ed25519\`;
            const hybrid = 'ML-DSA-65';
            const notOne = 'ES2022';
        `;
        expect(names(src)).toEqual(['algorithm-literal:ES256', 'algorithm-literal:Ed25519', 'algorithm-literal:ML-DSA-65']);
        expect(names(src, false)).toEqual([]);
    });

    it('does not read a method called sign on something else as a use', () => {
        expect(names(`jwtLike.sign(payload); request.verify(); keys.createPublicKey();`)).toEqual([]);
    });
});
