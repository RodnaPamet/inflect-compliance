/**
 * `scripts/audit-firm.ts` turns one named organization into an audit firm, and
 * only while it is what its owner has just created: anybody may take a free
 * short name, so an organization with other people or with data is refused.
 */
import { FIRM_SLUG, runAuditFirm, type AuditFirmRow } from '../../scripts/audit-firm';

const FRESH: AuditFirmRow = {
    createdAt: new Date('2026-12-29T10:00:00Z'),
    edition: 'COMPLIANCE',
    memberRoles: ['ORG_OWNER'],
    workspaces: 0,
};

async function run(row: AuditFirmRow | null, argv: string[] = [], write: (r: AuditFirmRow) => AuditFirmRow = (r) => ({ ...r, edition: 'AUDIT' })) {
    const lines: string[] = [];
    const changed: string[] = [];
    let now = row;
    const code = await runAuditFirm(argv, {
        read: async (slug) => (slug === FIRM_SLUG ? now : null),
        setAudit: async (slug) => {
            changed.push(slug);
            now = now && write(now);
        },
        print: (l) => lines.push(l),
    });
    return { code, changed, out: lines.join('\n'), lines };
}

it('reports without changing anything, and changes it with --confirm', async () => {
    const report = await run(FRESH);
    expect([report.code, report.changed]).toEqual([0, []]);
    expect(report.out).toContain('created 2026-12-29T10:00:00.000Z, members 1, workspaces 0');
    const done = await run(FRESH, ['--confirm']);
    expect([done.code, done.changed]).toEqual([0, [FIRM_SLUG]]);
    // The public log's filter keeps only lines with this prefix.
    expect([...report.lines, ...done.lines].filter((l) => !l.startsWith('[audit-firm] '))).toEqual([]);
});

it.each<[string, AuditFirmRow | null]>([
    ['there is none', null],
    ['somebody else is in it', { ...FRESH, memberRoles: ['ORG_OWNER', 'ORG_READER'] }],
    ['its one member does not own it', { ...FRESH, memberRoles: ['ORG_ADMIN'] }],
    ['it has a workspace', { ...FRESH, workspaces: 1 }],
])('refuses when %s', async (_what, row) => {
    const r = await run(row, ['--confirm']);
    expect([r.code, r.changed]).toEqual([1, []]);
    expect(r.out).toContain('REFUSED');
});

it('leaves a firm that is set up alone, whatever it holds by now', async () => {
    const r = await run({ ...FRESH, edition: 'AUDIT', memberRoles: ['ORG_OWNER', 'ORG_READER'], workspaces: 4 }, ['--confirm']);
    expect([r.code, r.changed]).toEqual([0, []]);
});

it('fails when the change did not take, and on a word it does not know', async () => {
    expect((await run(FRESH, ['--confirm'], (r) => r)).code).toBe(1);
    expect((await run(FRESH, ['--force'])).code).toBe(2);
});
