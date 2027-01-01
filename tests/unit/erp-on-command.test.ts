/**
 * `scripts/erp-on.ts` switches ERP on for one named workspace. It sets the
 * grant and, only where nobody has decided a plan, the plan; it never undoes a
 * person's decision, and never reads done while ERP could not open.
 */
import { WORKSPACE_SLUG, runErpOn, type ErpOnFacts, type ErpOrganizationFacts } from '../../scripts/erp-on';

const ORG: ErpOrganizationFacts = {
    slug: 'some-org',
    edition: 'COMPLIANCE',
    workspaces: 2,
    granted: false,
    billingMode: 'SAAS',
    term: { access: 'NONE', phase: 'NO_SUBSCRIPTION' },
};
const SELF_HOSTED: Partial<ErpOrganizationFacts> = { billingMode: 'SELFHOSTED', term: { access: 'FULL', phase: 'SELF_HOSTED_DEFAULT' } };
const ACTIVE = { access: 'FULL', phase: 'ACTIVE' } as const;

const facts = (org: Partial<ErpOrganizationFacts> | null = {}, rest: Partial<ErpOnFacts> = {}): ErpOnFacts => ({
    organization: org && { ...ORG, ...org },
    switchedOff: false,
    flagNamesIt: true,
    open: false,
    ...rest,
});

/** ERP opens, as the gate decides it: the flag, the grant, the plan. */
const settle = (f: ErpOnFacts): ErpOnFacts => ({ ...f, open: f.flagNamesIt && !!f.organization?.granted && f.organization.term.access === 'FULL' });

async function run(start: ErpOnFacts | null, argv: string[] = [], opts: { activated?: boolean; opens?: boolean } = {}) {
    const lines: string[] = [];
    const changed: string[] = [];
    let now = start;
    const change = (org: Partial<ErpOrganizationFacts>) => {
        if (!now?.organization) return;
        now = { ...now, organization: { ...now.organization, ...org } };
        if (opts.opens !== false) now = settle(now);
    };
    const code = await runErpOn(argv, {
        read: async (slug) => (slug === WORKSPACE_SLUG ? now : null),
        grant: async (slug) => {
            changed.push(`grant ${slug}`);
            change({ granted: true });
        },
        activate: async (slug) => {
            changed.push(`plan ${slug}`);
            if (opts.activated === false) return 'REFUSED PAYMENT_HELD';
            change({ term: ACTIVE });
            return 'APPLIED';
        },
        print: (l) => lines.push(l),
    });
    return { code, changed, lines, out: lines.join('\n') };
}

it('reports without changing anything, and sets the grant and the plan with --confirm', async () => {
    const report = await run(facts());
    expect([report.code, report.changed]).toEqual([0, []]);
    expect(report.out).toContain('still to do: the grant and the plan. Nothing was changed.');
    const done = await run(facts(), ['--confirm']);
    expect([done.code, done.changed]).toEqual([0, ['grant some-org', 'plan some-org']]);
    expect(done.out).toContain('done: ERP is on for the workspace');
    // The public log's filter keeps only lines with this prefix, and the
    // organization's own short name is not among them.
    const all = [...report.lines, ...done.lines];
    expect(all.filter((l) => !l.startsWith('[erp-on] '))).toEqual([]);
    expect(all.filter((l) => l.includes('some-org'))).toEqual([]);
});

it('records no plan where billing is self-hosted or a plan is already in force', async () => {
    for (const org of [SELF_HOSTED, { term: ACTIVE }]) {
        const done = await run(facts(org), ['--confirm']);
        expect([done.code, done.changed]).toEqual([0, ['grant some-org']]);
    }
});

it('says the release flag is still missing, whichever step runs first', async () => {
    const done = await run(facts({}, { flagNamesIt: false }), ['--confirm']);
    expect(done.code).toBe(0);
    expect(done.out).toContain('the release flag does not name the workspace on this server yet');
    expect(done.out).not.toContain('ERP is on');
    const again = await run(facts({ granted: true, term: ACTIVE }, { flagNamesIt: false }), ['--confirm']);
    expect([again.code, again.changed]).toEqual([0, []]);
    expect(again.out).toContain('the release flag does not name the workspace');
});

it('does nothing where ERP is on already', async () => {
    const r = await run(settle(facts({ granted: true, term: ACTIVE })), ['--confirm']);
    expect([r.code, r.changed]).toEqual([0, []]);
    expect(r.out).toContain('ERP is on already');
});

it.each<[string, ErpOnFacts | null]>([
    ['there is no live workspace', null],
    ['belongs to no organization', facts(null)],
    ['is an audit firm', facts({ edition: 'AUDIT' })],
    ['switched ERP off for itself', facts({}, { switchedOff: true })],
    ['ERP plan reads SUSPENDED', facts({ term: { access: 'READ_ONLY', phase: 'SUSPENDED' } })],
    ['ERP plan reads ENDED', facts({ term: { access: 'NONE', phase: 'ENDED' } })],
])('refuses: %s', async (why, start) => {
    const r = await run(start, ['--confirm']);
    expect([r.code, r.changed]).toEqual([1, []]);
    expect(r.out).toContain('REFUSED');
    expect(r.out).toContain(why);
});

it('fails when the change does not read back, or ERP stays closed with everything in place', async () => {
    const refused = await run(facts(), ['--confirm'], { activated: false });
    expect(refused.code).toBe(1);
    expect(refused.out).toContain('plan activation recorded: REFUSED PAYMENT_HELD');
    expect(refused.out).toContain('FAILED');
    const closed = await run(facts(SELF_HOSTED), ['--confirm'], { opens: false });
    expect(closed.code).toBe(1);
    expect(closed.out).toContain('still reads closed');
});

it('takes no other word', async () => {
    const r = await run(facts(), ['another-workspace', '--confirm']);
    expect([r.code, r.changed]).toEqual([2, []]);
});
