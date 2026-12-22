/**
 * The live AD provisioner when the directory answers ambiguously or the client
 * is partial: no single account, no objectGUID, no add/modify support, a
 * non-proven LDAP result code, a thrown non-Error, and the bind-credential and
 * connection fallbacks. Each must refuse or report UNKNOWN, never "applied".
 */
import {
    createActiveDirectoryProvisioner,
} from '@/app-layer/integrations/providers/active-directory/provisioner';

const BASE_DN = 'DC=corp,DC=example,DC=test';
const OU = `OU=Employees,${BASE_DN}`;
const GUID = '9d8b6065-231c-4c0c-a494-83ce83326f08';
const GUID_BYTES = Buffer.from('65608b9d1c230c4ca49483ce83326f08', 'hex');

type Entry = Record<string, unknown>;

interface FakeClientOptions {
    /** One answer per search call, in order; the last repeats. */
    searches?: Entry[][];
    searchThrows?: unknown;
    withAdd?: boolean;
    withModify?: boolean;
    withUnbind?: boolean;
    addThrows?: unknown;
    modifyThrows?: unknown;
    unbindThrows?: unknown;
}

function fakeClient(opts: FakeClientOptions = {}) {
    const binds: Array<{ dn: string; password: string }> = [];
    let searchCall = 0;
    const searches = opts.searches ?? [[]];
    const client: Record<string, unknown> = {
        isBound: true,
        bind: async (dn: string, password: string) => {
            binds.push({ dn, password });
        },
        search: async () => {
            if (opts.searchThrows !== undefined) throw opts.searchThrows;
            const answer = searches[Math.min(searchCall, searches.length - 1)];
            searchCall += 1;
            return { searchEntries: answer };
        },
    };
    if (opts.withAdd !== false) {
        client.add = async () => {
            if (opts.addThrows !== undefined) throw opts.addThrows;
        };
    }
    if (opts.withModify !== false) {
        client.modify = async () => {
            if (opts.modifyThrows !== undefined) throw opts.modifyThrows;
        };
    }
    if (opts.withUnbind !== false) {
        client.unbind = async () => {
            if (opts.unbindThrows !== undefined) throw opts.unbindThrows;
        };
    }
    return { client, binds };
}

function connectionWith(extra: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        url: 'ldaps://192.168.56.10:636',
        baseDN: BASE_DN,
        createOU: OU,
        writeBindDN: `CN=svc-write,OU=Service,${BASE_DN}`,
        writeBindPassword: 'pw',
        joinerWritesEnabled: true,
        ...extra,
    };
}

function build(client: Record<string, unknown>, connection: Record<string, unknown> = connectionWith(), createOU?: string) {
    return createActiveDirectoryProvisioner({
        connection,
        createOU,
        provider: { makeClient: async () => client } as never,
        generatePassword: () => 'Generated-1!',
    });
}

const PERSON = { identifier: 'petar@example.test', displayName: 'Petar Petrov', employeeId: 'emp-1' };

describe('session prerequisites', () => {
    it('throws for a missing URL, base DN or bind credentials before binding', async () => {
        const { client } = fakeClient();
        await expect(
            build(client, connectionWith({ url: undefined })).assignGroup(GUID, `CN=G,${BASE_DN}`),
        ).rejects.toThrow('Active Directory provisioner needs an LDAPS URL.');
        await expect(
            build(client, connectionWith({ baseDN: undefined })).assignGroup(GUID, `CN=G,${BASE_DN}`),
        ).rejects.toThrow('Active Directory provisioner needs a base DN.');
        await expect(
            build(
                client,
                connectionWith({ writeBindDN: undefined, writeBindPassword: undefined }),
            ).assignGroup(GUID, `CN=G,${BASE_DN}`),
        ).rejects.toThrow('Active Directory provisioner needs bind credentials.');
    });

    it('falls back to the read bind credentials when no write bind is configured', async () => {
        const { client, binds } = fakeClient({ withModify: false });
        const p = build(
            client,
            connectionWith({
                writeBindDN: undefined,
                writeBindPassword: undefined,
                bindDN: `CN=svc-read,${BASE_DN}`,
                bindPassword: 'read-pw',
            }),
        );
        await p.assignGroup(GUID, `CN=G,${BASE_DN}`);
        expect(binds).toEqual([{ dn: `CN=svc-read,${BASE_DN}`, password: 'read-pw' }]);
    });

    it('builds with the default provider when none is given', () => {
        const p = createActiveDirectoryProvisioner({ connection: connectionWith() });
        expect(p.provider).toBe('active-directory');
    });
});

describe('probeIdentifier', () => {
    it('reports a sAMAccountName clash with no readable objectGUID', async () => {
        const { client } = fakeClient({ searches: [[{ sAMAccountName: 'petar' }]] });
        const probe = await build(client).probeIdentifier('petar@example.test');
        expect(probe.kind).toBe('taken');
        if (probe.kind !== 'taken') return;
        expect(probe.namespace).toBe('sAMAccountName');
        expect(probe.externalUserId).toBeNull();
    });

    it('reports a thrown non-Error as UNKNOWN with its text', async () => {
        const { client } = fakeClient({ searchThrows: 'socket closed' });
        const probe = await build(client).probeIdentifier('maria@example.test');
        expect(probe.kind).toBe('unknown');
        if (probe.kind !== 'unknown') return;
        expect(probe.detail).toContain('socket closed');
    });
});

describe('createBlockedAccount', () => {
    it('takes the creation OU from the options over the connection', async () => {
        const { client } = fakeClient({ withAdd: false });
        const step = await build(
            client,
            connectionWith({ createOU: undefined }),
            `OU=Staff,${BASE_DN}`,
        ).createBlockedAccount(PERSON);
        expect(step).toEqual({
            kind: 'refused',
            detail: 'This LDAP client cannot create entries (no add support).',
        });
    });

    it('is indeterminate when the created account cannot be read back', async () => {
        const { client } = fakeClient({ searches: [[]] });
        const step = await build(client).createBlockedAccount(PERSON);
        expect(step.kind).toBe('indeterminate');
        if (step.kind !== 'indeterminate') return;
        expect(step.detail).toContain('could not be read back');
    });

    it('is indeterminate when the read-back entry carries no objectGUID', async () => {
        const { client } = fakeClient({ searches: [[{ sAMAccountName: 'petar' }]] });
        const step = await build(client).createBlockedAccount(PERSON);
        expect(step.kind).toBe('indeterminate');
    });

    it('names a non-proven LDAP result code and leaves the outcome UNKNOWN', async () => {
        const busy = Object.assign(new Error('server busy'), { code: 51 });
        const { client } = fakeClient({ addThrows: busy });
        const step = await build(client).createBlockedAccount(PERSON);
        expect(step.kind).toBe('indeterminate');
        if (step.kind !== 'indeterminate') return;
        expect(step.detail).toContain('(LDAP result 51)');
        expect(step.detail).toContain('server busy');
    });

    it('reports a thrown non-Error by its text', async () => {
        const { client } = fakeClient({ addThrows: 'connection reset' });
        const step = await build(client).createBlockedAccount(PERSON);
        expect(step.kind).toBe('indeterminate');
        if (step.kind !== 'indeterminate') return;
        expect(step.detail).toContain('connection reset');
        expect(step.detail).not.toContain('LDAP result');
    });
});

describe('steps that modify an existing account', () => {
    const NO_MODIFY = { kind: 'refused', detail: 'This LDAP client cannot modify entries.' };
    const unresolved = `No single account resolved for ${GUID} under ${BASE_DN}.`;

    it('refuses every modify step on a client without modify support', async () => {
        const { client } = fakeClient({ withModify: false });
        const p = build(client);
        expect(await p.assignGroup(GUID, `CN=G,${BASE_DN}`)).toEqual(NO_MODIFY);
        expect(await p.issueCredential(GUID)).toEqual(NO_MODIFY);
        expect(await p.enableAccount(GUID, { userAccountControl: 514 })).toEqual(NO_MODIFY);
    });

    it('refuses when the GUID resolves to no account', async () => {
        const { client } = fakeClient({ searches: [[]] });
        const p = build(client);
        expect(await p.assignGroup(GUID, `CN=G,${BASE_DN}`)).toEqual({ kind: 'refused', detail: unresolved });
        expect(await p.issueCredential(GUID)).toEqual({ kind: 'refused', detail: unresolved });
        expect(await p.readAccountState(GUID)).toEqual({ kind: 'refused', detail: unresolved });
        expect(await p.enableAccount(GUID, { userAccountControl: 514 })).toEqual({
            kind: 'refused',
            detail: unresolved,
        });
    });

    it('refuses when the single entry carries no distinguishedName', async () => {
        const { client } = fakeClient({ searches: [[{ objectGUID: GUID_BYTES }]] });
        expect(await build(client).issueCredential(GUID)).toEqual({ kind: 'refused', detail: unresolved });
    });

    it('reads the prior state as UNKNOWN when the second read finds several entries', async () => {
        const dn = `CN=Maria Ivanova,${OU}`;
        const { client } = fakeClient({
            searches: [[{ distinguishedName: dn }], [{ userAccountControl: '514' }, { userAccountControl: '512' }]],
        });
        const read = await build(client).readAccountState(GUID);
        expect(read.kind).toBe('indeterminate');
        if (read.kind !== 'indeterminate') return;
        expect(read.detail).toContain('returned 2 entries');
    });
});

describe('close', () => {
    it('is a no-op before any session exists', async () => {
        const { client } = fakeClient();
        await expect(build(client).close()).resolves.toBeUndefined();
    });

    it('swallows an unbind failure and opens a fresh session afterwards', async () => {
        const { client, binds } = fakeClient({ unbindThrows: new Error('already closed'), withModify: false });
        const p = build(client);
        await p.assignGroup(GUID, `CN=G,${BASE_DN}`);
        await expect(p.close()).resolves.toBeUndefined();
        await p.assignGroup(GUID, `CN=G,${BASE_DN}`);
        expect(binds).toHaveLength(2);
    });

    it('tolerates a client with no unbind', async () => {
        const { client } = fakeClient({ withUnbind: false, withModify: false });
        const p = build(client);
        await p.assignGroup(GUID, `CN=G,${BASE_DN}`);
        await expect(p.close()).resolves.toBeUndefined();
    });
});
