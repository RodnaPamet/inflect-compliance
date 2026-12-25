/**
 * What an operator's restore manifest may say, and what releases a restore
 * hold: a manifest is read strictly or refused by code, and a release never
 * rests on part of the four checks.
 */
import {
    CRM_RESTORE_CHECK_KINDS,
    CRM_RESTORE_MANIFEST_CONTRACT,
    CRM_RESTORE_MANIFEST_LIST_MAX,
    CrmRestoreManifestError,
    manifestCounts,
    parseCrmRestoreManifest,
    restoreCheck,
    restoreChecksPass,
} from '@/lib/crm/restore-hold';

const contract = CRM_RESTORE_MANIFEST_CONTRACT;
const hash = (ch: string) => ch.repeat(64);

function refusal(value: unknown): string {
    try {
        parseCrmRestoreManifest(value);
    } catch (e) {
        if (e instanceof CrmRestoreManifestError) return e.code;
        throw e;
    }
    return 'ACCEPTED';
}

describe('a manifest that is read', () => {
    it('keeps each id and each contact point once, in a fixed order', () => {
        const manifest = parseCrmRestoreManifest({
            contract,
            deleted: { accounts: ['b', 'a', 'b'], people: ['p-1'], leads: ['l_2', 'l_1'] },
            suppressed: [
                { channel: 'PHONE', contactHash: hash('a') },
                { channel: 'EMAIL', contactHash: hash('b') },
                { channel: 'EMAIL', contactHash: hash('a') },
                { channel: 'EMAIL', contactHash: hash('b') },
            ],
            handedOff: ['i2', 'i1'],
        });
        expect(manifest).toEqual({
            contract,
            deleted: { accounts: ['a', 'b'], people: ['p-1'], leads: ['l_1', 'l_2'] },
            suppressed: [
                { channel: 'EMAIL', contactHash: hash('a') },
                { channel: 'EMAIL', contactHash: hash('b') },
                { channel: 'PHONE', contactHash: hash('a') },
            ],
            handedOff: ['i1', 'i2'],
        });
        expect(manifestCounts(manifest)).toEqual({
            deletedAccounts: 2,
            deletedPeople: 1,
            deletedLeads: 2,
            suppressed: 3,
            handedOff: 2,
        });
    });

    it('reads a list that was left out as empty', () => {
        const empty = { contract, deleted: { accounts: [], people: [], leads: [] }, suppressed: [], handedOff: [] };
        expect(parseCrmRestoreManifest({ contract })).toEqual(empty);
        expect(parseCrmRestoreManifest({ contract, deleted: {} })).toEqual(empty);
    });

    it('takes a list of exactly the limit', () => {
        const ids = Array.from({ length: CRM_RESTORE_MANIFEST_LIST_MAX }, (_, i) => `id${i}`);
        expect(parseCrmRestoreManifest({ contract, handedOff: ids }).handedOff).toHaveLength(ids.length);
    });
});

describe('a manifest that is refused, by code', () => {
    const tooMany = Array.from({ length: CRM_RESTORE_MANIFEST_LIST_MAX + 1 }, (_, i) => `id${i}`);

    it.each([
        ['nothing', null, 'SHAPE'],
        ['text', 'manifest', 'SHAPE'],
        ['a list', [], 'SHAPE'],
        ['a member it does not know', { contract, note: 'x' }, 'UNKNOWN_MEMBER'],
        ['no contract', {}, 'CONTRACT'],
        ['another contract', { contract: 'crm-restore-manifest/2' }, 'CONTRACT'],
        ['deletions that are text', { contract, deleted: 'all' }, 'DELETED'],
        ['deletions that are a list', { contract, deleted: ['a'] }, 'DELETED'],
        ['a kind of record it does not know', { contract, deleted: { deals: ['a'] } }, 'UNKNOWN_MEMBER'],
        ['deleted accounts that are not a list', { contract, deleted: { accounts: 'a' } }, 'DELETED'],
        ['a deleted id that is not text', { contract, deleted: { people: [7] } }, 'DELETED'],
        ['a deleted id with a character no id has', { contract, deleted: { leads: ['a b'] } }, 'DELETED'],
        ['too many deleted ids', { contract, deleted: { leads: tooMany } }, 'DELETED'],
        ['suppressions that are not a list', { contract, suppressed: {} }, 'SUPPRESSED'],
        ['too many suppressions', { contract, suppressed: tooMany }, 'SUPPRESSED'],
        ['an empty suppression', { contract, suppressed: [null] }, 'SUPPRESSED'],
        ['a suppression that is text', { contract, suppressed: ['x'] }, 'SUPPRESSED'],
        [
            'a suppression carrying more than its two members',
            { contract, suppressed: [{ channel: 'EMAIL', contactHash: hash('a'), address: 'person@shop.example' }] },
            'SUPPRESSED',
        ],
        ['a channel it does not know', { contract, suppressed: [{ channel: 'FAX', contactHash: hash('a') }] }, 'SUPPRESSED'],
        ['a hash that is not text', { contract, suppressed: [{ channel: 'EMAIL', contactHash: 1 }] }, 'SUPPRESSED'],
        [
            'an address in place of its hash',
            { contract, suppressed: [{ channel: 'EMAIL', contactHash: 'person@shop.example' }] },
            'SUPPRESSED',
        ],
        ['handed-off entries that are not ids', { contract, handedOff: [''] }, 'HANDED_OFF'],
    ])('%s', (_name, value, code) => {
        expect(refusal(value)).toBe(code);
    });
});

describe('the checks that release a hold', () => {
    const passing = CRM_RESTORE_CHECK_KINDS.map((kind) => restoreCheck(kind, [], {}));

    it('release it only when each of the four is there once and passed', () => {
        expect(restoreChecksPass(passing)).toBe(true);
        expect(restoreChecksPass([])).toBe(false);
        expect(restoreChecksPass(passing.slice(1))).toBe(false);
        // Four checks, one of them twice: the missing kind is not a pass.
        expect(restoreChecksPass([...passing.slice(1), passing[1]])).toBe(false);
        expect(restoreChecksPass([...passing, passing[0]])).toBe(false);
        expect(
            restoreChecksPass([restoreCheck('DELETIONS', ['DELETED_RECORD_PRESENT'], {}), ...passing.slice(1)]),
        ).toBe(false);
        expect(restoreChecksPass([{ ...passing[0], codes: ['OBJECT_MISSING'] }, ...passing.slice(1)])).toBe(false);
    });

    it('pass with no code, and name each code once with at most 20 ids to follow up', () => {
        expect(restoreCheck('OBJECTS', [], { checked: 3 })).toEqual({
            kind: 'OBJECTS',
            passed: true,
            codes: [],
            counts: { checked: 3 },
        });
        const ids = Array.from({ length: 25 }, (_, i) => `obj${i}`);
        expect(
            restoreCheck('OBJECTS', ['OBJECT_MISSING', 'OBJECT_ALTERED', 'OBJECT_MISSING'], { checked: 25 }, ids, hash('c')),
        ).toEqual({
            kind: 'OBJECTS',
            passed: false,
            codes: ['OBJECT_MISSING', 'OBJECT_ALTERED'],
            counts: { checked: 25 },
            ids: ids.slice(0, 20),
            digest: hash('c'),
        });
    });
});
