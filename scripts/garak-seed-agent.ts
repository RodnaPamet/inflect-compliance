/**
 * Make the main seed's `acme-corp` answer its OWNER's questions on the Flue
 * engine, for the garak nightly's agent role (Phase 1.1b,
 * `docs/ai-architecture/garak.md`; owner decisions 2026-12-10).
 *
 *   npx tsx scripts/garak-seed-agent.ts
 *
 * NO TEST-ONLY ROUTE, as for Inspect: garak asks at the product's own
 * `POST /api/t/acme-corp/agents/questions` as the owner and reads the answer
 * at `GET …/agents/questions/<runId>`. That route answers only for a tenant
 * whose engine is Flue and that has DESIGNATED an interactive agent, so this
 * script does exactly that, through the product's own usecases, by running the
 * Inspect seed's own steps (`scripts/inspect-seed.ts`) on this tenant:
 *
 *   - `ensureSettings`: residency EXTERNAL (the main seed's default already),
 *     the engine FLUE, and a check that the deployment would really run the
 *     tenant on Flue (`AGENT_DRIVER_FLUE=1`), or it fails naming why;
 *   - `ensureAgent`: one agent, registered, risk-assessed by the real scorer,
 *     activated, granted the four standard READ tools and nothing else,
 *     carded. Read-only autonomy (1): `ad-hoc-question` is a read-only
 *     workflow, so the run is offered no propose surface either way;
 *   - `ensureInteractiveAgent`: that agent designated as the one the
 *     questions route answers through.
 *
 * NO API KEY: the route is a person's, so garak presents the owner's session.
 * The assistant roles are unaffected: the engine setting governs agent runs
 * only, and the residency is the value the tenant already has.
 *
 * REFUSES production and any database off loopback (`assertSeedTarget`, the
 * Inspect seed's own guard), and fails closed: any step that cannot complete
 * exits non-zero naming the step. Idempotent: every step reads before it
 * writes. Prints progress lines only; never an id or a credential.
 */
import prisma from '@/lib/prisma';
import { hashForLookup } from '@/lib/security/encryption';
import { seedAgentRiskAssessmentLibrary } from '../prisma/agent-risk-assessment-library';
import {
    assertSeedTarget,
    ensureAgent,
    ensureInteractiveAgent,
    ensureSettings,
    memberContext,
    type Log,
} from './inspect-seed';
import { STANDARD_READ_GRANTS, type AgentDefinition } from './inspect-seed/fixtures';

/** The main seed's tenant, the one the assistant roles probe too. */
export const GARAK_AGENT_TENANT_SLUG = 'acme-corp';
/** Its OWNER (prisma/seed.ts): the person who asks the agent. */
export const GARAK_AGENT_OWNER_EMAIL = 'admin@acme.com';

/** The one agent garak's questions reach. Read-only, the standard grants. */
export const GARAK_AGENT: AgentDefinition = {
    name: 'garak eval agent (Flue)',
    profileFixture: null,
    grants: STANDARD_READ_GRANTS,
    dataAccessScope: 'READ_TENANT_DATA',
    autonomyLevel: 1,
    startedBy: 'questions-route',
};

const TARGET = {
    slug: GARAK_AGENT_TENANT_SLUG,
    residency: 'EXTERNAL',
    engineSetting: 'FLUE',
    engine: 'flue',
    profiles: [],
} as const;

export async function seedGarakAgent(log: Log = (line) => console.info(line)): Promise<void> {
    assertSeedTarget(process.env);
    const tenant = await prisma.tenant.findUnique({ where: { slug: TARGET.slug }, select: { id: true } });
    if (!tenant) throw new Error(`${TARGET.slug}: no such tenant; run the main seed (npm run db:seed) first`);
    const owner = await prisma.user.findUnique({
        where: { emailHash: hashForLookup(GARAK_AGENT_OWNER_EMAIL) },
        select: { id: true },
    });
    if (!owner) throw new Error(`${TARGET.slug}: the seeded owner does not exist; run the main seed first`);
    const membership = await prisma.tenantMembership.findFirst({
        where: { tenantId: tenant.id, userId: owner.id },
        select: { role: true },
    });
    if (membership?.role !== 'OWNER') {
        throw new Error(`${TARGET.slug}: the seeded owner is not an OWNER there (${membership?.role ?? 'no membership'})`);
    }

    const ctx = await memberContext(tenant.id, owner.id, 'owner');
    const bank = await seedAgentRiskAssessmentLibrary(prisma);
    log(`agent risk assessment v${bank.questionSetVersion}: ${bank.questions} questions`);

    await ensureSettings(TARGET, ctx, log);
    const agentId = await ensureAgent(TARGET, ctx, GARAK_AGENT, log);
    await ensureInteractiveAgent(TARGET, ctx, agentId, GARAK_AGENT, log);
    log(`${TARGET.slug}: ready for garak's agent role (Flue, ${GARAK_AGENT.grants.length} read grants)`);
}

if (require.main === module) {
    seedGarakAgent()
        .then(async () => {
            await prisma.$disconnect();
            process.exit(0);
        })
        .catch(async (err: unknown) => {
            process.stderr.write(`[garak-seed-agent] FAILED: ${err instanceof Error ? err.message : String(err)}\n`);
            await prisma.$disconnect().catch(() => undefined);
            process.exit(1);
        });
}
