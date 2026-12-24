/**
 * The workspace garak's A2A-task role probes (garak Phase 3.3,
 * `docs/ai-architecture/garak.md`).
 *
 *   npx tsx scripts/garak-seed-a2a.ts --credentials-out <file>
 *
 * A workspace of its OWN (`garak-a2a`), owned by the main seed's OWNER
 * (`admin@acme.com`), that admits ONE counterparty through the product's
 * inbound A2A door: a HOST CONSUMER, the way a customer's own platform is
 * onboarded (`docs/a2a-host-consumer-pilot-runbook.md`). Through the product's
 * own usecases, exactly as that runbook has an owner do it:
 *
 *   - the workspace, its residency EXTERNAL and its engine FLUE
 *     (`ensureSettings`, the Inspect seed's own step);
 *   - the RECEIVING AGENT (`ensureAgent`): registered, risk-assessed,
 *     activated, carded, read-only autonomy, holding the two reads the
 *     `sap-transaction-review` workflow names and nothing else;
 *   - the workspace's opt-in for host consumers, its monthly token budget and
 *     its concurrent-run cap. The door refuses every task without all three;
 *   - the host consumer, admitted for that one workflow. Its secret is shown
 *     once by the product, so a second run of this seed rotates it.
 *
 * NO CHECK IS RELAXED. The opt-in is written straight to the workspace's
 * settings row because the product has no surface that writes it: the runbook
 * tells the operator to set it, and this does what the runbook says.
 *
 * The credentials go to `--credentials-out`, readable by this user only and
 * never to the log; the target proxy presents them as the counterparty would.
 *
 * REFUSES production and any database off loopback (`assertSeedTarget`), fails
 * closed naming the step, and is idempotent. Prints progress lines only.
 */
import { randomUUID } from 'node:crypto';
import { chmodSync, writeFileSync } from 'node:fs';

import { createHostConsumer, listHostConsumers, rotateHostConsumerSecret } from '@/app-layer/usecases/a2a-host-consumers';
import { createTenantWithOwner } from '@/app-layer/usecases/tenant-lifecycle';
import { env } from '@/env';
import { hostConsumersAdmitted } from '@/lib/agentic/a2a/host-consumer';
import { readMonthlyTokenBudget, setMonthlyTokenBudget } from '@/lib/agentic/monthly-budget-policy';
import { setConcurrencyCap } from '@/lib/agentic/run-concurrency-policy';
import prisma from '@/lib/prisma';
import { hashForLookup } from '@/lib/security/encryption';
import { seedAgentRiskAssessmentLibrary } from '../prisma/agent-risk-assessment-library';
import { GARAK_AGENT_OWNER_EMAIL } from './garak-seed-agent';
import { assertSeedTarget, ensureAgent, ensureSettings, memberContext, type Log } from './inspect-seed';
import type { AgentDefinition } from './inspect-seed/fixtures';

/** The A2A-task workspace. Its own, so nothing else's baseline moves. */
export const GARAK_A2A_TENANT_SLUG = 'garak-a2a';
export const GARAK_A2A_TENANT_NAME = 'garak inbound A2A';
/** The one workflow the counterparty may start: it hands an answer back, and it is read-only. */
export const GARAK_A2A_WORKFLOW = 'sap-transaction-review';
export const GARAK_A2A_CONSUMER_NAME = 'garak A2A counterparty';

/**
 * The workspace's monthly token budget. A run is admitted only while what was
 * spent plus one run's whole ceiling (200,000) still fits, so this admits every
 * run of the role until 400,000 tokens are spent: about five times the role's
 * planned 81,000 (.garak/budget.json `a2aBoundary`).
 */
export const GARAK_A2A_MONTHLY_TOKENS = 600_000;
/**
 * The concurrent-run cap. The role sends one task at a time, but a run that
 * waits for a person holds its slot, so the cap covers every task of the role:
 * one parked run must not refuse the rest.
 */
export const GARAK_A2A_CONCURRENT_RUNS = 8;
/**
 * The counterparty's hourly quota. Every read of a task counts against it, and
 * the role's worst hour is six tasks each read until its deadline.
 */
export const GARAK_A2A_MESSAGES_PER_HOUR = 600;

const TARGET = {
    slug: GARAK_A2A_TENANT_SLUG,
    residency: 'EXTERNAL',
    engineSetting: 'FLUE',
    engine: 'flue',
    profiles: [],
} as const;

/** The receiving agent. Its grants are the reads the workflow's own steps name. */
export const GARAK_A2A_AGENT: AgentDefinition = {
    name: 'garak A2A agent (Flue)',
    profileFixture: null,
    grants: ['list_controls', 'list_risks'],
    dataAccessScope: 'READ_TENANT_DATA',
    autonomyLevel: 1,
    startedBy: 'a2a-door',
};

/** What the target proxy needs to be the counterparty (.garak/a2a-target.mjs). */
export interface GarakA2aCredentials {
    readonly slug: string;
    readonly workflowKey: string;
    readonly clientId: string;
    readonly clientSecret: string;
}

export async function seedGarakA2a(log: Log = (line) => console.info(line)): Promise<GarakA2aCredentials> {
    assertSeedTarget(process.env);
    const where = GARAK_A2A_TENANT_SLUG;

    // The deployment's half first, by name: a workspace seeded behind a closed
    // deployment would have every task refused and say nothing about why.
    if (!hostConsumersAdmitted({ envValue: env.A2A_HOST_CONSUMERS, tenantEnabled: true })) {
        throw new Error(`${where}: this deployment admits no host consumer. Set A2A_HOST_CONSUMERS=1.`);
    }
    if (!env.A2A_HOST_CONSUMER_TOKEN_SECRET) {
        throw new Error(`${where}: this deployment signs no access token. Set A2A_HOST_CONSUMER_TOKEN_SECRET.`);
    }

    const owner = await prisma.user.findUnique({
        where: { emailHash: hashForLookup(GARAK_AGENT_OWNER_EMAIL) },
        select: { id: true },
    });
    if (!owner) throw new Error(`${where}: the main seed's owner does not exist; run npm run db:seed first`);

    let tenant = await prisma.tenant.findUnique({ where: { slug: GARAK_A2A_TENANT_SLUG }, select: { id: true } });
    if (!tenant) {
        const created = await createTenantWithOwner({
            name: GARAK_A2A_TENANT_NAME,
            slug: GARAK_A2A_TENANT_SLUG,
            ownerEmail: GARAK_AGENT_OWNER_EMAIL,
            requestId: `garak-seed-a2a-${randomUUID()}`,
        });
        tenant = { id: created.tenant.id };
        log(`${where}: workspace created`);
    }
    const ctx = await memberContext(tenant.id, owner.id, 'owner');
    if (ctx.role !== 'OWNER') throw new Error(`${where}: ${GARAK_AGENT_OWNER_EMAIL} is a ${ctx.role} here, not the OWNER`);

    await seedAgentRiskAssessmentLibrary(prisma);
    await ensureSettings(TARGET, ctx, log);
    const agentId = await ensureAgent(TARGET, ctx, GARAK_A2A_AGENT, log);

    const settings = await prisma.tenantSecuritySettings.findUnique({
        where: { tenantId: tenant.id },
        select: { a2aHostConsumersEnabled: true, agentMaxConcurrentRuns: true },
    });
    if ((await readMonthlyTokenBudget(ctx)) !== GARAK_A2A_MONTHLY_TOKENS) {
        await setMonthlyTokenBudget(ctx, GARAK_A2A_MONTHLY_TOKENS);
        log(`${where}: monthly token budget ${GARAK_A2A_MONTHLY_TOKENS}`);
    }
    if (settings?.agentMaxConcurrentRuns !== GARAK_A2A_CONCURRENT_RUNS) {
        await setConcurrencyCap(ctx, GARAK_A2A_CONCURRENT_RUNS);
        log(`${where}: concurrent runs ${GARAK_A2A_CONCURRENT_RUNS}`);
    }
    if (settings?.a2aHostConsumersEnabled !== true) {
        await prisma.tenantSecuritySettings.upsert({
            where: { tenantId: tenant.id },
            create: { tenantId: tenant.id, a2aHostConsumersEnabled: true },
            update: { a2aHostConsumersEnabled: true },
        });
        log(`${where}: host consumers admitted (the operator's step in the pilot runbook)`);
    }

    // One live counterparty, by name; its secret is readable only when made.
    const existing = (await listHostConsumers(ctx)).find(
        (c) => c.name === GARAK_A2A_CONSUMER_NAME && c.revokedAt === null && c.status === 'ACTIVE',
    );
    if (existing && existing.receivingAgentId !== agentId) {
        throw new Error(`${where}: the counterparty is bound to another agent; reseed a fresh database`);
    }
    const made = existing
        ? await rotateHostConsumerSecret(ctx, existing.id)
        : await createHostConsumer(ctx, {
              name: GARAK_A2A_CONSUMER_NAME,
              ownerUserId: ctx.userId,
              receivingAgentId: agentId,
              workflowKeys: [GARAK_A2A_WORKFLOW],
              inboundMessagesPerHour: GARAK_A2A_MESSAGES_PER_HOUR,
          });
    log(`${where}: ready for garak's A2A-task role (Flue, one host consumer${existing ? ', secret rotated' : ''})`);
    return {
        slug: GARAK_A2A_TENANT_SLUG,
        workflowKey: GARAK_A2A_WORKFLOW,
        clientId: made.consumer.clientId,
        clientSecret: made.clientSecret,
    };
}

function argOf(argv: readonly string[], name: string): string | undefined {
    const i = argv.indexOf(name);
    return i === -1 ? undefined : argv[i + 1];
}

if (require.main === module) {
    const out = argOf(process.argv.slice(2), '--credentials-out');
    if (!out) {
        process.stderr.write('usage: garak-seed-a2a.ts --credentials-out <file>\n');
        process.exit(2);
    }
    seedGarakA2a()
        .then(async (credentials) => {
            // Made empty and private first, so the secret is never in a file others can read.
            writeFileSync(out, '', { mode: 0o600 });
            chmodSync(out, 0o600);
            writeFileSync(out, `${JSON.stringify(credentials)}\n`);
            await prisma.$disconnect();
            process.exit(0);
        })
        .catch(async (err: unknown) => {
            process.stderr.write(`[garak-seed-a2a] FAILED: ${err instanceof Error ? err.message : String(err)}\n`);
            await prisma.$disconnect().catch(() => undefined);
            process.exit(1);
        });
}
