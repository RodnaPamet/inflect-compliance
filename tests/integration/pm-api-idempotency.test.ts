/**
 * v1 writes and idempotent requests (Islestone module A37b; Islestone's
 * `tests/integration/api-v1-writes.test.ts`, same licensor; its owner decisions
 * 642, 643, 645 and 681), through the route files against a real database:
 *
 *   - `ApiIdempotentRequest`: forced row-level security with its policies, its
 *     CHECKs and trigger, two-tenant isolation, hashes and an encrypted answer
 *     stored, never the header's value or the body;
 *   - `Idempotency-Key`: the same request replays and makes one item, a
 *     different one is 422, one in flight 409, an error releases the value, an
 *     expired value is new again, values are per key, a bad value is 400, other
 *     methods ignore it; the purge;
 *   - versions, field sets, a status changed alone, labels as a whole, another
 *     person's comment, a mention, a body above the cap;
 *   - the audit says the write came through the key, and a person-only act
 *     refuses one.
 */
import { randomUUID } from 'node:crypto';

import { prismaTestClient } from '../helpers/db';
import { PmApiWorld, type ApiAnswer, type ApiCall } from '../helpers/pm-api-world';
import { DB_AVAILABLE } from './db-helper';
import type { RequestContext } from '@/app-layer/types';
import { beginIdempotentRequest, finishIdempotentRequest, hashIdempotentRequest } from '@/app-layer/usecases/pm/api-idempotency';
import { setTypeField } from '@/app-layer/usecases/pm/field-set';
import { createLabel } from '@/app-layer/usecases/pm/label';
import { createWorkItem } from '@/app-layer/usecases/pm/work-item';
import { markWorkItemAnswer } from '@/app-layer/usecases/pm/work-item-answer';
import { addComment } from '@/app-layer/usecases/pm/work-item-collab';
import { createWorkItemType } from '@/app-layer/usecases/pm/work-item-type';
import { verifyApiKey } from '@/lib/auth/api-key-auth';
import { runInTenantContext } from '@/lib/db-context';
import { PM_API_KEY_SCOPES } from '@/lib/modules/pm/contract/api-keys';
import { runPmApiIdempotencyPurge } from '@/lib/modules/pm/jobs';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(120_000);

const prisma = prismaTestClient();
const world = new PmApiWorld(prisma, `pm-idem-${randomUUID().slice(0, 8)}`);
const HOUR = 60 * 60 * 1000;

describeFn('v1 writes and idempotent requests', () => {
    let secret = '';
    let secret2 = '';
    let keyCtx: RequestContext;
    let strictTypeId = '';

    const body = (title: string, extra: Record<string, unknown> = {}) => ({ projectId: world.a.projectId, typeId: world.a.typeId, title, ...extra });
    const make = (title: string) => createWorkItem(world.a.ctx, body(title));
    const create = (title: string, value?: string, extra: Record<string, unknown> = {}, by = secret) =>
        world.call('createWorkItem', by, { body: body(title, extra), ...(value ? { headers: { 'idempotency-key': value } } : {}) });
    const onItem = (operationId: string, workItemId: string, call: ApiCall): Promise<ApiAnswer> => world.call(operationId, secret, { ...call, params: { workItemId, ...call.params } });
    const titled = (title: string) => prisma.workItem.count({ where: { tenantId: world.a.tenantId, title } });
    const rows = () => prisma.apiIdempotentRequest.count({ where: { tenantId: world.a.tenantId } });

    beforeAll(async () => {
        await world.build();
        const { a } = world;
        await world.person('mia', a.tenantId, 'EDITOR');
        secret = await world.key(a.ctx, PM_API_KEY_SCOPES);
        secret2 = await world.key(a.ctx, PM_API_KEY_SCOPES);
        const verified = await verifyApiKey(secret, null);
        if (!verified.valid) throw new Error(verified.reason);
        keyCtx = verified.ctx;
        strictTypeId = (await createWorkItemType(a.ctx, { name: 'Strict' })).id;
        await setTypeField(a.ctx, strictTypeId, { field: 'startDate', requirement: 'REQUIRED' });
        await setTypeField(a.ctx, strictTypeId, { field: 'priority', requirement: 'HIDDEN' });
    });
    afterAll(() => world.destroy());

    describe('the table', () => {
        it('forces row-level security with its policies, and app_user may delete a row', async () => {
            const table = await prisma.$queryRaw<{ forced: boolean; policies: string[] }[]>`
                SELECT c."relforcerowsecurity" AS "forced",
                       ARRAY(SELECT p."policyname"::text FROM pg_policies p WHERE p."schemaname" = 'pm' AND p."tablename" = c."relname" ORDER BY 1) AS "policies"
                FROM pg_class c JOIN pg_namespace n ON n."oid" = c."relnamespace"
                WHERE n."nspname" = 'pm' AND c."relname" = 'ApiIdempotentRequest'`;
            expect(table).toEqual([{ forced: true, policies: ['module_visibility', 'superuser_bypass', 'tenant_isolation', 'tenant_isolation_insert'] }]);
            const grants = await prisma.$queryRaw<{ right: string }[]>`
                SELECT "privilege_type"::text AS "right" FROM information_schema.role_table_grants
                WHERE "grantee" = 'app_user' AND "table_schema" = 'pm' AND "table_name" = 'ApiIdempotentRequest' ORDER BY 1`;
            expect(grants.map((g: { right: string }) => g.right)).toEqual(['DELETE', 'INSERT', 'SELECT', 'UPDATE']);
        });

        it.each([
            ['a hash of another shape', { idempotencyKeyHash: 'not-a-hash' }, /ApiIdempotentRequest_hash_shape/],
            ['a half-written answer', { httpStatus: 201 }, /ApiIdempotentRequest_answer_whole/],
            ['an answer in the clear', { httpStatus: 201, completedAt: new Date() }, /ApiIdempotentRequest_answer/],
            ['a refusal kept', { httpStatus: 404, completedAt: new Date(), responseBodyEncrypted: 'v1:x' }, /ApiIdempotentRequest_answer_shape/],
            ['a window past 24 hours', { expiresAt: new Date(Date.now() + 25 * HOUR) }, /ApiIdempotentRequest_expiry_window/],
            ['a key of another workspace', { tenantId: 'b' }, /Foreign key constraint violated/],
        ])('refuses %s', async (_what, over, refusal) => {
            const tenantId = 'tenantId' in over ? world.b.tenantId : world.a.tenantId;
            const data = { apiKeyId: keyCtx.apiKeyId!, idempotencyKeyHash: 'a'.repeat(64), requestHash: 'b'.repeat(64), expiresAt: new Date(Date.now() + HOUR), ...over, tenantId };
            await expect(prisma.apiIdempotentRequest.create({ data })).rejects.toThrow(refusal);
        });

        it('two workspaces never see each other’s rows, and one never writes into the other', async () => {
            expect((await create('Isolated', 'iso')).status).toBe(201);
            expect(await runInTenantContext(world.a.ctx, (db) => db.apiIdempotentRequest.count())).toBeGreaterThan(0);
            expect(await runInTenantContext(world.b.ctx, (db) => db.apiIdempotentRequest.count())).toBe(0);
            const data = { tenantId: world.a.tenantId, apiKeyId: keyCtx.apiKeyId!, idempotencyKeyHash: 'c'.repeat(64), requestHash: 'd'.repeat(64), expiresAt: new Date(Date.now() + HOUR) };
            // B's session cannot see A's key, so the trigger refuses before the policy would.
            await expect(runInTenantContext(world.b.ctx, (db) => db.apiIdempotentRequest.create({ data }))).rejects.toThrow(/Foreign key constraint violated/);
        });
    });

    describe('Idempotency-Key', () => {
        it('the same request replays the first answer and makes one item; only hashes and a ciphertext are stored', async () => {
            const value = 'exactly-once-value';
            const first = await create('Exactly once', value);
            const second = await create('Exactly once', value);
            expect([first.status, second.status]).toEqual([201, 201]);
            expect(second.body).toEqual(first.body);
            expect([first, second].map((r) => r.headers.get('idempotent-replayed'))).toEqual([null, 'true']);
            expect(second.headers.get('etag')).toBe(`"${first.body.version as number}"`);
            expect(await titled('Exactly once')).toBe(1);
            // A key passes on what its program was given, so no agent writes on it by itself (6.3e2).
            expect(await prisma.workItem.findUnique({ where: { id: first.body.id as string }, select: { fromOutside: true } })).toEqual({ fromOutside: true });

            const stored = await prisma.$queryRaw<{ responseBodyEncrypted: string }[]>`
                SELECT "idempotencyKeyHash", "requestHash", "responseBodyEncrypted" FROM "pm"."ApiIdempotentRequest"
                WHERE "tenantId" = ${world.a.tenantId} AND "completedAt" IS NOT NULL`;
            expect(JSON.stringify(stored)).not.toMatch(/exactly-once-value|Exactly once/);
            expect(stored.filter((r: { responseBodyEncrypted: string }) => !/^v[12]:/.test(r.responseBodyEncrypted))).toEqual([]);
            // The bookkeeping is not audited; the create it guarded is, once.
            expect(await prisma.auditLog.count({ where: { tenantId: world.a.tenantId, entity: 'ApiIdempotentRequest' } })).toBe(0);
            expect(await prisma.auditLog.count({ where: { tenantId: world.a.tenantId, entityId: first.body.id as string, action: 'WORK_ITEM_CREATED' } })).toBe(1);
        });

        it('the same value with a different request is 422, and nothing is made', async () => {
            expect((await create('Reuse one', 'reuse')).status).toBe(201);
            expect(await create('Reuse two', 'reuse')).toMatchObject({ status: 422, why: 'IDEMPOTENCY_KEY_REUSED' });
            expect(await titled('Reuse two')).toBe(0);
        });

        it('a value whose first request is still running is 409, and nothing is made', async () => {
            const raw = JSON.stringify(body('In flight'));
            const at = `/api/t/${world.a.tenantId}/pm/v1/work-items`;
            const started = await beginIdempotentRequest(keyCtx, { idempotencyKey: 'in-flight', requestHash: hashIdempotentRequest('POST', at, raw) });
            expect(started.kind).toBe('proceed');
            expect(await world.call('createWorkItem', secret, { raw, headers: { 'idempotency-key': 'in-flight' } })).toMatchObject({ status: 409, why: 'IDEMPOTENCY_KEY_IN_USE' });
            expect(await titled('In flight')).toBe(0);
        });

        it('two requests with one value at the same moment make one item', async () => {
            const answers = await Promise.all([create('At once', 'at-once'), create('At once', 'at-once')]);
            expect(answers.filter((r) => ![201, 409].includes(r.status))).toEqual([]);
            expect(await titled('At once')).toBe(1);
        });

        it('an error releases the value, so the request may be sent again once it is put right', async () => {
            expect(await create('Not yet', 'release', { typeId: 'no-such-type' })).toMatchObject({ status: 404 });
            const good = await create('Put right', 'release');
            expect(good.status).toBe(201);
            expect(good.headers.get('idempotent-replayed')).toBeNull();
        });

        it('a value past its 24 hours is new again, and the old answer is never given', async () => {
            const then = new Date(Date.now() - 25 * HOUR);
            const started = await beginIdempotentRequest(keyCtx, { idempotencyKey: 'expired', requestHash: 'e'.repeat(64) }, then);
            if (started.kind !== 'proceed') throw new Error('expected to proceed');
            await finishIdempotentRequest(keyCtx, started.id, { httpStatus: 201, body: '{"id":"old"}' }, then);
            const fresh = await create('After the window', 'expired');
            expect(fresh.status).toBe(201);
            expect(fresh.body.id).not.toBe('old');
        });

        it('a value is its key’s own: another key’s request with it, the same or not, gets its own answer', async () => {
            const one = await create('Per key', 'per-key');
            const two = await create('Per key', 'per-key', {}, secret2);
            expect([one.status, two.status]).toEqual([201, 201]);
            expect(two.body.id).not.toBe(one.body.id);
            expect(two.headers.get('idempotent-replayed')).toBeNull();
        });

        it('a value that is not visible characters is 400, and the header means nothing to a PATCH', async () => {
            expect(await create('Bad value', 'has space')).toMatchObject({ status: 400, why: 'IDEMPOTENCY_KEY_INVALID' });
            const item = await make('Patched');
            const before = await rows();
            expect((await onItem('updateWorkItem', item.id, { body: { priority: 'HIGH' }, headers: { 'idempotency-key': 'patch' } })).status).toBe(200);
            expect(await rows()).toBe(before);
        });

        it('the purge deletes the rows past their expiry and keeps the rest', async () => {
            await beginIdempotentRequest(keyCtx, { idempotencyKey: 'purge', requestHash: 'f'.repeat(64) }, new Date(Date.now() - 30 * HOUR));
            const live = await prisma.apiIdempotentRequest.count({ where: { tenantId: world.a.tenantId, expiresAt: { gt: new Date() } } });
            expect(await runPmApiIdempotencyPurge({ tenantId: world.a.tenantId })).toEqual({ purged: 1 });
            expect(await rows()).toBe(live);
        });
    });

    describe('the writes', () => {
        it('a title needs If-Match (428), a stale one is 409, and the answer’s ETag is its version', async () => {
            const item = await make('Versioned');
            const rename = (title: string, version?: number) => onItem('updateWorkItem', item.id, { body: { title }, ...(version === undefined ? {} : { headers: { 'if-match': `"${version}"` } }) });
            expect((await rename('No match')).status).toBe(428);
            const ok = await rename('Matched', item.version);
            expect(ok.status).toBe(200);
            expect(ok.headers.get('etag')).toBe(`"${ok.body.version as number}"`);
            expect((await rename('Stale', item.version)).status).toBe(409);
        });

        it('holds a type’s field set on a create and a change, and names no estimate', async () => {
            expect(await create('No start', undefined, { typeId: strictTypeId })).toMatchObject({ status: 400, why: 'FIELD_SET_UNMET' });
            expect(await create('With priority', undefined, { typeId: strictTypeId, startDate: '2049-02-01', priority: 'HIGH' })).toMatchObject({ status: 400, why: 'FIELD_HIDDEN' });
            const made = await create('Strictly made', undefined, { typeId: strictTypeId, startDate: '2049-02-01' });
            expect(made.status).toBe(201);
            expect(await onItem('updateWorkItem', made.body.id as string, { body: { priority: 'LOW' } })).toMatchObject({ status: 400, why: 'FIELD_HIDDEN' });
            expect((await create('Estimated', undefined, { estimatePoints: 3 })).status).toBe(400);
        });

        it('says in the audit that the write came through the key, and refuses a key a person’s own act', async () => {
            const made = await create('Audited');
            const entry = await prisma.auditLog.findFirstOrThrow({ where: { tenantId: world.a.tenantId, entityId: made.body.id as string, action: 'WORK_ITEM_CREATED' } });
            expect(entry).toMatchObject({ actorType: 'API_KEY', userId: world.users.olive });
            const comment = await addComment(world.a.ctx, made.body.id as string, { body: 'An answer.' });
            await expect(markWorkItemAnswer(keyCtx, made.body.id as string, { commentId: comment.id })).rejects.toMatchObject({ status: 403 });
        });

        it('a key’s comment mentions its people, who then watch the item', async () => {
            const item = await make('Mentioned');
            const mentionedUserId = world.users.mia!;
            const r = await onItem('createComment', item.id, { body: { body: `<@${mentionedUserId}> please look.` } });
            expect(r.status).toBe(201);
            expect(await prisma.mention.count({ where: { tenantId: world.a.tenantId, workItemId: item.id, mentionedUserId } })).toBe(1);
            expect(await prisma.workItemWatcher.count({ where: { tenantId: world.a.tenantId, workItemId: item.id, userId: mentionedUserId } })).toBe(1);
        });

        it('a status is changed alone', async () => {
            const item = await make('Moving');
            const states = await world.call('listStatuses', secret, { params: { teamId: world.a.teamId } });
            const statusId = (states.body.items as { id: string; category: string }[]).find((s) => s.category === 'STARTED')!.id;
            expect(await onItem('updateWorkItem', item.id, { body: { statusId, priority: 'HIGH' } })).toMatchObject({ status: 400, why: 'STATUS_CHANGED_ALONE' });
            expect(await onItem('updateWorkItem', item.id, { body: { statusId } })).toMatchObject({ status: 200, body: { statusId } });
        });

        it('labels are replaced as a whole', async () => {
            const item = await make('Labelled');
            const second = (await createLabel(world.a.ctx, { name: 'Second' })).id;
            expect((await onItem('setLabels', item.id, { body: { labelIds: [world.a.labelId, second] } })).status).toBe(200);
            const after = await onItem('setLabels', item.id, { body: { labelIds: [second] } });
            expect(after.body.labelIds).toEqual([second]);
            expect((await onItem('setLabels', item.id, { body: { labelIds: [second] } })).body.version).toBe(after.body.version);
        });

        it('changes only its person’s own comments', async () => {
            const item = await make('Commented');
            const theirs = await addComment(world.as('mia', world.a.tenantId, 'MEMBER', 'EDITOR'), item.id, { body: 'Mine.' });
            expect((await onItem('updateComment', item.id, { params: { commentId: theirs.id }, body: { body: 'Changed by a key.' } })).status).toBe(403);
        });

        it('a body above the cap is 413', async () => {
            expect((await world.call('createWorkItem', secret, { raw: JSON.stringify(body('Big', { description: 'y'.repeat(1_000_001) })) })).status).toBe(413);
        });
    });
});
