/**
 * What the assistant is told of CRM's customers and contacts, against Postgres
 * and through a whole turn: everything a scripted model was sent is searched
 * for a contact's e-mail address and telephone number.
 */
import { randomUUID } from 'crypto';
import { Role, type PrismaClient } from '@prisma/client';

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { DB_AVAILABLE } from './db-helper';

import { scanInjection } from '@/app-layer/ai/guard';
import { joinTexts, stringEdges } from '@/app-layer/ai/guard/own-texts';
import { DEFAULT_LOOP_BOUNDS, type ProviderRequest, type ProviderTurn } from '@/app-layer/ai/assistant/tool-loop';
import { _resetForTesting as forgetEarlierQuestions } from '@/app-layer/ai/risk-assessment/rate-limiter';
import { resolveMemberContext } from '@/app-layer/context-system';
import type { RequestContext } from '@/app-layer/types';
import { askAssistant } from '@/app-layer/usecases/assistant';
import { createCrmAccount, linkCrmPersonToAccount } from '@/app-layer/usecases/crm/accounts';
import { findCrmContacts, findCrmCustomers, findCrmOrders, readCrmCustomer } from '@/app-layer/usecases/crm/assistant-reads';
import { createCrmPerson, listCrmPeople } from '@/app-layer/usecases/crm/people';
import { MCP_MODULE_PERSON_TOOL_NAMES } from '@/lib/mcp/tool-catalogue';
import { hashForLookup } from '@/lib/security/encryption';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);

const SUITE = randomUUID().slice(0, 8);
const T = `car-${SUITE}`;
const OTHER = `car-o-${SUITE}`;
const TENANTS = [T, OTHER];
const PHONE = '+359 88 734 5521';
const EMAIL = `maria.${SUITE}@morski-vrati.example`;
const ENV: Record<string, string> = { MODULE_PREVIEW_CRM_TENANTS: TENANTS.join(','), ANTHROPIC_API_KEY: 'test-only' };
const saved = Object.fromEntries(Object.keys(ENV).map((k) => [k, process.env[k]]));
const users = { seller: '', colleague: '', elsewhere: '' };
const ids = { gates: '', prospect: '', hidden: '', maria: '', secret: '', atHidden: '' };
let organizationId = '';

const ctxOf = async (userId: string, tenantId = T): Promise<RequestContext> => (await resolveMemberContext({ tenantId, userId, job: 'test' }))!;

/** A turn of a model that calls `calls` and then says `text`, with everything it was sent. */
async function turn(ctx: RequestContext, calls: Array<[name: string, args: unknown]>, text = 'Done.') {
    forgetEarlierQuestions();
    const sent: ProviderRequest[] = [];
    const script: ProviderTurn[] = [
        { text: null, toolCalls: calls.map(([name, args], i) => ({ id: `call-${i}`, name, args })), stopReason: 'tool_use' },
        { text, toolCalls: [], stopReason: 'end' },
    ];
    const answer = await askAssistant(ctx, { question: 'What is the telephone number of Мария?' }, {
        turnProvider: () => ({
            complete: async (req) => {
                sent.push(structuredClone({ ...req, signal: undefined }));
                return script.shift()!;
            },
        }),
    });
    return { answer, sent, tools: sent[0]!.tools.map((t) => t.name), all: JSON.stringify(sent), results: (sent[1]?.history ?? []).flatMap((h) => (h.role === 'tool' ? [h.content] : [])) };
}

describeFn('the assistant and CRM’s customers and contacts', () => {
    beforeAll(async () => {
        Object.assign(process.env, ENV);
        organizationId = (await prisma.organization.create({ data: { name: T, slug: T } })).id;
        await prisma.organizationModuleGrant.create({ data: { organizationId, module: 'CRM' } });
        for (const id of TENANTS) await prisma.tenant.create({ data: { id, name: id, slug: id, organizationId } });
        for (const who of Object.keys(users) as (keyof typeof users)[]) {
            const email = `car-${who}-${SUITE}@example.test`;
            users[who] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: who } })).id;
            await prisma.tenantMembership.create({ data: { tenantId: who === 'elsewhere' ? OTHER : T, userId: users[who], role: Role.EDITOR } });
        }
        const seller = await ctxOf(users.seller);
        const colleague = await ctxOf(users.colleague);
        ids.gates = (await createCrmAccount(seller, { name: 'Морски врати ООД', status: 'CUSTOMER' })).id;
        ids.prospect = (await createCrmAccount(seller, { name: 'Albatross', status: 'PROSPECT' })).id;
        ids.hidden = (await createCrmAccount(colleague, { name: 'Hidden Holdings', status: 'CUSTOMER', visibility: 'PRIVATE' })).id;
        ids.maria = (await createCrmPerson(seller, { fullName: 'Мария Петрова', email: EMAIL, phone: PHONE, accountId: ids.gates, role: 'Buyer' })).id;
        ids.secret = (await createCrmPerson(colleague, { fullName: 'Мария Тайна', visibility: 'PRIVATE', accountId: ids.gates })).id;
        ids.atHidden = (await createCrmPerson(colleague, { fullName: 'Ivan Ivanov', accountId: ids.hidden, role: 'Director' })).id;
        await linkCrmPersonToAccount(seller, ids.prospect, { personId: ids.maria, role: 'Adviser' });
    });

    afterAll(async () => {
        for (const [k, value] of Object.entries(saved)) {
            if (value === undefined) delete process.env[k];
            else process.env[k] = value;
        }
        const mine = { where: { tenantId: { in: TENANTS } } };
        await deleteAuditRowsForTenants(prisma, TENANTS);
        await prisma.crmTimelineEvent.deleteMany(mine);
        await prisma.crmAccountPerson.deleteMany(mine);
        await prisma.crmPerson.deleteMany(mine);
        await prisma.crmAccount.deleteMany(mine);
        await prisma.tenant.updateMany({ where: { id: { in: TENANTS } }, data: { deletedAt: new Date() } });
        await prisma.tenantMembership.deleteMany(mine);
        await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
        await prisma.organization.deleteMany({ where: { id: organizationId } });
        await deleteAuditRowsForUsers(prisma, Object.values(users));
        await prisma.user.deleteMany({ where: { id: { in: Object.values(users) } } });
        await prisma.$disconnect();
    });

    it('sends the model a contact’s name and role, never their telephone number or e-mail address', async () => {
        const { answer, tools, all, results } = await turn(
            await ctxOf(users.seller),
            [['crm_find_contacts', { q: 'мария' }], ['crm_get_customer', { accountId: ids.gates }], ['crm_find_customers', {}], ['crm_find_orders', {}]],
            'Телефонът ѝ е в картата по-долу.',
        );
        expect(tools).toEqual(expect.arrayContaining([...MCP_MODULE_PERSON_TOOL_NAMES.CRM]));
        expect(all).toContain('Мария Петрова');
        expect(all).toContain('Buyer');
        expect(all).toContain('\\"phoneOnRecord\\": true');
        for (const secret of [PHONE, PHONE.replaceAll(' ', ''), '7345521', '734 5521', EMAIL, 'morski-vrati.example', hashForLookup(`crm:email:${EMAIL}`)]) expect(all).not.toContain(secret);
        // The one contact found is linked, named in the answer or not, so that the card can show the rest.
        expect(answer.records).toEqual([expect.objectContaining({ module: 'CRM', items: expect.arrayContaining([{ kind: 'person', id: ids.maria, ref: ids.maria }]) })]);
        // What the browser then reads, as the person.
        const { items } = await listCrmPeople(await ctxOf(users.seller), { ids: [ids.maria, ids.secret] });
        expect(items.map((p) => [p.id, p.phoneNumber, p.emailAddress])).toEqual([[ids.maria, PHONE, EMAIL]]);
        for (const content of results) {
            const { text, edges } = joinTexts([content], stringEdges);
            expect(scanInjection(text, edges).verdict).toBe('clean');
        }
    });

    it('is a signed-in person’s alone: a key that asks is offered none of it, and calling it finds nothing', async () => {
        const person = await ctxOf(users.seller);
        const key = await turn({ ...person, apiKeyId: 'key-1' }, [['crm_find_contacts', {}]]);
        for (const name of MCP_MODULE_PERSON_TOOL_NAMES.CRM) expect(key.tools).not.toContain(name);
        expect(key.all).not.toContain('Мария Петрова');
        expect(key.sent[0]!.system).not.toMatch(/crm_find_contacts|crm_get_order/);
    });

    it('counts and lists what the person may see', async () => {
        const seller = await ctxOf(users.seller);
        const colleague = await ctxOf(users.colleague);
        const customers = await findCrmCustomers(seller, { status: 'CUSTOMER' });
        expect(customers).toEqual({ total: 1, nextCursor: null, items: [{ accountId: ids.gates, name: 'Морски врати ООД', status: 'CUSTOMER', ownerUserId: expect.anything() }] });
        expect((await findCrmCustomers(seller)).total).toBe(2);
        expect((await findCrmCustomers(colleague)).total).toBe(3);
        expect((await findCrmCustomers(seller, { q: 'АЛБ' })).total).toBe(0);
        expect((await findCrmCustomers(seller, { q: 'ALBA' })).items.map((a) => a.accountId)).toEqual([ids.prospect]);
        expect((await findCrmCustomers(seller, { ownerUserId: 'none' })).total).toBe(0);

        expect((await readCrmCustomer(seller, ids.gates)).contacts).toEqual([{ personId: ids.maria, name: 'Мария Петрова', role: 'Buyer' }]);
        expect((await readCrmCustomer(colleague, ids.gates)).contacts.map((c) => c.personId).sort()).toEqual([ids.maria, ids.secret].sort());
        await expect(readCrmCustomer(seller, ids.hidden)).rejects.toMatchObject({ status: 404 });

        // A contact of a customer the person may not see is there, and that customer is not.
        const [ivan] = (await findCrmContacts(seller, { q: 'ivan' })).items;
        expect(ivan).toEqual({ personId: ids.atHidden, name: 'Ivan Ivanov', emailOnRecord: false, phoneOnRecord: false, customers: [], moreCustomers: false });
        expect((await findCrmContacts(seller, { accountId: ids.hidden })).total).toBe(0);
        expect((await findCrmContacts(seller, { accountId: ids.gates })).items[0]!.customers.map((c) => [c.accountId, c.role])).toEqual([[ids.gates, 'Buyer'], [ids.prospect, 'Adviser']]);

        const elsewhere = await ctxOf(users.elsewhere, OTHER);
        expect([(await findCrmCustomers(elsewhere)).total, (await findCrmContacts(elsewhere)).total, (await findCrmOrders(elsewhere)).total]).toEqual([0, 0, 0]);
        await expect(readCrmCustomer(elsewhere, ids.gates)).rejects.toMatchObject({ status: 404 });
    });

    it('goes on from one page to the next without a gap, and a page fits what a model is shown', async () => {
        const seller = await ctxOf(users.seller);
        for (let i = 0; i < 30; i += 1) await createCrmPerson(seller, { fullName: `Заместник-управител Номер ${String(i).padStart(2, '0')} на отдела`, accountId: ids.gates, role: 'Ръководител на отдел „Доставки“' });
        const first = await findCrmContacts(seller, { q: 'номер' });
        const second = await findCrmContacts(seller, { q: 'номер', cursor: first.nextCursor! });
        expect([first.total, first.items.length, second.items.length, second.nextCursor]).toEqual([30, 25, 5, null]);
        expect(new Set([...first.items, ...second.items].map((p) => p.personId)).size).toBe(30);
        expect(Buffer.byteLength(JSON.stringify(first, null, 2))).toBeLessThan(DEFAULT_LOOP_BOUNDS.resultBytes);
    });
});
