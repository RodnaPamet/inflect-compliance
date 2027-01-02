/**
 * The one-person export's reader (F4 step 3) over a fake client: what it reads
 * for each use, what it never exports, and that a cut or a table held across
 * workspaces is said, never passed over.
 */
import { collectPersonSection, isSecretField, kindOfColumn } from '@/lib/dsar-person-export/collect';
import { Prisma } from '@prisma/client';

type Call = { model: string; args: { where: Record<string, unknown>; select: Record<string, true>; take: number } };

function fakeDb(rowsFor: (model: string, args: Call['args']) => Record<string, unknown>[]) {
    const calls: Call[] = [];
    const db = new Proxy({}, {
        get: (_t, key: string) => ({
            findMany: async (args: Call['args']) => {
                const model = key.charAt(0).toUpperCase() + key.slice(1);
                calls.push({ model, args });
                return rowsFor(model, args);
            },
        }),
    });
    return { db, calls };
}

const fieldsOf = (model: string) => Prisma.dmmf.datamodel.models.find((m) => m.name === model)!.fields;

describe('collectPersonSection', () => {
    it('reads a SUBJECT row without its secrets, in the workspace only', async () => {
        const { db, calls } = fakeDb(() => [{ id: 's1' }]);
        const out = await collectPersonSection(db, { UserSession: { userId: 'SUBJECT' } }, { ACCOUNT: 'u1' }, { tenantId: 't1' });
        const session = calls.find((c) => c.model === 'UserSession' && c.args.where.userId)!;
        expect(session.args.where).toEqual({ userId: 'u1', tenantId: 't1' });
        expect(Object.keys(session.args.select).some(isSecretField)).toBe(false);
        expect(out.tables.find((t) => t.model === 'UserSession' && t.column === 'userId')).toMatchObject({ use: 'SUBJECT', truncated: false });
    });

    it('reads only the id, the role and the dates of a NAMED row, stamps included', async () => {
        const { db, calls } = fakeDb(() => []);
        await collectPersonSection(db, { CrmAccount: { ownerUserId: 'NAMED' } }, { ACCOUNT: 'u1' }, { tenantId: 't1' });
        const owner = calls.find((c) => c.args.where.ownerUserId)!;
        expect(Object.keys(owner.args.select).sort()).toEqual(['createdAt', 'id', 'ownerUserId', 'updatedAt']);
        // A stamp the manifest leaves out is read as NAMED.
        expect(calls.some((c) => c.args.where.createdByUserId === 'u1')).toBe(true);
    });

    it('reads nothing for a kind of person the request did not find', async () => {
        const { db, calls } = fakeDb(() => []);
        await collectPersonSection(db, { Device: { employeeId: 'SUBJECT' } }, { ACCOUNT: 'u1' }, { tenantId: 't1' });
        expect(calls.some((c) => 'employeeId' in c.args.where)).toBe(false);
    });

    it('reports a cut table as truncated, never as whole', async () => {
        const { db } = fakeDb((_m, args) => Array.from({ length: args.take }, (_, i) => ({ id: `r${i}` })));
        const out = await collectPersonSection(db, { UserSession: { userId: 'SUBJECT' } }, { ACCOUNT: 'u1' }, { tenantId: 't1', rowCap: 3 });
        const t = out.tables.find((x) => x.column === 'userId')!;
        expect(t.rows).toHaveLength(3);
        expect(t.truncated).toBe(true);
    });

    it('does not read a table held across workspaces unless named, and says so', async () => {
        const { db, calls } = fakeDb(() => [{ id: 'u1' }]);
        const out = await collectPersonSection(db, { User: {}, Account: { userId: 'SUBJECT' } }, { ACCOUNT: 'u1' }, { tenantId: 't1', crossWorkspaceModels: ['User'] });
        expect(calls.find((c) => c.model === 'User')!.args.where).toEqual({ id: 'u1' });
        expect(calls.some((c) => c.model === 'Account')).toBe(false);
        expect(out.notRead).toContainEqual({ model: 'Account', column: 'userId', reason: 'HELD_ACROSS_WORKSPACES' });
    });

    it('lists what is left out and what is a key, with the reason', async () => {
        const { db } = fakeDb(() => []);
        const out = await collectPersonSection(
            db,
            { PasswordResetToken: { userId: { leftOut: 'a single-use token and its dates only' } }, User: { emailHash: 'KEY' } },
            { ACCOUNT: 'u1' },
            { tenantId: 't1', crossWorkspaceModels: ['User'] },
        );
        expect(out.notRead).toEqual(expect.arrayContaining([
            { model: 'PasswordResetToken', column: 'userId', reason: 'LEFT_OUT', note: 'a single-use token and its dates only' },
            { model: 'User', column: 'emailHash', reason: 'KEY' },
        ]));
    });
});

describe('kindOfColumn', () => {
    it('reads the kind from the foreign key first, then the name', () => {
        expect(kindOfColumn(fieldsOf('CrmAccountPerson'), 'personId')).toBe('CRM_CONTACT');
        expect(kindOfColumn(fieldsOf('Device'), 'employeeId')).toBe('EMPLOYEE');
        expect(kindOfColumn(fieldsOf('UserSession'), 'userId')).toBe('ACCOUNT');
        expect(kindOfColumn(fieldsOf('CrmAccount'), 'ownerUserId')).toBe('ACCOUNT');
    });

    it('searches a KEY column with the hashes given, and lists it as unread without them', async () => {
        const { db, calls } = fakeDb(() => [{ id: 'sub1' }]);
        const out = await collectPersonSection(db, { CrmSuppression: { contactHash: 'KEY' } }, { CRM_CONTACT: 'p1' }, { tenantId: 't1', keyValues: ['h1', 'h1', 'h2'] });
        expect(calls.find((c) => c.model === 'CrmSuppression')!.args.where).toEqual({ contactHash: { in: ['h1', 'h2'] }, tenantId: 't1' });
        expect(out.tables).toContainEqual(expect.objectContaining({ model: 'CrmSuppression', use: 'KEY', rows: [{ id: 'sub1' }] }));
        const none = await collectPersonSection(db, { CrmSuppression: { contactHash: 'KEY' } }, { CRM_CONTACT: 'p1' }, { tenantId: 't1' });
        expect(none.notRead).toContainEqual({ model: 'CrmSuppression', column: 'contactHash', reason: 'KEY' });
    });

    it('reads the rows of a via column through the person\'s own rows, and carries a cut forward', async () => {
        const { db, calls } = fakeDb((model) => (model === 'ErpEmployment' ? [{ id: 'emp1' }, { id: 'emp2' }] : [{ id: 'slip1' }]));
        const out = await collectPersonSection(
            db,
            { ErpEmployment: { employeeId: 'SUBJECT' }, ErpPayslip: { employmentId: { via: 'ErpEmployment' } } },
            { EMPLOYEE: 'e1' },
            { tenantId: 't1', rowCap: 1 },
        );
        expect(calls.find((c) => c.model === 'ErpPayslip')!.args.where).toEqual({ employmentId: { in: ['emp1'] }, tenantId: 't1' });
        expect(out.tables.find((t) => t.model === 'ErpPayslip')).toMatchObject({ use: 'SUBJECT', truncated: true });
    });
});
