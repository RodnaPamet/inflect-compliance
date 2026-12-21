/**
 * The cutover rehearsal's pure half (P13.1b): the CSV files a migration
 * export becomes, and the reconciliation that is complete only when every
 * team record arrived under its source id, nothing else did, and the source
 * held something.
 */
import { crmCutoverFiles, reconcileCrmCutover } from '@/lib/crm/migration-cutover';

const exported = {
    accounts: [
        { id: 'a1', name: 'Alpha', status: 'CUSTOMER', visibility: 'TEAM', identifiers: [{ kind: 'COMPANY_NUMBER', jurisdiction: 'BG', value: '200000017' }] },
        { id: 'a2', name: '=HYPERLINK("x")', status: 'PROSPECT', visibility: 'TEAM', identifiers: [] },
        { id: 'a3', name: 'Mine', status: 'PROSPECT', visibility: 'PRIVATE', identifiers: [] },
    ],
    people: [
        { id: 'p1', fullName: 'Ann', emailAddress: 'ann@example.test', phoneNumber: null, visibility: 'TEAM' },
        { id: 'p2', fullName: 'Hidden', emailAddress: null, phoneNumber: null, visibility: 'PRIVATE' },
    ],
    'account-people': [
        { id: 'l1', personId: 'p1', accountId: 'a2' },
        { id: 'l2', personId: 'p1', accountId: 'a1' },
        { id: 'l3', personId: 'p1', accountId: 'a3' },
    ],
};

describe('crmCutoverFiles', () => {
    const files = crmCutoverFiles(exported);
    it('writes team records under their source ids, neutralising formulas', () => {
        expect(files.accounts.csv.split('\n')[0]).toBe('"externalId","name","companyNumber","jurisdiction","status"');
        expect(files.accounts.csv).toContain('"a1","Alpha","200000017","BG","CUSTOMER"');
        expect(files.accounts.csv).toContain(`"a2","'=HYPERLINK(""x"")"`);
        expect(files.accounts.rows).toBe(2);
        expect(files.people.csv).toContain('"p1","Ann","ann@example.test","","a1"');
    });
    it('names what the import cannot carry', () => {
        expect(files.excludedPrivate).toEqual([{ kind: 'accounts', id: 'a3' }, { kind: 'people', id: 'p2' }]);
        expect(files.unmigratedLinks).toEqual([{ personId: 'p1', accountId: 'a2' }]);
    });
});

describe('reconcileCrmCutover', () => {
    const files = crmCutoverFiles(exported);
    const base = {
        files,
        sourceAccounts: ['a1', 'a2', 'a3'],
        sourcePeople: ['p1', 'p2'],
        sourceLinks: exported['account-people'].map(({ personId, accountId }) => ({ personId, accountId })),
    };
    it('is complete when every team record and carried link arrived', () => {
        const r = reconcileCrmCutover({
            ...base,
            targetAliases: { accounts: new Map([['a1', 't1'], ['a2', 't2']]), people: new Map([['p1', 'tp1']]) },
            targetLinks: [{ personId: 'p1', accountId: 'a1' }],
        });
        expect(r.complete).toBe(true);
    });
    it('names a missing record, an unexpected one and a lost link', () => {
        const r = reconcileCrmCutover({
            ...base,
            targetAliases: { accounts: new Map([['a1', 't1'], ['zz', 't9']]), people: new Map([['p1', 'tp1']]) },
            targetLinks: [],
        });
        expect(r).toMatchObject({
            missing: { accounts: ['a2'], people: [] },
            unexpected: { accounts: ['zz'], people: [] },
            missingLinks: [{ personId: 'p1', accountId: 'a1' }],
            complete: false,
        });
    });
    it('never calls an empty source complete', () => {
        const empty = crmCutoverFiles({ accounts: [], people: [], 'account-people': [] });
        const r = reconcileCrmCutover({
            files: empty, sourceAccounts: [], sourcePeople: [], sourceLinks: [],
            targetAliases: { accounts: new Map(), people: new Map() }, targetLinks: [],
        });
        expect(r.complete).toBe(false);
    });
});
