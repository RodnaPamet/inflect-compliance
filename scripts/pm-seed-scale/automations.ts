/**
 * The PM scale seed's automation rules, their executions, and the webhooks and
 * their deliveries (Islestone module A41a; Islestone's
 * `scripts/seed-scale/automations.ts`, same licensor, its volumes), so the
 * dispatcher's rule read, both logs, their sweeps and their purges are measured
 * on real volumes:
 *
 *   - 200 rules (a fifth of the items, 20 at least, in the small shape): the
 *     item events heaviest, half the workspace's and half a project's, nine in
 *     ten on, ten on a date and ten recurring;
 *   - ten executions an item, 300,000 at most, over the 89 days the purge
 *     keeps, in the order they happened, mostly Succeeded;
 *   - ten webhooks, and three deliveries an item (100,000 at most) over the
 *     same days, one in twenty Failed, each with its attempt;
 *   - sixty events given up on within the week they are kept.
 *
 * No audit entry, no notice, and nothing is sent: the queue is not touched, and
 * no recurring rule is due before tomorrow.
 */
import { Prisma } from '@prisma/client';

import { runWithAuditContext } from '@/lib/audit-context';
import { AUTOMATION_EVENTS, isRuleScopedAutomationEvent, type AutomationEventName } from '@/lib/pm/automation/events';
import { prisma } from '@/lib/prisma';
import { encryptWithKey } from '@/lib/security/encryption';
import { getTenantDek } from '@/lib/security/tenant-key-manager';

import { draw, idFrom } from './draws';
import { stream } from './random';

const DAY = 86_400_000;
const RULES_MAX = 200;
const RULES_MIN = 20;
const DATE_RULES = 10;
const RECURRING_RULES = 10;
const ON = 0.9;
const EXECUTIONS_PER_ITEM = 10;
const EXECUTIONS_MAX = 300_000;
const WEBHOOKS = 10;
const DELIVERIES_PER_ITEM = 3;
const DELIVERIES_MAX = 100_000;
const GIVEN_UP_EVENTS = 60;
/** Inside the purges' ninety days, so a nightly run finds none past them. */
const DAYS = 89;

const ITEM_EVENTS: ReadonlyArray<readonly [AutomationEventName, number]> = [
    ['WORK_ITEM_CREATED', 6],
    ['WORK_ITEM_STATE_CHANGED', 8],
    ['WORK_ITEM_ASSIGNED', 4],
    ['WORK_ITEM_LABELS_CHANGED', 3],
    ['WORK_ITEM_UPDATED', 3],
    ['COMMENT_ADDED', 4],
];

const ruleCount = (items: number): number => Math.min(RULES_MAX, Math.max(RULES_MIN, Math.round(items / 5)));
const executionCount = (items: number): number => Math.min(EXECUTIONS_MAX, items * EXECUTIONS_PER_ITEM);
const deliveryCount = (items: number): number => Math.min(DELIVERIES_MAX, items * DELIVERIES_PER_ITEM);

/** The rules, webhooks and their logs of a workspace of `items` items, written once, when it holds none. */
export async function ensureAutomations(tenantId: string, slug: string, items: number, ownerId: string): Promise<void> {
    if (await prisma.pmAutomationRule.findFirst({ where: { tenantId }, select: { id: true } })) return;
    const dek = await getTenantDek(tenantId);
    const rng = stream(slug, 'automations');
    const projects = await prisma.project.findMany({ where: { tenantId }, orderBy: { id: 'asc' }, select: { id: true }, take: 100 });
    const now = Date.now();
    const others = (Object.keys(AUTOMATION_EVENTS) as AutomationEventName[]).filter((e) => !isRuleScopedAutomationEvent(e) && !ITEM_EVENTS.some(([n]) => n === e));
    const events = [...ITEM_EVENTS, ...others.map((e) => [e, 1] as const)];
    const rules: Prisma.PmAutomationRuleCreateManyInput[] = Array.from({ length: ruleCount(items) }, (_, i) => {
        const date = i < DATE_RULES;
        const recurring = !date && i < DATE_RULES + RECURRING_RULES;
        const status = rng.chance(ON) ? 'ENABLED' : rng.chance(0.5) ? 'DISABLED' : 'ARCHIVED';
        const createdAt = new Date(now - rng.int(91, 400) * DAY);
        return {
            id: rng.id(),
            tenantId,
            projectId: rng.chance(0.5) ? null : rng.pick(projects).id,
            name: `Seeded rule ${i + 1}`,
            status,
            triggerEvent: date ? rng.pick(['WORK_ITEM_DUE', 'MILESTONE_DUE']) : recurring ? 'RULE_SCHEDULE_FIRED' : rng.weighted(events),
            ...(date ? { scheduleConfigJson: { kind: 'DATE', offsetDays: rng.pick([-3, -1, 0, 1]) } } : {}),
            ...(recurring ? { scheduleConfigJson: { kind: 'RECURRING', frequency: rng.pick(['DAILY', 'WORKING_DAYS']), time: rng.pick(['08:00', '09:15', '17:30']) } } : {}),
            nextFireAt: recurring && status === 'ENABLED' ? new Date(now + 2 * DAY) : null,
            actionType: 'NOTIFY',
            // Read back by the client, which this row is written through: encrypted under the workspace's own key.
            actionConfigJson: JSON.stringify({ words: `Seeded rule ${i + 1}: {key}`, userIds: [ownerId], recipientListIds: [], roles: [] }),
            priority: rng.int(0, 3),
            createdByUserId: ownerId,
            updatedByUserId: ownerId,
            createdAt,
            deletedAt: status === 'ARCHIVED' ? new Date(createdAt.getTime() + DAY) : null,
        };
    });
    const webhooks: Prisma.WebhookCreateManyInput[] = Array.from({ length: WEBHOOKS }, (_, i) => ({
        id: rng.id(),
        tenantId,
        projectId: i < WEBHOOKS / 2 ? null : rng.pick(projects).id,
        name: `Seeded webhook ${i + 1}`,
        urlEncrypted: `https://hooks.example.invalid/${i + 1}`,
        urlHost: 'hooks.example.invalid',
        signingSecretEncrypted: `seeded-signing-value-${i + 1}`,
        eventNames: ITEM_EVENTS.map(([e]) => e).slice(0, 1 + (i % ITEM_EVENTS.length)),
        // Off, so nothing a perf run does is ever sent to one.
        status: 'DISABLED',
        createdByUserId: ownerId,
        updatedByUserId: ownerId,
        createdAt: new Date(now - 100 * DAY),
    }));
    await runWithAuditContext({ tenantId, source: 'pm-seed-scale' }, async () => {
        await prisma.pmAutomationRule.createMany({ data: rules });
        await prisma.webhook.createMany({ data: webhooks });
        await insertExecutions(tenantId, executionCount(items));
        await insertDeliveries(tenantId, deliveryCount(items), encryptWithKey(dek, JSON.stringify({ type: 'work_item.updated', data: { note: 'A seeded delivery, as long as a real one is. '.repeat(12) } })));
        await prisma.automationEvent.createMany({
            data: Array.from({ length: GIVEN_UP_EVENTS }, (_, i) => {
                const createdAt = new Date(now - DAY - Math.round((i / GIVEN_UP_EVENTS) * 5 * DAY));
                return {
                    id: rng.id(),
                    tenantId,
                    event: 'WORK_ITEM_UPDATED',
                    entityType: 'WorkItem',
                    entityId: rng.id(),
                    stableKey: `seed:${i}`,
                    actorType: 'USER',
                    actorUserId: ownerId,
                    dataJson: {},
                    createdAt,
                    attempts: 5,
                    gaveUpAt: new Date(createdAt.getTime() + 3_600_000),
                    failureReason: 'ENGINE_ERROR',
                };
            }),
        });
    });
    for (const table of ['PmAutomationRule', 'PmAutomationExecution', 'AutomationEvent', 'Webhook', 'WebhookDelivery', 'WebhookDeliveryAttempt']) {
        // guardrail-allow: n+1 — six tables, once.
        await prisma.$executeRawUnsafe(`VACUUM (ANALYZE, PARALLEL 0) "pm"."${table}"`);
    }
}

/** When the `g`-th of `n` rows happened: in order over the days, the last one a minute ago. */
const happenedAt = (g: Prisma.Sql, n: number): Prisma.Sql => Prisma.sql`(now() - interval '1 minute' - (${DAYS} * interval '1 day') * ((${n}::float8 - ${g}) / ${n}::float8))`;

async function insertExecutions(tenantId: string, n: number): Promise<void> {
    const g = Prisma.sql`(${tenantId} || ':execution:' || g)`;
    await prisma.$executeRaw`
        WITH rules AS MATERIALIZED (
            SELECT "id", "triggerEvent", (row_number() OVER (ORDER BY "id") - 1)::int AS k FROM "pm"."PmAutomationRule" WHERE "tenantId" = ${tenantId} AND "status" <> 'ARCHIVED'
        ), items AS MATERIALIZED (
            SELECT "id", "projectId", (row_number() OVER (ORDER BY md5("id")) - 1)::int AS k
              FROM (SELECT "id", "projectId" FROM "pm"."WorkItem" WHERE "tenantId" = ${tenantId} AND "deletedAt" IS NULL ORDER BY md5("id") LIMIT 5000) i
        ), rows AS (
            -- The counts are settled first, so each join is on one side's own column and hashes.
            SELECT g, ${draw(g, 21, 1_000_000)} % (SELECT count(*) FROM rules)::int AS "ruleAt", ${draw(g, 22, 1_000_000)} % (SELECT count(*) FROM items)::int AS "itemAt", ${draw(g, 23, 1000)} AS "outcome", ${happenedAt(Prisma.sql`g`, n)} AS "at"
              FROM generate_series(1, ${n}::int) g
        )
        INSERT INTO "pm"."PmAutomationExecution" ("id", "tenantId", "ruleId", "ruleVersion", "triggerEvent", "entityType", "entityId", "idempotencyKey", "triggeredBy",
               "status", "failureReason", "payloadJson", "startedAt", "finishedAt", "createdAt")
        SELECT ${idFrom(g, '')}, ${tenantId}, r."id", 1, r."triggerEvent",
               CASE WHEN r."triggerEvent" = 'RULE_SCHEDULE_FIRED' THEN 'PmAutomationRule' ELSE 'WorkItem' END,
               CASE WHEN r."triggerEvent" = 'RULE_SCHEDULE_FIRED' THEN r."id" ELSE i."id" END,
               r."id" || ':seed:' || g,
               (CASE WHEN r."triggerEvent" = 'RULE_SCHEDULE_FIRED' THEN 'RECURRING' WHEN r."triggerEvent" LIKE '%\\_DUE' THEN 'SCHEDULE' ELSE 'EVENT' END)::"pm"."AutomationExecutionCause",
               (CASE WHEN "outcome" < 30 THEN 'FAILED' WHEN "outcome" < 80 THEN 'SKIPPED' ELSE 'SUCCEEDED' END)::"pm"."PmAutomationExecutionStatus",
               CASE WHEN "outcome" < 30 THEN 'ACTION_FAILED' WHEN "outcome" < 60 THEN 'CONDITIONS_UNMET' WHEN "outcome" < 80 THEN 'LIMIT_REACHED' END,
               jsonb_build_object('projectId', i."projectId"), "at", "at" + interval '120 milliseconds', "at"
          FROM rows
          JOIN rules r ON r.k = "ruleAt"
          JOIN items i ON i.k = "itemAt"
         ORDER BY g`;
}

/** `payload` is one ciphertext every delivery holds: a real one's width, under the workspace's own key. */
async function insertDeliveries(tenantId: string, n: number, payload: string): Promise<void> {
    const g = Prisma.sql`(${tenantId} || ':delivery:' || g)`;
    await prisma.$executeRaw`
        WITH hooks AS MATERIALIZED (
            SELECT "id", (row_number() OVER (ORDER BY "id") - 1)::int AS k, count(*) OVER ()::int AS n FROM "pm"."Webhook" WHERE "tenantId" = ${tenantId}
        ), rows AS (
            SELECT g, ${draw(g, 31, 1_000_000)} AS "hookDraw", ${draw(g, 32, 1000)} AS "outcome", ${happenedAt(Prisma.sql`g`, n)} AS "at" FROM generate_series(1, ${n}::int) g
        )
        INSERT INTO "pm"."WebhookDelivery" ("id", "tenantId", "webhookId", "cause", "eventName", "entityType", "entityId", "idempotencyKey", "payloadJson", "status",
               "attemptCount", "failureCode", "httpStatus", "occurredAt", "createdAt", "finishedAt")
        SELECT ${idFrom(g, '')}, ${tenantId}, h."id", 'EVENT', 'WORK_ITEM_UPDATED', 'WorkItem', ${idFrom(g, ':item')}, 'whd_' || md5(${g}), ${payload},
               (CASE WHEN "outcome" < 50 THEN 'FAILED' ELSE 'SUCCEEDED' END)::"pm"."WebhookDeliveryStatus", 1,
               (CASE WHEN "outcome" < 50 THEN 'HTTP_STATUS' END)::"pm"."WebhookDeliveryFailure", CASE WHEN "outcome" < 50 THEN 500 ELSE 200 END, "at", "at", "at" + interval '1 second'
          FROM rows
          JOIN hooks h ON h.k = "hookDraw" % h.n
         ORDER BY g`;
    await prisma.$executeRaw`
        INSERT INTO "pm"."WebhookDeliveryAttempt" ("id", "tenantId", "deliveryId", "attemptNumber", "startedAt", "finishedAt", "httpStatus", "elapsedMs", "failureCode")
        SELECT ${idFrom(Prisma.sql`d."id"`, ':attempt')}, d."tenantId", d."id", 1, d."createdAt", d."finishedAt", d."httpStatus", 180, d."failureCode"
          FROM "pm"."WebhookDelivery" d WHERE d."tenantId" = ${tenantId} ORDER BY d."createdAt"`;
}

/** What the rules, webhooks and logs promise, as problems (none when they hold). */
export async function verifyAutomations(tenantId: string, slug: string, items: number): Promise<string[]> {
    const problems: string[] = [];
    const [n] = await prisma.$queryRaw<Array<Record<'rules' | 'executions' | 'deliveries' | 'attempts' | 'plain' | 'kept', number>>>`
        SELECT (SELECT count(*) FROM "pm"."PmAutomationRule" WHERE "tenantId" = ${tenantId})::int AS rules,
               (SELECT count(*) FROM "pm"."PmAutomationExecution" WHERE "tenantId" = ${tenantId})::int AS executions,
               (SELECT count(*) FROM "pm"."WebhookDelivery" WHERE "tenantId" = ${tenantId})::int AS deliveries,
               (SELECT count(*) FROM "pm"."WebhookDeliveryAttempt" WHERE "tenantId" = ${tenantId})::int AS attempts,
               ((SELECT count(*) FROM "pm"."PmAutomationRule" WHERE "tenantId" = ${tenantId} AND "actionConfigJson" NOT LIKE 'v2:%')
                + (SELECT count(*) FROM "pm"."Webhook" WHERE "tenantId" = ${tenantId} AND ("urlEncrypted" NOT LIKE 'v2:%' OR "signingSecretEncrypted" NOT LIKE 'v2:%'))
                + (SELECT count(*) FROM "pm"."WebhookDelivery" WHERE "tenantId" = ${tenantId} AND "payloadJson" NOT LIKE 'v2:%'))::int AS plain,
               (SELECT count(*) FROM "pm"."Webhook" WHERE "tenantId" = ${tenantId} AND "status" = 'ENABLED')::int AS kept`;
    if (!n) return [`${slug}: the automations could not be read`];
    if (n.rules !== ruleCount(items) || n.executions !== executionCount(items)) problems.push(`${slug} has ${n.rules} rules and ${n.executions} executions, the seed ${ruleCount(items)} and ${executionCount(items)}`);
    if (n.deliveries !== deliveryCount(items) || n.attempts !== n.deliveries) problems.push(`${slug} has ${n.deliveries} deliveries and ${n.attempts} attempts, the seed ${deliveryCount(items)} of each`);
    if (n.plain > 0) problems.push(`${slug} has ${n.plain} rule, webhook or delivery texts not under the workspace's own key`);
    if (n.kept > 0) problems.push(`${slug} has ${n.kept} webhooks on, and a seeded one is never sent to`);
    return problems;
}
