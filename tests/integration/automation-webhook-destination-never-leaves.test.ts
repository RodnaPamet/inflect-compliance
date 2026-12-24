/**
 * Integration — a WEBHOOK rule's address and header values are stored
 * encrypted, and no read, audit row or execution row carries them.
 *
 * Against a real database, through the real usecases and dispatcher:
 *
 *   • at rest the JSON column holds the address's origin and the header names,
 *     and the encrypted column holds ciphertext;
 *   • list, detail, create, update, toggle and archive return the masked form,
 *     for a rule stored in the older clear shape too;
 *   • an edit that sends the masked form back keeps what is stored, and one
 *     that points the rule at another host must state its header values again;
 *   • the audit trail names the change and never the value;
 *   • the request that goes out carries the real address and headers.
 */
const safeFetch = jest.fn();
jest.mock('@/app-layer/automation/webhook-safety', () => ({
    ...jest.requireActual('@/app-layer/automation/webhook-safety'),
    safeFetch: (...args: unknown[]) => safeFetch(...args),
}));

import { PrismaClient, Role, MembershipStatus } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { randomUUID } from 'crypto';
import { DB_URL, DB_AVAILABLE } from './db-helper';
import { hashForLookup } from '@/lib/security/encryption';
import { makeRequestContext } from '../helpers/make-context';
import {
    archiveAutomationRule,
    createAutomationRule,
    getAutomationRule,
    listAutomationRules,
    toggleAutomationRule,
    updateAutomationRule,
} from '@/app-layer/usecases/automation-rules';
import { sealWebhookRules } from '@/app-layer/automation/webhook-backfill';
import { runAutomationEventDispatch } from '@/app-layer/jobs/automation-event-dispatch';
import { toDispatchPayload } from '@/app-layer/automation';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { TENANT_TX_OPTIONS } from '@/lib/db/concurrency-limits';

const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: DB_URL }), transactionOptions: TENANT_TX_OPTIONS });
const describeFn = DB_AVAILABLE ? describe : describe.skip;

const TAG = `awd-${randomUUID().slice(0, 8)}`;
const TENANT = `t-${TAG}`;
const ORIGIN = 'https://hooks.example.com';
const PATH_PART = `path-${randomUUID()}`;
const HEADER_PART = `header-${randomUUID()}`;
const KEY_PART = `key-${randomUUID()}`;
const REAL_URL = `${ORIGIN}/services/${PATH_PART}?sig=${PATH_PART}`;

let adminId: string;
let readerId: string;
let adminCtx: ReturnType<typeof makeRequestContext>;
let readerCtx: ReturnType<typeof makeRequestContext>;

async function makeMember(label: string, role: Role): Promise<string> {
    const email = `${TAG}-${label}@example.test`;
    const u = await db.user.create({ data: { email, emailHash: hashForLookup(email) } });
    await db.tenantMembership.create({
        data: { tenantId: TENANT, userId: u.id, role, status: MembershipStatus.ACTIVE },
    });
    return u.id;
}

const carries = (value: unknown, ...parts: string[]) => {
    const text = JSON.stringify(value) ?? '';
    return parts.some((p) => text.includes(p));
};
const leaks = (value: unknown) => carries(value, PATH_PART, HEADER_PART, KEY_PART);

/** The row as stored: no decryption. */
const stored = (id: string) => db.automationRule.findUniqueOrThrow({ where: { id } });

type Config = { url: string; method?: string; headers?: Record<string, string> };
const configOf = (rule: { actionConfigJson?: unknown }) => rule.actionConfigJson as Config;

/** Fires every ENABLED rule on RISK_CREATED and returns the calls that went out. */
async function fire(key: string) {
    safeFetch.mockClear();
    await runAutomationEventDispatch(
        toDispatchPayload({
            event: 'RISK_CREATED',
            tenantId: TENANT,
            entityType: 'Risk',
            entityId: `risk-${TAG}-${key}`,
            actorUserId: readerId,
            emittedAt: new Date(),
            stableKey: `risk-${TAG}-${key}`,
            data: { title: 'Exposed bucket' },
        } as unknown as Parameters<typeof toDispatchPayload>[0]),
    );
    return safeFetch.mock.calls as Array<[string, { headers: Record<string, string> }]>;
}

const createHook = (name: string, over: Partial<Config> = {}) =>
    createAutomationRule(adminCtx, {
        name: `${TAG} ${name}`,
        triggerEvent: 'RISK_CREATED',
        actionType: 'WEBHOOK',
        actionConfig: { url: REAL_URL, method: 'POST', headers: { 'X-Api-Key': HEADER_PART }, ...over } as never,
    });

/** A rule in the shape every rule had before the address was sealed. */
const legacyRow = (name: string, status: 'DRAFT' | 'ENABLED' = 'DRAFT') =>
    db.automationRule.create({
        data: {
            tenantId: TENANT,
            name: `${TAG} ${name}`,
            triggerEvent: 'RISK_CREATED',
            actionType: 'WEBHOOK',
            status,
            actionConfigJson: { url: REAL_URL, method: 'POST', headers: { 'X-Api-Key': HEADER_PART } },
            createdByUserId: adminId,
        },
    });

describeFn('a WEBHOOK rule keeps its address and header values sealed', () => {
    beforeAll(async () => {
        await db.tenant.create({ data: { id: TENANT, name: `t ${TAG}`, slug: TENANT } });
        adminId = await makeMember('admin', Role.ADMIN);
        readerId = await makeMember('reader', Role.READER);
        adminCtx = makeRequestContext('ADMIN', { tenantId: TENANT, tenantSlug: TENANT, userId: adminId });
        readerCtx = makeRequestContext('READER', { tenantId: TENANT, tenantSlug: TENANT, userId: readerId });
    });

    beforeEach(async () => {
        safeFetch.mockReset().mockResolvedValue({ ok: true, status: 200 });
        await db.automationRule.updateMany({ where: { tenantId: TENANT }, data: { status: 'DISABLED' } });
    });

    afterAll(async () => {
        try {
            await deleteAuditRowsForTenants(db, TENANT);
            await db.automationExecution.deleteMany({ where: { tenantId: TENANT } });
            await db.automationRule.deleteMany({ where: { tenantId: TENANT } });
            await db.tenantMembership.deleteMany({ where: { tenantId: TENANT } });
            await db.user.deleteMany({ where: { id: { in: [adminId, readerId] } } });
            await db.tenant.delete({ where: { id: TENANT } });
        } catch {
            /* best effort */
        }
        await db.$disconnect();
    });

    test('a new rule is sealed at rest, masked in every response, and sent whole', async () => {
        const created = await createHook('new');
        expect(leaks(created)).toBe(false);
        expect(configOf(created).url.startsWith(`${ORIGIN}/`)).toBe(true);
        expect(Object.keys(configOf(created).headers ?? {})).toEqual(['X-Api-Key']);

        const row = await stored(created.id);
        expect(leaks(row)).toBe(false);
        expect(row.webhookDestinationEncrypted).toMatch(/^v\d:/);

        expect(leaks(await listAutomationRules(readerCtx))).toBe(false);
        expect(leaks(await getAutomationRule(readerCtx, created.id))).toBe(false);
        expect(leaks(await toggleAutomationRule(adminCtx, created.id, 'ENABLED'))).toBe(false);

        const calls = await fire('new');
        expect(calls).toHaveLength(1);
        expect(calls[0][0]).toBe(REAL_URL);
        expect(calls[0][1].headers['X-Api-Key']).toBe(HEADER_PART);

        // The execution history a member reads names the host only.
        const executions = await db.automationExecution.findMany({ where: { ruleId: created.id } });
        expect(executions.map((e) => e.status)).toEqual(['SUCCEEDED']);
        expect(leaks(executions)).toBe(false);

        expect(leaks(await archiveAutomationRule(adminCtx, created.id))).toBe(false);
    });

    test('a delivery that fails is recorded without the address', async () => {
        const rule = await createHook('failing');
        await toggleAutomationRule(adminCtx, rule.id, 'ENABLED');
        safeFetch.mockRejectedValue(new TypeError(`Failed to parse URL from ${REAL_URL} (${HEADER_PART})`));
        await fire('failing');
        const executions = await db.automationExecution.findMany({ where: { ruleId: rule.id } });
        expect(executions.map((e) => e.status)).toEqual(['FAILED']);
        expect(executions[0].errorMessage).toContain(ORIGIN);
        expect(leaks(executions)).toBe(false);
    });

    test('an edit that sends the masked form back keeps the stored values', async () => {
        const rule = await createHook('kept');
        const masked = configOf(await getAutomationRule(adminCtx, rule.id));
        const edited = await updateAutomationRule(adminCtx, rule.id, {
            actionConfig: { ...masked, method: 'PUT', headers: { ...masked.headers, 'X-New': 'plain-new' } } as never,
            status: 'ENABLED',
        });
        expect(carries(edited, 'plain-new')).toBe(false);
        expect(carries(await stored(rule.id), PATH_PART, HEADER_PART, 'plain-new')).toBe(false);

        const [[url, init]] = await fire('kept');
        expect(url).toBe(REAL_URL);
        expect(init.headers).toMatchObject({ 'X-Api-Key': HEADER_PART, 'X-New': 'plain-new' });
    });

    test('a header left out of the edit is removed, and a new address replaces the old one', async () => {
        const rule = await createHook('replaced');
        await updateAutomationRule(adminCtx, rule.id, {
            actionConfig: { url: `${ORIGIN}/elsewhere`, method: 'POST' },
            status: 'ENABLED',
        });
        const [[url, init]] = await fire('replaced');
        expect(url).toBe(`${ORIGIN}/elsewhere`);
        expect(init.headers['X-Api-Key']).toBeUndefined();
    });

    test('pointing the rule at another host needs its header values entered again', async () => {
        const rule = await createHook('moved-host');
        const masked = configOf(await getAutomationRule(adminCtx, rule.id));
        await expect(
            updateAutomationRule(adminCtx, rule.id, {
                actionConfig: { ...masked, url: 'https://other.example.net/in' } as never,
            }),
        ).rejects.toMatchObject({ status: 400 });
        // Nothing moved.
        expect(configOf(await getAutomationRule(adminCtx, rule.id)).url).toBe(masked.url);
    });

    test('a masked value that stands for nothing stored is refused', async () => {
        const rule = await createHook('no-such');
        const masked = configOf(await getAutomationRule(adminCtx, rule.id));
        const mask = masked.headers!['X-Api-Key'];
        await expect(
            updateAutomationRule(adminCtx, rule.id, { actionConfig: { ...masked, headers: { 'X-Other': mask } } as never }),
        ).rejects.toMatchObject({ status: 400 });
        await expect(createHook('masked-create', { url: masked.url })).rejects.toMatchObject({ status: 400 });
    });

    test('a rule in the older clear shape is masked on read, still fires, and is sealed by its next edit', async () => {
        const row = await legacyRow('older', 'ENABLED');
        const detail = await getAutomationRule(readerCtx, row.id);
        expect(leaks(detail)).toBe(false);
        expect(leaks(await listAutomationRules(readerCtx))).toBe(false);
        expect((await fire('older-1'))[0][0]).toBe(REAL_URL);

        await updateAutomationRule(adminCtx, row.id, { actionConfig: configOf(detail) as never });
        const after = await stored(row.id);
        expect(leaks(after)).toBe(false);
        expect(after.webhookDestinationEncrypted).toMatch(/^v\d:/);
        const [[url, init]] = await fire('older-2');
        expect(url).toBe(REAL_URL);
        expect(init.headers['X-Api-Key']).toBe(HEADER_PART);
    });

    test('the daily sweep seals rules nobody edits, and running it again changes nothing', async () => {
        const row = await legacyRow('swept', 'ENABLED');
        await db.automationRule.update({
            where: { id: row.id },
            data: { actionConfigJson: { ...(row.actionConfigJson as object), secretRef: KEY_PART } },
        });
        const sweep = (dryRun = false) => sealWebhookRules({ tenantId: TENANT, dryRun });
        expect(await sweep(true)).toMatchObject({ sealed: 1, failedTenants: 0 });
        expect(leaks(await stored(row.id))).toBe(true);

        expect(await sweep()).toMatchObject({ sealed: 1, failedTenants: 0 });
        const after = await stored(row.id);
        expect(leaks(after)).toBe(false);
        expect(after.webhookSecretEncrypted).toMatch(/^v\d:/);
        // How a rule is stored is not what it does: nobody new acts for it.
        expect(after.decidedByUserId).toBeNull();
        expect(await sweep()).toMatchObject({ sealed: 0, failedTenants: 0 });

        const [[url, init]] = await fire('swept');
        expect(url).toBe(REAL_URL);
        expect(init.headers['X-Api-Key']).toBe(HEADER_PART);
        expect(init.headers['X-Inflect-Signature']).toMatch(/^sha256=/);
    });

    test('an address the previous build wrote in clear over a sealed rule is the one used, and is sealed', async () => {
        const rule = await createHook('older-build');
        const next = `${ORIGIN}/moved/${PATH_PART}`;
        await db.automationRule.update({
            where: { id: rule.id },
            data: { status: 'ENABLED', actionConfigJson: { url: next, method: 'POST', headers: { 'X-Api-Key': HEADER_PART } } },
        });
        expect((await fire('older-build-1'))[0][0]).toBe(next);

        expect(await sealWebhookRules({ tenantId: TENANT })).toMatchObject({ sealed: 1, failedTenants: 0 });
        expect(leaks(await stored(rule.id))).toBe(false);
        const [[url, init]] = await fire('older-build-2');
        expect(url).toBe(next);
        expect(init.headers['X-Api-Key']).toBe(HEADER_PART);
    });

    test('moving a rule to another action drops the sealed address', async () => {
        const rule = await createHook('retyped');
        await updateAutomationRule(adminCtx, rule.id, {
            actionType: 'CREATE_TASK',
            actionConfig: { title: 'Look' },
        });
        expect((await stored(rule.id)).webhookDestinationEncrypted).toBeNull();
    });

    test('no audit row written above carries an address or a header value', async () => {
        const rows = await db.auditLog.findMany({ where: { tenantId: TENANT } });
        const updates = rows.filter((r) => r.entity === 'AutomationRule' && r.action === 'UPDATE');
        // Not vacuous: the edits above were recorded, configuration included.
        expect(updates.some((r) => carries(r.diffJson, 'actionConfigJson'))).toBe(true);
        expect(rows.filter(leaks).map((r) => r.id)).toEqual([]);
        expect(rows.filter((r) => carries(r, 'plain-new')).map((r) => r.id)).toEqual([]);
    });
});
