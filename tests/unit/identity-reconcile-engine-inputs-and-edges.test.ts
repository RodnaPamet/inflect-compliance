/**
 * The reconcile engine's handling of its less common inputs: a directory link
 * found through a UPN rather than a login, a service-token login worn by a
 * person, aliases naming several employees (or one not on the roster), caller
 * configuration overriding the defaults, and the re-key lookup's memo.
 */
import {
    makeRekeyLookup,
    reconcile,
    type CanonicalAccount,
    type DirectoryAccount,
    type EngineInput,
    type RosterEmployee,
} from '@/lib/identity/reconcile/engine';

const NOW = '2026-12-01T00:00:00Z';

function employee(id: string, over: Partial<RosterEmployee> = {}): RosterEmployee {
    return { id, fullName: 'Maria Petrova', status: 'ACTIVE', ...over };
}

function input(over: Partial<EngineInput>): EngineInput {
    return { accounts: [], roster: [], directory: [], aliases: [], now: NOW, ...over };
}

function directory(over: Partial<DirectoryAccount>): DirectoryAccount {
    return {
        connectionId: 'conn-ad',
        email: 'someone@corp.example.com',
        linkFresh: true,
        linkedEmployeeId: 'e1',
        ...over,
    };
}

describe('the directory bridge', () => {
    it('links an account through the local part of a UPN when the link has no samAccountName', () => {
        const res = reconcile(
            input({
                accounts: [{ accountKey: 'mpetrova' }],
                roster: [employee('e1')],
                directory: [
                    directory({ samAccountName: null, userPrincipalName: 'mpetrova@corp.example.com' }),
                ],
            })
        );
        const [r] = res.resolutions;
        expect(r.outcome).toBe('LINKED');
        expect(r.employeeId).toBe('e1');
        expect(r.method).toBe('DIRECTORY_BRIDGE');
        expect(r.signals[0].evidence).toBe('conn-ad:mpetrova');
    });

    it('indexes nothing for a directory account with neither a login nor a UPN', () => {
        const res = reconcile(
            input({
                accounts: [{ accountKey: 'mpetrova' }],
                roster: [employee('e1')],
                directory: [directory({ samAccountName: null, userPrincipalName: null })],
            })
        );
        const [r] = res.resolutions;
        expect(r.outcome).toBe('UNMATCHED');
        expect(r.method).toBe('NO_CANDIDATES');
        expect(res.metrics.comparisons).toBe(0);
    });
});

describe('the non-person rule', () => {
    it('keeps a service-token login a person when the display name is a human name', () => {
        const account: CanonicalAccount = { accountKey: 'svc.mpetrova', displayName: 'Maria Petrova' };
        const res = reconcile(input({ accounts: [account] }));
        const [r] = res.resolutions;
        expect(r.outcome).not.toBe('NON_PERSON');
        expect(r.outcome).toBe('UNMATCHED');
        expect(res.metrics.byOutcome.NON_PERSON).toBe(0);
    });

    it('classifies when the display name is itself service-shaped', () => {
        const res = reconcile(
            input({ accounts: [{ accountKey: 'svc.backup', displayName: 'Backup Service' }] })
        );
        const [r] = res.resolutions;
        expect(r.outcome).toBe('NON_PERSON');
        expect(r.note).toBe('service token: svc');
    });

    it('uses the caller-supplied service tokens instead of the defaults, case-folded', () => {
        const res = reconcile(
            input({
                accounts: [{ accountKey: 'kiosk.lobby' }, { accountKey: 'svc.backup' }],
                config: { serviceTokens: ['KIOSK'] },
            })
        );
        expect(res.resolutions.map((r) => r.outcome)).toEqual(['NON_PERSON', 'UNMATCHED']);
        expect(res.resolutions[0].note).toBe('service token: kiosk');
    });
});

describe('aliases', () => {
    it('two aliases for one login are a strong tie, never a pick', () => {
        const res = reconcile(
            input({
                accounts: [{ accountKey: 'shared01' }],
                roster: [employee('e1'), employee('e2', { fullName: 'Elena Georgieva' })],
                aliases: [
                    { accountKey: 'shared01', employeeId: 'e2' },
                    { accountKey: 'SHARED01', employeeId: 'e1' },
                ],
            })
        );
        const [r] = res.resolutions;
        expect(r.outcome).toBe('AMBIGUOUS');
        expect(r.method).toBe('STRONG_SIGNAL_TIE');
        expect(r.employeeId).toBeNull();
        expect(r.candidates.map((c) => c.employeeId)).toEqual(['e1', 'e2']);
    });

    it('an alias naming an employee who is not on the roster is never compared', () => {
        const res = reconcile(
            input({
                accounts: [{ accountKey: 'gone01' }],
                roster: [employee('e1')],
                aliases: [{ accountKey: 'gone01', employeeId: 'not-on-roster' }],
            })
        );
        const [r] = res.resolutions;
        expect(r.outcome).toBe('UNMATCHED');
        expect(r.method).toBe('NO_CANDIDATES');
        // Blocked (the alias produced an id) but nothing was compared.
        expect(res.metrics.blockedAccounts).toBe(1);
        expect(res.metrics.comparisons).toBe(0);
    });
});

describe('maxCandidates', () => {
    it('carries only as many candidates as configured, highest first', () => {
        const roster = ['e1', 'e2', 'e3'].map((id) =>
            employee(id, { workEmail: 'team@corp.example.com' })
        );
        const res = reconcile(
            input({
                accounts: [{ accountKey: 'team', email: 'team@corp.example.com' }],
                roster,
                config: { maxCandidates: 1 },
            })
        );
        const [r] = res.resolutions;
        expect(r.outcome).toBe('AMBIGUOUS');
        expect(r.candidates).toHaveLength(1);
        expect(r.candidates[0].employeeId).toBe('e1');
        expect(res.metrics.comparisons).toBe(3);
    });
});

describe('a strong signal on a terminated record whose name gives no key', () => {
    it('is a suggestion at the leaver, never a link or a re-key', () => {
        const leaver = employee('e-old', {
            fullName: '',
            status: 'TERMINATED',
            employeeNumber: '4711',
            endDate: '2025-01-01',
        });
        const res = reconcile(
            input({
                accounts: [{ accountKey: 'x4711', employeeNumber: '4711' }],
                roster: [leaver, employee('e-new', { fullName: '' })],
            })
        );
        const [r] = res.resolutions;
        expect(r.outcome).toBe('SUGGESTED');
        expect(r.employeeId).toBe('e-old');
        expect(r.method).toBe('STRONG_MATCH_ON_LEAVER');
    });
});

describe('makeRekeyLookup', () => {
    const roster: RosterEmployee[] = [
        employee('e-old', { status: 'TERMINATED', endDate: '2025-01-01' }),
        employee('e-new', { startDate: '2025-02-01' }),
    ];

    it('finds the successor from the full name when no given or family name is stored', () => {
        const lookup = makeRekeyLookup(roster);
        expect(lookup(roster[0])?.id).toBe('e-new');
    });

    it('answers a repeated question with the same object from its memo', () => {
        const lookup = makeRekeyLookup(roster);
        const first = lookup(roster[0]);
        expect(lookup(roster[0])).toBe(first);
        expect(first?.id).toBe('e-new');
    });

    it('memoises a null answer too', () => {
        const lonely = employee('e-alone', {
            fullName: 'Georgi Dimitrov',
            status: 'TERMINATED',
            endDate: '2025-01-01',
        });
        const lookup = makeRekeyLookup([lonely]);
        expect(lookup(lonely)).toBeNull();
        expect(lookup(lonely)).toBeNull();
    });

    it('a terminated record with no name has no successor', () => {
        const nameless = employee('e-x', { fullName: '', status: 'TERMINATED' });
        const lookup = makeRekeyLookup([nameless, employee('e-y', { fullName: '' })]);
        expect(lookup(nameless)).toBeNull();
    });
});
