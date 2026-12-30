/**
 * A workspace's data key is wrapped under a key derived for wrapping alone.
 *
 * Two forms are read: the earlier one, sealed with the key that opens `v1:`
 * field values, and `dk1:`, sealed under its own derivation. Which one is
 * written is `DEK_WRAPPED_UNDER_OWN_KEY`; the mock below lets a test write either.
 */
let ownKey = false;
jest.mock('@/lib/security/dek-wrap-activation', () => ({
    get DEK_WRAPPED_UNDER_OWN_KEY() {
        return ownKey;
    },
}));

import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import {
    _resetKeyCache,
    decryptField,
    encryptField,
    isEncryptedValue,
    isSealedEnvelope,
    unwrapKeyMaterial,
    wrapKeyMaterial,
} from '@/lib/security/encryption';
import { generateDek, isWrappedDek, unwrapDek, wrapDek } from '@/lib/security/tenant-keys';

const FIRST = 'a'.repeat(48);
const SECOND = 'b'.repeat(48);
const saved = { ...process.env };

function masterKeys(current: string, previous?: string): void {
    process.env.DATA_ENCRYPTION_KEY = current;
    if (previous) process.env.DATA_ENCRYPTION_KEY_PREVIOUS = previous;
    else delete process.env.DATA_ENCRYPTION_KEY_PREVIOUS;
    _resetKeyCache();
}

function wrapAs(form: 'v1' | 'dk1', dek: Buffer): string {
    ownKey = form === 'dk1';
    return wrapDek(dek);
}

const withPrefix = (prefix: string, value: string) => prefix + value.slice(value.indexOf(':') + 1);

beforeEach(() => masterKeys(FIRST));
afterEach(() => (ownKey = false));
afterAll(() => {
    process.env = saved;
    _resetKeyCache();
});

describe('wrapDek and unwrapDek', () => {
    it.each(['v1', 'dk1'] as const)('a %s wrap is read back whichever form is being written', (form) => {
        const dek = generateDek();
        const wrapped = wrapAs(form, dek);
        expect(wrapped.startsWith(`${form}:`)).toBe(true);
        for (const writer of [false, true]) {
            ownKey = writer;
            expect(isWrappedDek(wrapped)).toBe(true);
            expect(unwrapDek(wrapped).equals(dek)).toBe(true);
        }
    });

    it.each(['v1', 'dk1'] as const)('a %s wrap follows a master-key rotation', (form) => {
        const dek = generateDek();
        const wrapped = wrapAs(form, dek);

        masterKeys(SECOND, FIRST);
        expect(unwrapDek(wrapped).equals(dek)).toBe(true);
        // What the rotation does to it: open, and wrap again under the new key.
        const rewrapped = wrapAs('dk1', unwrapDek(wrapped));

        masterKeys(SECOND);
        expect(() => unwrapDek(wrapped)).toThrow();
        expect(unwrapDek(rewrapped).equals(dek)).toBe(true);
    });

    it('refuses a damaged dk1 wrap, and one that holds something other than a key', () => {
        const wrapped = wrapAs('dk1', generateDek());
        const damaged = wrapped.slice(0, 20) + (wrapped[20] === 'A' ? 'B' : 'A') + wrapped.slice(21);
        expect(() => unwrapDek(damaged)).toThrow();
        expect(() => unwrapDek(wrapKeyMaterial('dG9vIHNob3J0'))).toThrow(/decoded DEK has length/);
    });
});

describe('a wrapped key and a field value are never read as each other', () => {
    it('no field read opens a dk1 wrap, under its own prefix or a field one', () => {
        const wrapped = wrapAs('dk1', generateDek());
        expect(isEncryptedValue(wrapped)).toBe(false);
        expect(isSealedEnvelope(wrapped)).toBe(false);
        expect(() => decryptField(wrapped)).toThrow();
        expect(() => decryptField(withPrefix('v1:', wrapped))).toThrow();
    });

    it('no key read opens a field value', () => {
        const field = encryptField(generateDek().toString('base64'));
        expect(() => unwrapKeyMaterial(field)).toThrow('not a wrapped key');
        expect(() => unwrapKeyMaterial(withPrefix('dk1:', field))).toThrow();
    });
});

describe('the restore drill, which carries its own copy of the unwrap', () => {
    const remote = fs.readFileSync(path.resolve(__dirname, '../../deploy/restore-drill/remote.sh'), 'utf8');
    const start = "<<'JS'\n";
    const script = remote.slice(remote.indexOf(start) + start.length, remote.indexOf('\nJS\n'));

    const drill = (values: string[], current: string, previous?: string) => {
        const run = spawnSync(process.execPath, ['-e', script], {
            input: values.join('\n'),
            encoding: 'utf8',
            env: {
                PATH: process.env.PATH,
                NODE_ENV: 'test',
                DATA_ENCRYPTION_KEY: current,
                ...(previous ? { DATA_ENCRYPTION_KEY_PREVIOUS: previous } : {}),
            },
        });
        return run.stdout.trim();
    };

    it('opens both forms, and says when it took the previous key or none fitted', () => {
        const values = [wrapAs('v1', generateDek()), wrapAs('dk1', generateDek())];
        expect(drill(values, FIRST)).toBe('current');
        expect(drill(values, SECOND, FIRST)).toBe('previous');
        expect(drill(values, SECOND)).toBe('refused');
        expect(drill([...values, encryptField('not a key')], FIRST)).toBe('refused');
        expect(drill([], FIRST)).toBe('none');
    });
});
