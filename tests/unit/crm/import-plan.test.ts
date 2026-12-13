/**
 * Planning a CRM import (Inflect Business P03.3), without a database: what
 * each row of a mapped file will do. The reads are answered by a small fake
 * that applies the planner's own where clauses, visibility included, so a
 * private record of somebody else is invisible here exactly as it is under
 * row-level security.
 */
import { makeRequestContext } from '../../helpers/make-context';
import { planCrmImport, type CrmImportPlanInput } from '@/app-layer/usecases/crm/import-plan';
import { crmEmailHash } from '@/app-layer/usecases/crm/records';
import type { PrismaTx } from '@/lib/db-context';

type Row = Record<string, unknown>;

function matches(row: Row, where: Row): boolean {
    return Object.entries(where).every(([key, want]) => {
        if (key === 'tenantId') return true;
        if (key === 'OR') return (want as Row[]).some((w) => matches(row, w));
        if (want && typeof want === 'object' && 'in' in (want as Row)) return ((want as { in: unknown[] }).in).includes(row[key]);
        if (want && typeof want === 'object') return matches(row[key] as Row, want as Row);
        return row[key] === want;
    });
}

function fakeDb(tables: { accounts?: Row[]; persons?: Row[]; identifiers?: Row[]; aliases?: Row[] }): PrismaTx {
    const reader = (rows: Row[]) => ({ findMany: async ({ where }: { where: Row }) => rows.filter((r) => matches(r, where)) });
    const accounts = tables.accounts ?? [];
    return {
        crmAccount: reader(accounts),
        crmPerson: reader(tables.persons ?? []),
        crmIdentifier: reader((tables.identifiers ?? []).map((i) => ({ ...i, account: accounts.find((a) => a.id === i.accountId) }))),
        crmImportAlias: reader(tables.aliases ?? []),
    } as unknown as PrismaTx;
}

const ctx = makeRequestContext('OWNER', { userId: 'u-importer', tenantId: 't-1' });
const team = (id: string, name: string, extra: Row = {}) => ({
    id,
    name,
    fullName: name,
    nameKey: name.toLowerCase(),
    visibility: 'TEAM',
    ownerUserId: 'u-someone',
    ...extra,
});
const hidden = (id: string, name: string, extra: Row = {}) => team(id, name, { visibility: 'PRIVATE', ownerUserId: 'u-other', ...extra });

function input(kind: 'ACCOUNTS' | 'PEOPLE', headers: string[], mapping: CrmImportPlanInput['mapping'], rows: string[][]): CrmImportPlanInput {
    return {
        kind,
        sourceCode: 'legacy',
        headers,
        mapping,
        defaultJurisdiction: 'BG',
        rows: rows.map((cells, i) => ({ lineNumber: i + 2, cells })),
    };
}

describe('planning an accounts file', () => {
    const db = fakeDb({
        accounts: [
            team('a-albatross', 'Albatross Holdings'),
            team('a-claim-1', 'Copper Works'),
            team('a-claim-2', 'Copper Works Two'),
            hidden('a-secret', 'Secret Holdings'),
        ],
        identifiers: [
            { kind: 'COMPANY_NUMBER', jurisdiction: 'BG', value: '201234567', verified: true, accountId: 'a-albatross' },
            { kind: 'COMPANY_NUMBER', jurisdiction: 'BG', value: '202222222', verified: false, accountId: 'a-claim-1' },
            { kind: 'COMPANY_NUMBER', jurisdiction: 'BG', value: '202222222', verified: false, accountId: 'a-claim-2' },
            { kind: 'COMPANY_NUMBER', jurisdiction: 'BG', value: '209999999', verified: true, accountId: 'a-secret' },
        ],
        aliases: [
            { kind: 'ACCOUNTS', sourceCode: 'legacy', rowKey: 'ext:X1', accountId: 'a-albatross', personId: null },
            { kind: 'ACCOUNTS', sourceCode: 'legacy', rowKey: 'ext:X9', accountId: 'a-secret', personId: null },
            { kind: 'ACCOUNTS', sourceCode: 'other-source', rowKey: 'ext:X2', accountId: 'a-albatross', personId: null },
        ],
    });

    it('matches only a verified number, suggests a claim, and never sees a private record', async () => {
        const plan = await planCrmImport(
            db,
            ctx,
            input('ACCOUNTS', ['id', 'name', 'eik'], { externalId: 0, name: 1, companyNumber: 2 }, [
                ['X1', 'Albatross renamed', ''],
                ['X2', 'Albatross Holdings EOOD', 'BG201234567'],
                ['X3', 'Copper', '202222222'],
                ['X4', 'Secret Holdings Ltd', '209999999'],
                ['X9', 'Whatever', ''],
                ['X5', 'Albatros Holdings', ''],
                ['X6', 'Twin One', '205555555'],
                ['X7', 'Twin Two', 'BG205555555'],
                ['X8', '', ''],
            ]),
        );
        const at = (line: number) => plan.rows.get(line)!;
        // An alias from the same source; another source's alias is not this row's.
        expect(at(2)).toMatchObject({ status: 'READY', plan: 'MATCH', matchBasis: 'ALIAS', targetAccountId: 'a-albatross' });
        expect(at(3)).toMatchObject({ status: 'READY', plan: 'MATCH', matchBasis: 'VERIFIED_IDENTIFIER', targetAccountId: 'a-albatross' });
        expect(at(4)).toMatchObject({ status: 'NEEDS_REVIEW', matchBasis: 'UNVERIFIED_IDENTIFIER', suggestedIds: ['a-claim-1', 'a-claim-2'] });
        // Somebody else's private account carries the number: invisible, so a new record.
        expect(at(5)).toMatchObject({ status: 'READY', plan: 'CREATE', matchBasis: 'NEW', suggestedIds: [] });
        // An alias to a record the importer cannot see is refused, not followed.
        expect(at(6)).toMatchObject({ status: 'REJECTED', rejectReason: 'MATCHES_HIDDEN_RECORD' });
        expect(at(7)).toMatchObject({ status: 'NEEDS_REVIEW', matchBasis: 'NAME_SIMILARITY', suggestedIds: ['a-albatross'] });
        // One company number twice in a file: the second row is the first.
        expect(at(8)).toMatchObject({ status: 'READY', plan: 'CREATE' });
        expect(at(9)).toMatchObject({ status: 'REJECTED', rejectReason: 'DUPLICATE_IN_FILE', sameAsLine: 8 });
        expect(at(10)).toMatchObject({ status: 'REJECTED', rejectReason: 'NAME_MISSING' });
        for (const r of plan.rows.values()) {
            expect([...r.suggestedIds, r.targetAccountId]).not.toContain('a-secret');
        }
    });
});

describe('planning a people file', () => {
    const db = fakeDb({
        accounts: [team('a-1', 'Linden Ltd')],
        persons: [
            team('p-maria', 'Maria Ivanova', { emailHash: crmEmailHash('maria@example.test'), phoneHash: null }),
            team('p-sales', 'Sales Desk', { emailHash: crmEmailHash('office@example.test'), phoneHash: null }),
            hidden('p-hidden', 'Hidden Person', { emailHash: crmEmailHash('hidden@example.test'), phoneHash: null }),
        ],
        aliases: [{ kind: 'ACCOUNTS', sourceCode: 'legacy', rowKey: 'ext:L1', accountId: 'a-1', personId: null }],
    });

    it('matches an address only with the same name, and holds a shared mailbox, a second spelling and an unknown account', async () => {
        const plan = await planCrmImport(
            db,
            ctx,
            input('PEOPLE', ['name', 'email', 'account'], { fullName: 0, email: 1, accountExternalId: 2 }, [
                ['Maria Ivanova', 'MARIA@example.test', 'L1'],
                ['Petar Georgiev', 'office@example.test', ''],
                ['Hidden Person', 'hidden@example.test', ''],
                ['Elena Koleva', 'elena@example.test', ''],
                ['Елена Колева', 'elena@example.test', ''],
                ['Ivo Ivanov', 'ivo@example.test', ''],
                ['ivo  ivanov', 'IVO@example.test', ''],
                ['Nobody Known', 'nobody@example.test', 'NOPE'],
            ]),
        );
        const at = (line: number) => plan.rows.get(line)!;
        expect(at(2)).toMatchObject({ plan: 'MATCH', matchBasis: 'CONTACT_AND_NAME', targetPersonId: 'p-maria', linkAccountId: 'a-1' });
        // A shared mailbox is not a person: another name at a known address waits for a decision.
        expect(at(3)).toMatchObject({ status: 'NEEDS_REVIEW', matchBasis: 'SAME_CONTACT', suggestedIds: ['p-sales'] });
        expect(at(4)).toMatchObject({ status: 'READY', plan: 'CREATE', suggestedIds: [] });
        expect(at(5)).toMatchObject({ status: 'READY', plan: 'CREATE' });
        // The same address under a Cyrillic spelling: a person decides whether it is the same person.
        expect(at(6)).toMatchObject({ status: 'NEEDS_REVIEW', matchBasis: 'SAME_IN_FILE', sameAsLine: 5 });
        expect(at(7)).toMatchObject({ status: 'READY', plan: 'CREATE' });
        // The same address and the same name, spelt with other case and spacing: the same row.
        expect(at(8)).toMatchObject({ status: 'REJECTED', rejectReason: 'DUPLICATE_IN_FILE', sameAsLine: 7 });
        expect(at(9)).toMatchObject({ status: 'REJECTED', rejectReason: 'ACCOUNT_NOT_FOUND' });
        for (const r of plan.rows.values()) {
            expect([...r.suggestedIds, r.targetPersonId]).not.toContain('p-hidden');
        }
    });
});
