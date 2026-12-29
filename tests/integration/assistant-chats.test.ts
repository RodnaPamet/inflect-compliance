/**
 * A PERSON'S SAVED CHATS ARE THEIRS ALONE, against the real database with
 * row-level security live: two people of one workspace, one of them its owner,
 * and the same person in another workspace.
 */
import { randomUUID } from 'crypto';

import { MembershipStatus, Role, type PrismaClient } from '@prisma/client';

import { isSealedByServer } from '@/app-layer/ai/assistant/answer-seal';
import type { AssistantStreamEvent } from '@/app-layer/ai/assistant/stream-events';
import { purgeExpiredAssistantChats } from '@/app-layer/jobs/data-lifecycle';
import { ASSISTANT_CHAT_MAX_TURNS, ASSISTANT_CHATS_PAGE } from '@/app-layer/repositories/AssistantChatRepository';
import {
    deleteAllMyChats,
    deleteMyChat,
    listMyChats,
    openMyChat,
    saveAgentQuestion,
    saveAssistantTurn,
} from '@/app-layer/usecases/assistant-chats';
import { getMyAssistant, setMySwitch } from '@/app-layer/usecases/assistant-profile';
import { setAssistantSettings } from '@/app-layer/usecases/assistant-settings';
import { runInTenantContext } from '@/lib/db-context';
import { withHeldModules } from '@/lib/permissions';
import { hashForLookup } from '@/lib/security/encryption';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';

const prisma: PrismaClient = prismaTestClient();
const SUITE = randomUUID().slice(0, 8);
const A = `ach-a-${SUITE}`;
const B = `ach-b-${SUITE}`;
let owner: string;
let editor: string;

const ctxOf = (role: Role, userId: string, tenantId = A) => makeRequestContext(role, { tenantId, userId, tenantSlug: tenantId });
const kept = () => prisma.assistantChat.count({ where: { tenantId: { in: [A, B] } } });

beforeAll(async () => {
    [owner, editor] = await Promise.all(
        ['owner', 'editor'].map(async (name) => {
            const email = `${name}-${SUITE}@example.test`;
            return (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name } })).id;
        }),
    );
    for (const id of [A, B]) await prisma.tenant.create({ data: { id, slug: id, name: id } });
    const member = (tenantId: string, userId: string, role: Role) =>
        prisma.tenantMembership.create({ data: { tenantId, userId, role, status: 'ACTIVE' } });
    await member(A, owner, 'OWNER');
    await member(A, editor, 'EDITOR');
    await member(B, owner, 'OWNER');
    await member(B, editor, 'EDITOR');
});

beforeEach(async () => {
    await prisma.assistantProfile.deleteMany({ where: { tenantId: { in: [A, B] } } });
    await prisma.assistantChat.deleteMany({ where: { tenantId: { in: [A, B] } } });
    await prisma.tenantSecuritySettings.deleteMany({ where: { tenantId: { in: [A, B] } } });
    for (const [tenantId, userId] of [[A, owner], [B, owner]]) await setAssistantSettings(ctxOf('OWNER', userId, tenantId), { chats: true });
    await prisma.tenantMembership.updateMany({ where: { userId: editor }, data: { status: 'ACTIVE' } });
});

afterAll(async () => {
    await deleteAuditRowsForTenants(prisma, [A, B]);
    await prisma.tenantSecuritySettings.deleteMany({ where: { tenantId: { in: [A, B] } } });
    // A deleted workspace may lose its last owner.
    await prisma.tenant.updateMany({ where: { id: { in: [A, B] } }, data: { deletedAt: new Date() } });
    await prisma.tenantMembership.deleteMany({ where: { tenantId: { in: [A, B] } } });
    await prisma.tenant.deleteMany({ where: { id: { in: [A, B] } } });
    await deleteAuditRowsForUsers(prisma, [owner, editor]);
    await prisma.user.deleteMany({ where: { id: { in: [owner, editor] } } });
    await prisma.$disconnect();
});

const COMPLIANCE = { compliance: true, modules: [], proposes: true };
/** As the request builder makes it: a module's keys are off where the workspace does not hold it. */
const holding = (...heldModules: ('CRM' | 'PM')[]) => {
    const ctx = ctxOf('EDITOR', editor);
    return { ...ctx, heldModules, appPermissions: withHeldModules(ctx.appPermissions, heldModules, []) };
};
const answered = (text: string, tool = 'list_controls'): AssistantStreamEvent[] => [
    { type: 'thinking' },
    { type: 'tool_call', name: tool },
    { type: 'tool_result', name: tool, ok: true, truncated: false },
    { type: 'answer', text, seal: 'from-the-turn' },
];
const ask = async (ctx: ReturnType<typeof ctxOf>, question: string, text: string, chat: string | null = null, tool?: string) => {
    const saved = await saveAssistantTurn(ctx, { chat: { id: chat }, question, events: answered(text, tool), access: COMPLIANCE });
    if (!saved?.chatId) throw new Error('not saved');
    return saved.chatId;
};
const ago = (chatId: string, days: number) =>
    prisma.assistantChat.update({ where: { id: chatId }, data: { lastTurnAt: new Date(Date.now() - days * 86_400_000) } });

it('a chat is saved, sealed where it is stored, and opens as it was, ready to go on from', async () => {
    const ctx = ctxOf('EDITOR', editor);
    const chat = await ask(ctx, 'Which controls cover backups?', 'Two do: CTL-1 and CTL-2, both <90 days old.');
    expect(await ask(ctx, 'And who owns them?', 'Ana.', chat)).toBe(chat);

    const raw = await prisma.$queryRaw<Record<string, string>[]>`
        SELECT c."chatTitle", t."chatQuestion", t."chatAnswer", t."chatReplay" FROM "AssistantChat" c JOIN "AssistantChatTurn" t ON t."chatId" = c."id" WHERE c."id" = ${chat}`;
    expect(raw).toHaveLength(2);
    expect(raw.flatMap((r) => Object.values(r)).filter((value) => !/^v[12]:/.test(value))).toEqual([]);

    const opened = await openMyChat(ctx, chat);
    expect(opened).toMatchObject({ title: 'Which controls cover backups?', turnCount: 2, earlier: 0, mayOpen: true });
    expect(opened.turns.map((t) => t.question)).toEqual(['Which controls cover backups?', 'And who owns them?']);
    const [first] = opened.turns;
    expect(first.events.map((e) => e.type)).toEqual(['tool_call', 'tool_result', 'answer', 'done']);
    const answer = first.events.find((e) => e.type === 'answer');
    expect(answer).toMatchObject({ text: 'Two do: CTL-1 and CTL-2, both <90 days old.' });
    // The seal is a new one for this person, so the next question may carry the answer as the server's own words.
    const seal = answer?.type === 'answer' ? answer.seal : undefined;
    expect(isSealedByServer(ctx, 'Two do: CTL-1 and CTL-2, both <90 days old.', seal)).toBe(true);
    expect(isSealedByServer({ ...ctx, userId: owner }, 'Two do: CTL-1 and CTL-2, both <90 days old.', seal)).toBe(false);
});

it('nobody else sees, continues or deletes it: not the owner, not a query that forgot the person, not the same person elsewhere', async () => {
    const chat = await ask(ctxOf('EDITOR', editor), 'Which risks are mine?', 'Three.');
    const boss = ctxOf('OWNER', owner);
    expect((await listMyChats(boss)).chats).toEqual([]);
    expect((await listMyChats(boss, { query: 'risks' })).chats).toEqual([]);
    await expect(openMyChat(boss, chat)).rejects.toMatchObject({ status: 404 });
    expect(await deleteMyChat(boss, chat)).toEqual({ deleted: 0 });
    expect(await deleteAllMyChats(boss)).toEqual({ deleted: 0 });
    await runInTenantContext(boss, async (db) => {
        expect(await db.assistantChat.findMany({ where: { tenantId: A }, take: 5 })).toEqual([]);
        expect(await db.assistantChatTurn.findMany({ where: { tenantId: A }, take: 5 })).toEqual([]);
        expect((await db.assistantChat.deleteMany({ where: { tenantId: A } })).count).toBe(0);
    });
    // Going on from somebody else's chat starts one of one's own.
    expect(await ask(boss, 'And mine?', 'None.', chat)).not.toBe(chat);
    // And a turn cannot be put into theirs, under either name.
    for (const userId of [owner, editor]) {
        await expect(
            runInTenantContext(boss, (db) => db.assistantChatTurn.create({ data: { tenantId: A, userId, chatId: chat, position: 9, chatQuestion: 'planted' } })),
        ).rejects.toThrow();
    }
    expect((await listMyChats(ctxOf('EDITOR', editor, B))).chats).toEqual([]);
    expect((await openMyChat(ctxOf('EDITOR', editor), chat)).turns).toHaveLength(1);
});

it('a turn once written cannot be changed by a person', async () => {
    const ctx = ctxOf('EDITOR', editor);
    await ask(ctx, 'Q', 'A');
    await expect(runInTenantContext(ctx, (db) => db.assistantChatTurn.updateMany({ where: { tenantId: A }, data: { chatAnswer: 'other' } }))).rejects.toThrow();
});

it("a key and an agent, which carry a person's id, get none of it", async () => {
    const chat = await ask(ctxOf('EDITOR', editor), 'Q', 'A');
    for (const as of [{ apiKeyId: 'key-1' }, { agentId: 'agent-1' }]) {
        const ctx = { ...ctxOf('EDITOR', editor), ...as };
        const refused = { details: { reason: 'NOT_A_PERSON' } };
        await expect(listMyChats(ctx)).rejects.toMatchObject(refused);
        await expect(openMyChat(ctx, chat)).rejects.toMatchObject(refused);
        await expect(deleteMyChat(ctx, chat)).rejects.toMatchObject(refused);
        await expect(deleteAllMyChats(ctx)).rejects.toMatchObject(refused);
        await expect(setMySwitch(ctx, { savesChats: false })).rejects.toMatchObject(refused);
        expect(await saveAgentQuestion(ctx, { chat: { id: null }, question: 'Q', agentId: 'a', runId: 'r' })).toBeNull();
    }
    expect(await kept()).toBe(1);
});

it('a question to an agent is kept as a link to its run, and only while both switches are on', async () => {
    const ctx = ctxOf('EDITOR', editor);
    const input = { chat: { id: null }, question: ' What is late? ', agentId: 'agent-gone', runId: 'run-1' };
    const saved = await saveAgentQuestion(ctx, input);
    expect(saved).toEqual({ chatId: expect.any(String), keepDays: 90 });
    const opened = await openMyChat(ctx, saved?.chatId ?? '');
    expect(opened.turns).toEqual([
        { question: 'What is late?', askedAt: expect.any(Date), events: [], agent: { id: 'agent-gone', name: null, runId: 'run-1' } },
    ]);

    expect(await setMySwitch(ctx, { savesChats: false })).toMatchObject({ savesChats: false, hasChats: true });
    expect(await saveAgentQuestion(ctx, input)).toBeNull();
    await setMySwitch(ctx, { savesChats: true });
    await setAssistantSettings(ctxOf('OWNER', owner), { chats: false });
    expect(await saveAgentQuestion(ctx, input)).toBeNull();
    // What was saved before stays theirs to read.
    expect((await listMyChats(ctx)).chats).toHaveLength(1);
});

it('somebody who lost what a chat used sees and deletes it, and does not open it or find its answers', async () => {
    const ctx = holding('CRM');
    const withCrm = await ask(ctx, 'Which deals are open?', 'Northwind and Contoso.', null, 'crm_list_deals');
    const without = await ask(ctx, 'Which controls failed?', 'CTL-7 at Northwind.');
    expect((await listMyChats(ctx)).chats.map((c) => c.mayOpen)).toEqual([true, true]);
    const now = holding();
    expect(Object.fromEntries((await listMyChats(now)).chats.map((c) => [c.id, c.mayOpen]))).toEqual({ [withCrm]: false, [without]: true });
    await expect(openMyChat(now, withCrm)).rejects.toMatchObject({ details: { reason: 'ASSISTANT_CHAT_CLOSED' } });
    expect((await listMyChats(now, { query: 'northwind' })).chats.map((c) => c.id)).toEqual([without]);
    expect((await listMyChats(now, { query: 'DEALS' })).chats.map((c) => c.id)).toEqual([withCrm]);
    expect(await deleteMyChat(now, withCrm)).toEqual({ deleted: 1 });
});

it('a chat that later used more is held to all of it, a permission of the compliance product included', async () => {
    const ctx = holding('CRM');
    const chat = await ask(ctx, 'Q1', 'A1', null, 'list_risks');
    await ask(ctx, 'Q2', 'A2', chat, 'crm_list_deals');
    expect((await listMyChats(ctx)).chats[0]).toMatchObject({ id: chat, turnCount: 2, mayOpen: true });
    expect((await listMyChats(holding())).chats[0]).toMatchObject({ mayOpen: false });
    const { appPermissions } = ctx;
    const noRisks = { ...ctx, appPermissions: { ...appPermissions, risks: { ...appPermissions.risks, view: false } } };
    await expect(openMyChat(noRisks, chat)).rejects.toMatchObject({ details: { reason: 'ASSISTANT_CHAT_CLOSED' } });
});

it('an answer that may repeat turns which are in no saved chat is held to all that could have been read for them', async () => {
    const ctx = holding('CRM');
    const say = (chat: { id: string | null; hasUnsaved?: boolean }, withHistory: boolean) =>
        saveAssistantTurn(ctx, { chat, question: 'Put that in a table', events: [{ type: 'answer', text: 'Northwind | open' }], access: COMPLIANCE, withHistory });
    const alone = await say({ id: null }, false);
    const begun = await say({ id: 'deleted-meanwhile' }, true);
    const gap = await say({ id: alone?.chatId ?? null, hasUnsaved: true }, true);
    expect(gap?.chatId).toBe(alone?.chatId);
    const whole = await ask(ctx, 'Q', 'A');
    const follows = await say({ id: whole }, true);
    expect(follows?.chatId).toBe(whole);
    const open = Object.fromEntries((await listMyChats(holding())).chats.map((c) => [c.id, c.mayOpen]));
    expect(open).toEqual({ [begun?.chatId ?? '']: false, [alone?.chatId ?? '']: false, [whole]: true });
    expect((await listMyChats(ctx)).chats.every((c) => c.mayOpen)).toBe(true);
});

it('a question to an agent that starts a chat in place of a full or deleted one holds it to all that could have been read before', async () => {
    const [ctx, now] = [holding('CRM'), holding()];
    const gone = await ask(ctx, 'Which deals are open?', 'Northwind.', null, 'crm_list_deals');
    await deleteMyChat(ctx, gone);
    const agent = { question: 'What is late?', agentId: 'a', runId: 'r' };
    const next = await saveAgentQuestion(ctx, { ...agent, chat: { id: gone } });
    expect(next?.chatId).not.toBe(gone);
    // The answer repeats the deal, from the window, and reads nothing.
    await saveAssistantTurn(ctx, { chat: { id: next?.chatId ?? null }, question: 'As a table', events: [{ type: 'answer', text: 'Northwind.', seal: 's' }], access: COMPLIANCE, withHistory: true });
    expect((await listMyChats(now)).chats).toMatchObject([{ id: next?.chatId, mayOpen: false }]);
    // With nothing before it, the chat is held to nothing.
    const first = await saveAgentQuestion(ctx, { ...agent, chat: { id: null } });
    expect((await listMyChats(now)).chats.find((c) => c.id === first?.chatId)).toMatchObject({ mayOpen: true });
});

it('two windows on one chat write one after the other, and a full chat is followed by another', async () => {
    const ctx = ctxOf('EDITOR', editor);
    const chat = await ask(ctx, 'Q1', 'A1');
    await Promise.all(['Q2', 'Q3', 'Q4'].map((q) => ask(ctx, q, 'A', chat)));
    const turns = await prisma.assistantChatTurn.findMany({ where: { chatId: chat }, orderBy: { position: 'asc' } });
    expect(turns.map((t) => t.position)).toEqual([1, 2, 3, 4]);
    await prisma.assistantChat.update({ where: { id: chat }, data: { turnCount: ASSISTANT_CHAT_MAX_TURNS } });
    expect(await ask(ctx, 'Q5', 'A', chat)).not.toBe(chat);
});

it('a long list comes in pages, each chat once', async () => {
    const ctx = ctxOf('EDITOR', editor);
    const at = new Date();
    await prisma.assistantChat.createMany({
        data: Array.from({ length: ASSISTANT_CHATS_PAGE + 3 }, (_, i) => ({
            id: `${SUITE}-${String(i).padStart(3, '0')}`, tenantId: A, userId: editor, chatTitle: `Chat ${i}`, coversCompliance: true, coversKeys: [], lastTurnAt: at,
        })),
    });
    const first = await listMyChats(ctx);
    const second = await listMyChats(ctx, { after: first.next });
    expect([first.chats.length, second.chats.length, second.next]).toEqual([ASSISTANT_CHATS_PAGE, 3, undefined]);
    expect(new Set([...first.chats, ...second.chats].map((c) => c.id)).size).toBe(ASSISTANT_CHATS_PAGE + 3);
    await expect(listMyChats(ctx, { after: 'x' })).rejects.toMatchObject({ status: 400 });
});

describe('they go', () => {
    it('past the period since the last turn, each workspace by its own, with a count on the trail and no more', async () => {
        const [here, there] = [ctxOf('EDITOR', editor), ctxOf('EDITOR', editor, B)];
        const old = await ask(here, 'An old private question', 'A');
        const recent = await ask(here, 'Q', 'A');
        const elsewhere = await ask(there, 'Q', 'A');
        await ago(old, 91);
        await ago(recent, 89);
        await ago(elsewhere, 91);
        await setAssistantSettings(ctxOf('OWNER', owner, B), { chatKeepDays: 365 });

        const scope = { db: prisma as never };
        expect(await purgeExpiredAssistantChats({ ...scope, tenantId: A, dryRun: true })).toMatchObject({ scanned: 1, purged: 0 });
        expect(await purgeExpiredAssistantChats({ ...scope, tenantId: A })).toMatchObject({ scanned: 1, purged: 1 });
        expect(await purgeExpiredAssistantChats({ ...scope, tenantId: B })).toMatchObject({ purged: 0 });
        expect((await prisma.assistantChat.findMany({ where: { tenantId: { in: [A, B] } } })).map((c) => c.id).sort()).toEqual([recent, elsewhere].sort());
        expect(await prisma.assistantChatTurn.count({ where: { chatId: old } })).toBe(0);
        const rows = await prisma.auditLog.findMany({ where: { tenantId: A } });
        const purge = rows.find((r) => r.action === 'DATA_PURGED');
        expect(JSON.parse(purge?.details ?? '{}')).toMatchObject({ purged: 1, retentionDays: 90 });
        expect(JSON.stringify(rows)).not.toContain('private question');
        expect(rows.some((r) => ['AssistantChat', 'AssistantChatTurn'].includes(r.entity) && r.action !== 'DATA_PURGED')).toBe(false);

        // A shorter period, and saving turned off since, still delete.
        await setAssistantSettings(ctxOf('OWNER', owner), { chats: false, chatKeepDays: 30 });
        expect(await purgeExpiredAssistantChats({ ...scope, tenantId: A })).toMatchObject({ purged: 1 });
    });

    it.each([
        ['is deactivated', (id: string) => prisma.tenantMembership.update({ where: { id }, data: { status: 'DEACTIVATED' as MembershipStatus } })],
        ['is removed', (id: string) => prisma.tenantMembership.delete({ where: { id } })],
    ])('when the person %s, in that workspace alone', async (_how, end) => {
        await prisma.tenantMembership.upsert({
            where: { tenantId_userId: { tenantId: A, userId: editor } },
            create: { tenantId: A, userId: editor, role: 'EDITOR', status: 'ACTIVE' },
            update: { status: 'ACTIVE' },
        });
        await ask(ctxOf('EDITOR', editor), 'Q', 'A');
        await ask(ctxOf('OWNER', owner), 'Q', 'A');
        await ask(ctxOf('EDITOR', editor, B), 'Q', 'A');
        const membership = await prisma.tenantMembership.findFirstOrThrow({ where: { tenantId: A, userId: editor } });
        await end(membership.id);
        expect(await prisma.assistantChat.count({ where: { userId: editor, tenantId: A } })).toBe(0);
        expect(await kept()).toBe(2);
        expect(await prisma.assistantChatTurn.count({ where: { tenantId: { in: [A, B] } } })).toBe(2);
    });
});

it('nothing is written for somebody whose membership has ended, and an ending waits for what is being written', async () => {
    const ctx = ctxOf('EDITOR', editor);
    await prisma.tenantMembership.updateMany({ where: { tenantId: A, userId: editor }, data: { status: 'DEACTIVATED' } });
    expect(await saveAssistantTurn(ctx, { chat: { id: null }, question: 'Q', events: answered('A'), access: COMPLIANCE })).toEqual({ chatId: null });
    await expect(setMySwitch(ctx, { savesChats: false })).rejects.toMatchObject({ status: 403 });
    expect(await kept()).toBe(0);

    await prisma.tenantMembership.updateMany({ where: { tenantId: A, userId: editor }, data: { status: 'ACTIVE' } });
    const saves = Array.from({ length: 5 }, (_, i) => saveAssistantTurn(ctx, { chat: { id: null }, question: `Q${i}`, events: answered('A'), access: COMPLIANCE }));
    await Promise.all([...saves, prisma.tenantMembership.updateMany({ where: { tenantId: A, userId: editor }, data: { status: 'DEACTIVATED' } })]);
    expect(await kept()).toBe(0);
});

it('the period is one of three, for the database too', async () => {
    await expect(prisma.tenantSecuritySettings.update({ where: { tenantId: A }, data: { assistantChatKeepDays: 45 } })).rejects.toThrow();
    expect(await getMyAssistant(ctxOf('EDITOR', editor))).toMatchObject({ chatsAllowed: true, chatKeepDays: 90, savesChats: true });
});
