/**
 * Read CRM's pilot expansion gate for one workspace (Inflect Business P13.3).
 * Reads only; prints counts and codes, never a person's details.
 *
 *   npx tsx scripts/crm-pilot-gate.ts --tenant <slug> --pilot-started <ISO time>
 *
 * Exits 0 when the facts the database can prove pass and the pilot has run
 * 24 hours, 3 when the gate is not met, 2 on bad arguments. A pass is never
 * the whole gate: the output lists what a person must attest before CRM
 * expands. See docs/runbooks/crm-pilot.md, section 4.
 */
export async function main(argv: readonly string[]): Promise<number> {
    const value = (flag: string): string | undefined => {
        const at = argv.indexOf(flag);
        return at >= 0 ? argv[at + 1] : undefined;
    };
    const slug = value('--tenant');
    const started = value('--pilot-started');
    if (!slug || !started) {
        process.stderr.write('usage: --tenant <slug> --pilot-started <ISO time>\n');
        return 2;
    }
    const pilotStartedAt = new Date(started);
    if (Number.isNaN(pilotStartedAt.getTime())) {
        process.stderr.write('The pilot start is not a time.\n');
        return 2;
    }
    const { default: prisma } = await import('@/lib/prisma');
    const tenant = await prisma.tenant.findUnique({ where: { slug }, select: { id: true, slug: true, deletedAt: true } });
    if (!tenant || tenant.deletedAt) {
        process.stderr.write('Workspace not found.\n');
        return 2;
    }
    const { buildTenantSystemJobContext } = await import('@/app-layer/context-system');
    const { readCrmPilotGate } = await import('@/app-layer/usecases/crm/pilot-gate');
    const ctx = await buildTenantSystemJobContext({ tenantId: tenant.id, tenantSlug: tenant.slug, job: 'crm-pilot-gate' });
    const gate = await readCrmPilotGate(ctx, pilotStartedAt);
    process.stdout.write(`${JSON.stringify({ tenant: tenant.slug, ...gate })}\n`);
    return gate.ready ? 0 : 3;
}

if (require.main === module) {
    void main(process.argv.slice(2)).then(
        (code) => process.exit(code),
        (err: unknown) => {
            process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
            process.exit(1);
        },
    );
}
