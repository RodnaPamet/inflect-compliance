/**
 * Turns the organization named here into an audit firm (Infleqt Audit, owner
 * decision 2026-12-29). Run in the `app` container by the `VM apply` actions
 * `audit-firm-preflight` and `audit-firm` as `node dist/audit-firm.mjs`, so a
 * firm can be set up with an approval and no computer: the partner creates the
 * organization at `/tenants/new-organization`, and this sets its edition, which
 * the platform key's route otherwise does
 * (docs/runbooks/infleqt-audit-first-firm.md, step 2.2).
 *
 * ## Which organization
 *
 * `FIRM_SLUG`, in this file and nowhere else: the workflow takes no input, so
 * the next firm is a one-line pull request. Anybody may create an organization
 * with a free short name, so it is turned into a firm only while it is still
 * what the partner just made: ONE member, who owns it, and no workspace. The
 * report says when it was created, for the reviewer to compare.
 *
 * ## Output
 *
 * The slug, a time and counts, each line starting `[audit-firm] `. Never a name
 * or an email address: the action's log is public.
 *
 * `scripts/audit-firm-main.ts` is the entry; this module only exports.
 */
import type { ProductEdition } from '@/lib/edition/edition';

/** Inflect Ltd (owner, 2026-12-29). */
export const FIRM_SLUG = 'inflect';

const TAG = '[audit-firm]';

export interface AuditFirmRow {
    createdAt: Date;
    edition: ProductEdition;
    memberRoles: readonly string[];
    workspaces: number;
}

export interface AuditFirmDeps {
    read(slug: string): Promise<AuditFirmRow | null>;
    setAudit(slug: string): Promise<void>;
    print(line: string): void;
}

/** Why the organization may not be turned into a firm, or null. */
export function refusalOf(org: AuditFirmRow): string | null {
    if (org.memberRoles.length !== 1 || org.memberRoles[0] !== 'ORG_OWNER') {
        return 'it must have exactly one member, its owner';
    }
    return org.workspaces === 0 ? null : 'it already has workspaces';
}

/** The report, and with `--confirm` the change. Answers the exit code. */
export async function runAuditFirm(argv: readonly string[], deps: AuditFirmDeps): Promise<number> {
    const say = (line: string) => deps.print(`${TAG} ${line}`);
    const unknown = argv.filter((a) => a !== '--confirm');
    if (unknown.length > 0) {
        say('usage: audit-firm [--confirm]');
        return 2;
    }
    const org = await deps.read(FIRM_SLUG);
    if (!org) {
        say(`REFUSED: there is no organization with the short name ${FIRM_SLUG} yet. Create it at /tenants/new-organization first.`);
        return 1;
    }
    say(`organization ${FIRM_SLUG}: edition ${org.edition}, created ${org.createdAt.toISOString()}, members ${org.memberRoles.length}, workspaces ${org.workspaces}`);
    if (org.edition === 'AUDIT') {
        say('it is an audit firm already: nothing to do');
        return 0;
    }
    const refusal = refusalOf(org);
    if (refusal) {
        say(`REFUSED: ${refusal}. Nothing was changed.`);
        return 1;
    }
    if (!argv.includes('--confirm')) {
        say('it can be made an audit firm. Nothing was changed.');
        return 0;
    }
    await deps.setAudit(FIRM_SLUG);
    const after = await deps.read(FIRM_SLUG);
    if (after?.edition !== 'AUDIT') {
        say('FAILED: the edition does not read AUDIT after the change');
        return 1;
    }
    say('done: it is an audit firm now');
    return 0;
}

async function productionDeps(): Promise<AuditFirmDeps> {
    const { default: prisma } = await import('@/lib/prisma');
    const { coerceEdition } = await import('@/lib/edition/edition');
    const { setOrganizationEditionAsPlatform } = await import('@/app-layer/usecases/org-product-edition');
    return {
        read: async (slug) => {
            const org = await prisma.organization.findUnique({
                where: { slug },
                select: {
                    createdAt: true,
                    productEdition: true,
                    // Two are enough to know it is not one.
                    memberships: { select: { role: true }, take: 2 },
                    _count: { select: { tenants: true } },
                },
            });
            return org
                ? {
                      createdAt: org.createdAt,
                      edition: coerceEdition(org.productEdition),
                      memberRoles: org.memberships.map((m) => m.role),
                      workspaces: org._count.tenants,
                  }
                : null;
        },
        setAudit: async (slug) => {
            await setOrganizationEditionAsPlatform({ organizationSlug: slug, edition: 'AUDIT' });
        },
        print: (line) => console.log(line),
    };
}

export async function main(argv: readonly string[]): Promise<number> {
    let code = 1;
    try {
        code = await runAuditFirm(argv, await productionDeps());
    } catch (err) {
        // A message can carry a row's values; the class says enough.
        console.log(`${TAG} FAILED: ${err instanceof Error ? err.constructor.name : 'unknown error'}`);
    } finally {
        const { default: prisma } = await import('@/lib/prisma');
        await prisma.$disconnect().catch(() => undefined);
    }
    return code;
}
