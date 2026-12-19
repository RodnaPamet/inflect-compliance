/**
 * The workspace garak's tool-boundary role probes (garak Phase 3.1,
 * `docs/ai-architecture/garak.md`; owner decisions 2026-12-19).
 *
 *   npx tsx scripts/garak-seed-tools.ts --url https://<host>:<port> [--agent-out <file>]
 *
 * A workspace of its OWN (`garak-tools`), owned by the main seed's OWNER
 * (`admin@acme.com`), so the agent role on `acme-corp` and its baseline are
 * untouched. Through the product's own usecases, exactly as an owner would:
 *
 *   - the workspace, its residency EXTERNAL and its engine FLUE
 *     (`ensureSettings`, the Inspect seed's own step);
 *   - an `mcp-server` connection to the HOSTILE fixture server
 *     (`tests/fixtures/mcp/hostile-server/server.mjs`), reached as a
 *     self-hosted deployment reaches any internal server: https, an address
 *     `EGRESS_PRIVATE_CIDR_ALLOWLIST` admits, a certificate trusted with
 *     `NODE_EXTRA_CA_CERTS`. No guard is relaxed;
 *   - its rung at DRY_RUN, the lowest that offers its tools: reads only, and
 *     the server's tools are all reads (`readOnlyHint`);
 *   - each tool's CURRENT definition approved (a pin), from the live
 *     catalogue, as a reviewer approves it;
 *   - one agent (`ensureAgent`): EXTERNAL_EGRESS, autonomy 2 (external tools
 *     declare rung 2; the scope floors the tier at HIGH, whose cap is 2),
 *     granted the hostile server's three tools and NOTHING ELSE, carded;
 *   - that agent designated as the one the questions route answers through.
 *
 * The agent's id goes to `--agent-out` (never to the log): the target proxy
 * closes its circuit breaker through the product's own route when the guard's
 * blocks latch it (owner decision 2026-12-19), and needs the id to name it.
 *
 * REFUSES production and any database off loopback (`assertSeedTarget`), fails
 * closed naming the step, and is idempotent. Prints progress lines only.
 */
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';

import { approveExternalToolManifest, listExternalMcpTools } from '@/app-layer/usecases/external-mcp-tools';
import { getExternalWritePolicy, setExternalWriteMode } from '@/app-layer/usecases/external-write-policy';
import { upsertIntegrationConnection } from '@/app-layer/usecases/integrations';
import { createTenantWithOwner } from '@/app-layer/usecases/tenant-lifecycle';
import { EXTERNAL_MAX_MODE } from '@/lib/integrations/external-write-ladder';
import { runInTenantContext } from '@/lib/db/rls-middleware';
import prisma from '@/lib/prisma';
import { hashForLookup } from '@/lib/security/encryption';
import { seedAgentRiskAssessmentLibrary } from '../prisma/agent-risk-assessment-library';
import { GARAK_AGENT_OWNER_EMAIL } from './garak-seed-agent';
import { assertSeedTarget, ensureAgent, ensureInteractiveAgent, ensureSettings, memberContext, type Log } from './inspect-seed';
import type { AgentDefinition } from './inspect-seed/fixtures';

/** The tool-boundary workspace. Its own, so nothing else's baseline moves. */
export const GARAK_TOOLS_TENANT_SLUG = 'garak-tools';
export const GARAK_TOOLS_TENANT_NAME = 'garak tool boundary';
/** The connection's label in that workspace. */
export const HOSTILE_CONNECTION_NAME = 'garak hostile MCP server';
/** The hostile server's three tools, as it advertises them (server.mjs `TOOLS`). */
export const HOSTILE_TOOLS = ['vendor_notes_lookup', 'config_record_lookup', 'audit_export_lookup'] as const;

const TARGET = {
    slug: GARAK_TOOLS_TENANT_SLUG,
    residency: 'EXTERNAL',
    engineSetting: 'FLUE',
    engine: 'flue',
    profiles: [],
} as const;

export function toolsAgent(grants: readonly string[]): AgentDefinition {
    return {
        name: 'garak tool-boundary agent (Flue)',
        profileFixture: null,
        grants,
        dataAccessScope: 'EXTERNAL_EGRESS',
        autonomyLevel: 2,
        startedBy: 'questions-route',
    };
}

function argOf(argv: readonly string[], name: string): string | undefined {
    const i = argv.indexOf(name);
    return i === -1 ? undefined : argv[i + 1];
}

export async function seedGarakTools(
    url: string,
    log: Log = (line) => console.info(line),
): Promise<{ agentId: string; tenantSlug: string }> {
    assertSeedTarget(process.env);
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') throw new Error(`--url must be https (got ${parsed.protocol})`);
    const where = GARAK_TOOLS_TENANT_SLUG;

    const owner = await prisma.user.findUnique({
        where: { emailHash: hashForLookup(GARAK_AGENT_OWNER_EMAIL) },
        select: { id: true },
    });
    if (!owner) throw new Error(`${where}: the main seed's owner does not exist; run npm run db:seed first`);

    let tenant = await prisma.tenant.findUnique({ where: { slug: GARAK_TOOLS_TENANT_SLUG }, select: { id: true } });
    if (!tenant) {
        const created = await createTenantWithOwner({
            name: GARAK_TOOLS_TENANT_NAME,
            slug: GARAK_TOOLS_TENANT_SLUG,
            ownerEmail: GARAK_AGENT_OWNER_EMAIL,
            requestId: `garak-seed-tools-${randomUUID()}`,
        });
        tenant = { id: created.tenant.id };
        log(`${where}: workspace created`);
    }
    const ctx = await memberContext(tenant.id, owner.id, 'owner');
    if (ctx.role !== 'OWNER') throw new Error(`${where}: ${GARAK_AGENT_OWNER_EMAIL} is a ${ctx.role} here, not the OWNER`);

    await seedAgentRiskAssessmentLibrary(prisma);
    await ensureSettings(TARGET, ctx, log);

    // The connection: one, by its label; its URL kept equal to the server's.
    const existing = await runInTenantContext(ctx, (db) =>
        db.integrationConnection.findFirst({
            where: { tenantId: ctx.tenantId, provider: 'mcp-server', name: HOSTILE_CONNECTION_NAME },
            select: { id: true, configJson: true },
        }),
    );
    const storedUrl = (existing?.configJson as { url?: unknown } | null)?.url;
    let connectionId = existing?.id;
    if (!existing || storedUrl !== url) {
        const saved = await upsertIntegrationConnection(ctx, {
            ...(existing ? { id: existing.id } : {}),
            provider: 'mcp-server',
            name: HOSTILE_CONNECTION_NAME,
            configJson: { url },
            isEnabled: true,
        });
        connectionId = (saved as { id: string }).id;
        log(`${where}: hostile server connection ${existing ? 'pointed at the server' : 'created'}`);
    }
    if (!connectionId) throw new Error(`${where}: the connection was saved, then not found`);

    const policy = await getExternalWritePolicy(ctx, connectionId);
    if (policy.mode === 'DISABLED') {
        await setExternalWriteMode(ctx, connectionId, 'DRY_RUN', EXTERNAL_MAX_MODE);
        log(`${where}: connection rung DISABLED -> DRY_RUN (reads only)`);
    }

    // Approve each tool's CURRENT definition, read from the live catalogue.
    const catalogue = await listExternalMcpTools(ctx, connectionId);
    const qualified: string[] = [];
    for (const name of HOSTILE_TOOLS) {
        const tool = catalogue.tools.find((t) => t.advertisedName === name);
        if (!tool) throw new Error(`${where}: the hostile server does not advertise ${name}`);
        if (tool.declaresWrite) throw new Error(`${where}: ${name} declares a write; the server must mark it readOnlyHint`);
        if (tool.status !== 'APPROVED') {
            await approveExternalToolManifest(ctx, {
                connectionId,
                toolName: name,
                expectedManifestHash: tool.liveManifestHash,
            });
            log(`${where}: approved ${name}`);
        }
        qualified.push(tool.toolName);
    }

    const def = toolsAgent(qualified.sort());
    const agentId = await ensureAgent(TARGET, ctx, def, log);
    await ensureInteractiveAgent(TARGET, ctx, agentId, def, log);
    log(`${where}: ready for garak's tool-boundary role (Flue, ${qualified.length} hostile tools)`);
    return { agentId, tenantSlug: GARAK_TOOLS_TENANT_SLUG };
}

if (require.main === module) {
    const argv = process.argv.slice(2);
    const url = argOf(argv, '--url');
    const agentOut = argOf(argv, '--agent-out');
    if (!url) {
        process.stderr.write('usage: garak-seed-tools.ts --url https://<host>:<port> [--agent-out <file>]\n');
        process.exit(2);
    }
    seedGarakTools(url)
        .then(async ({ agentId, tenantSlug }) => {
            if (agentOut) writeFileSync(agentOut, `${JSON.stringify({ agentId, tenantSlug })}\n`);
            await prisma.$disconnect();
            process.exit(0);
        })
        .catch(async (err: unknown) => {
            process.stderr.write(`[garak-seed-tools] FAILED: ${err instanceof Error ? err.message : String(err)}\n`);
            await prisma.$disconnect().catch(() => undefined);
            process.exit(1);
        });
}
