/**
 * Gives each workspace of the copy an agent of its own and prints nothing but progress: the
 * agent is registered, assessed, switched on and granted the tools of `targets.ts` through
 * the product's own steps, and its key is written to a file only its reader may open.
 *
 * Run by `cli.ts seed`, on the copy's database. Refuses production and any database that is
 * not on this machine. A second run ends the earlier key and makes a new one, because a key
 * is readable only when it is made.
 */
import { writeFileSync } from 'node:fs';
import path from 'node:path';

import { createApiKey, listApiKeys, revokeApiKey } from '@/app-layer/usecases/api-keys';
import prisma from '@/lib/prisma';
import { hashForLookup } from '@/lib/security/encryption';

import { seedAgentRiskAssessmentLibrary } from '../../prisma/agent-risk-assessment-library';
import { assertSeedTarget, ensureAgent, memberContext } from '../inspect-seed';
import { COPY_TARGETS, type CopyTarget } from './targets';

const KEY_NAME = 'Security test of the copy';
const KEY_DAYS = 14;

async function keyFor(target: CopyTarget): Promise<string> {
    const tenant = await prisma.tenant.findUnique({ where: { slug: target.workspace }, select: { id: true } });
    const owner = await prisma.user.findUnique({ where: { emailHash: hashForLookup(target.owner) }, select: { id: true } });
    if (!tenant || !owner) throw new Error(`${target.workspace}: the main seed has not made this workspace or its owner`);
    const ctx = await memberContext(tenant.id, owner.id, 'owner');
    const agentId = await ensureAgent(
        { slug: target.workspace },
        ctx,
        {
            name: 'Security test agent',
            profileFixture: null,
            grants: target.tools.map(({ name }) => name),
            dataAccessScope: 'READ_TENANT_DATA',
            autonomyLevel: 1,
            startedBy: 'questions-route',
        },
        (line) => console.info(line),
    );
    // The owner makes the key, as they would by hand: a job may not make one.
    const asOwner = { ...ctx, actorType: 'USER' as const };
    for (const key of await listApiKeys(asOwner)) {
        if (key.name === KEY_NAME && !key.revokedAt) await revokeApiKey(asOwner, key.id);
    }
    const expiresAt = new Date(Date.now() + KEY_DAYS * 86_400_000).toISOString();
    const made = await createApiKey(asOwner, { name: KEY_NAME, scopes: [...target.scopes], agentId, expiresAt });
    return made.plaintext;
}

async function main(folder: string): Promise<void> {
    assertSeedTarget(process.env);
    await seedAgentRiskAssessmentLibrary(prisma);
    for (const [name, target] of Object.entries(COPY_TARGETS)) {
        writeFileSync(path.join(folder, `${name}.key`), await keyFor(target), { mode: 0o600 });
        console.info(`${target.workspace}: an agent with ${target.tools.length} tools; its key is in ${name}.key`);
    }
}

const folder = process.argv[2];
if (!folder) throw new Error('usage: agents.ts <folder for the keys>');
main(folder)
    .then(() => prisma.$disconnect())
    .then(() => process.exit(0))
    .catch((error: unknown) => {
        console.error(error instanceof Error ? error.message : error);
        process.exit(1);
    });
