/**
 * A workspace that holds the PM module, with records made by the module's own
 * use cases, for the tests of what keeps the knowledge index true (Islestone
 * module 6.5b2): `pm-knowledge-marks` and `pm-knowledge-jobs`.
 */
import type { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import * as Y from 'yjs';

import { createVectorRepository } from '@/app-layer/repositories/VectorRepository';
import { createPgvectorStore } from '@/app-layer/repositories/vector/pgvector-store';
import type { RequestContext } from '@/app-layer/types';
import { runKnowledgeIndex, type KnowledgeRunOptions, type KnowledgeRunResult } from '@/app-layer/usecases/pm/knowledge-index';
import { createPage } from '@/app-layer/usecases/pm/page';
import { storePageContent } from '@/app-layer/usecases/pm/page-content-store';
import { createProject } from '@/app-layer/usecases/pm/project';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createWorkItem, updateWorkItem } from '@/app-layer/usecases/pm/work-item';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { StubEmbeddingProvider, stubVector, type EmbedOptions, type EmbeddingResult } from '@/lib/ai/embeddings';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { replaceDocContent } from '@/lib/pm/pages/projection';
import { hashForLookup } from '@/lib/security/encryption';
import { createTenantWithDek } from '@/lib/security/tenant-key-manager';

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from './audit-cleanup';
import { makeRequestContext } from './make-context';

const MINUTE = 60_000;
export const DAY = 24 * 60 * MINUTE;

/** The stub, remembering what it was asked to embed; `answer` may refuse a text, or do something while it is asked. */
export class RecordingEmbedder extends StubEmbeddingProvider {
    texts: string[] = [];
    answer: (texts: readonly string[]) => Promise<EmbeddingResult | null> | EmbeddingResult | null = () => null;
    async embed(texts: readonly string[], opts: EmbedOptions): Promise<EmbeddingResult> {
        this.texts.push(...texts);
        return (await this.answer(texts)) ?? super.embed(texts, opts);
    }
}

/** Texts of one subject are near each other whatever their words; the words themselves count a little (`SubjectEmbedder`). */
const SUBJECTS = [/invoice|billing|charged/i, /password|sign-in|log on/i];

/** The stub, for the tests of what is near: two texts about one of these subjects are, though they share no word. */
export class SubjectEmbedder extends StubEmbeddingProvider {
    texts: string[] = [];
    before: (opts: EmbedOptions) => Promise<EmbeddingResult | void> | void = () => {};
    constructor() {
        super(384);
    }
    async embed(texts: readonly string[], opts: EmbedOptions): Promise<EmbeddingResult> {
        this.texts.push(...texts);
        const instead = await this.before(opts);
        if (instead) return instead;
        const vectors = texts.map((text) => {
            const v = stubVector(text, 384).map((x) => x * 0.3);
            SUBJECTS.forEach((subject, axis) => (v[axis]! += subject.test(text) ? 1 : 0));
            const norm = Math.hypot(...v) || 1;
            return v.map((x) => x / norm);
        });
        return { ok: true, vectors, model: this.model, dimensions: 384 };
    }
}

export const REFUSED: EmbeddingResult = { ok: false, reason: 'HTTP_STATUS', status: 500 };

/** Paragraphs too long to share a passage: `n` of them cut into `n` passages. */
export const paragraphs = (n: number, tag: string): string => Array.from({ length: n }, (_, i) => `${tag}${i} says something of its own. `.repeat(26).trim()).join('\n\n');

export class PmKnowledgeWorld {
    readonly tenantId: string;
    readonly other: string;
    private orgId = '';
    private userId = '';
    private saved = { flag: process.env.MODULE_PREVIEW_PM_TENANTS, open: process.env.PM_KNOWLEDGE };
    embedder = new RecordingEmbedder(384);
    teamId = '';
    typeId = '';
    /** Two projects of one team. */
    one = '';
    two = '';

    constructor(
        private readonly prisma: PrismaClient,
        private readonly tag: string,
    ) {
        const suite = randomUUID().slice(0, 8);
        this.tenantId = `${tag}-a-${suite}`;
        this.other = `${tag}-b-${suite}`;
    }

    /** The Owner of the workspace; `other`: the same person in the second one, which holds the module too. */
    owner(tenantId = this.tenantId): RequestContext {
        const moduleRoles = { PM: 'OWNER' };
        return makeRequestContext('OWNER', {
            tenantId,
            tenantSlug: tenantId,
            userId: this.userId,
            heldModules: ['PM'],
            moduleRoles,
            appPermissions: withModuleRoles(getPermissionsForRole('OWNER'), moduleRoles as never),
        });
    }

    async open(): Promise<void> {
        const { prisma, tag } = this;
        const tenants = [this.tenantId, this.other];
        process.env.MODULE_PREVIEW_PM_TENANTS = tenants.join(',');
        const name = `${this.tenantId}-org`;
        this.orgId = (await prisma.organization.create({ data: { name, slug: name } })).id;
        for (const id of tenants) await createTenantWithDek({ id, name: id, slug: id, organization: { connect: { id: this.orgId } } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: this.orgId, module: 'PM' } });
        const email = `${tag}-${this.tenantId}@example.com`;
        this.userId = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: 'Olive' } })).id;
        for (const tenantId of tenants) {
            await prisma.tenantMembership.create({ data: { tenantId, userId: this.userId, role: 'OWNER' } });
            await prisma.tenantModuleRole.create({ data: { tenantId, userId: this.userId, module: 'PM', role: 'OWNER' } });
        }
        this.teamId = (await createTeam(this.owner(), { name: 'Core' })).id;
        this.one = await this.project('ONE');
        this.two = await this.project('TWO');
        this.typeId = (await listWorkItemTypes(this.owner()))[0]!.id;
    }

    async close(): Promise<void> {
        const { prisma, saved } = this;
        for (const [name, value] of [['MODULE_PREVIEW_PM_TENANTS', saved.flag], ['PM_KNOWLEDGE', saved.open]] as const) {
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
        }
        const tenantId = { in: [this.tenantId, this.other] };
        await prisma.knowledgeChunk.deleteMany({ where: { tenantId } });
        await deleteAuditRowsForTenants(prisma, tenantId.in);
        await prisma.tenant.updateMany({ where: { id: tenantId }, data: { deletedAt: new Date() } });
        await prisma.notification.deleteMany({ where: { tenantId } });
        await prisma.notificationOutbox.deleteMany({ where: { tenantId } });
        await prisma.tenantModuleRole.deleteMany({ where: { tenantId } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId } });
        await prisma.tenant.deleteMany({ where: { id: tenantId } });
        await deleteOrgAuditRowsForOrganizations(prisma, [this.orgId]);
        await prisma.organization.deleteMany({ where: { id: this.orgId } });
        await deleteAuditRowsForUsers(prisma, [this.userId]);
        await prisma.user.deleteMany({ where: { id: this.userId } });
        await prisma.$disconnect();
    }

    async project(keyPrefix: string): Promise<string> {
        return (await createProject(this.owner(), { teamId: this.teamId, name: `Project ${keyPrefix}`, keyPrefix })).id;
    }
    async item(title: string, over: { description?: string; projectId?: string; parentId?: string } = {}): Promise<string> {
        return (await createWorkItem(this.owner(), { projectId: this.one, typeId: this.typeId, title, ...over })).id;
    }
    /** A person's edit of an item's title or description, from the version they see. */
    async edit(id: string, text: { title?: string; description?: string }): Promise<void> {
        const { version } = await this.prisma.workItem.findUniqueOrThrow({ where: { id }, select: { version: true } });
        await updateWorkItem(this.owner(), id, text, version);
    }
    async page(title: string, projectId: string | null = this.one, parentId: string | null = null): Promise<string> {
        return (await createPage(this.owner(), { projectId, title, parentId })).id;
    }
    /** A page's body, stored as the collaboration server stores it. */
    async body(pageId: string, ...blocks: string[]): Promise<void> {
        const d = new Y.Doc();
        const content = blocks.map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] }));
        if (!replaceDocContent(d, { type: 'doc', content })) throw new Error('the fixture does not project');
        await storePageContent({ tenantId: this.tenantId, pageId, state: Y.encodeStateAsUpdate(d), auditFor: [] });
    }

    /** The index run of this workspace with the stub, `after` from now; nobody is called next unless the test asks. */
    run(opts: KnowledgeRunOptions & { after?: number } = {}): Promise<KnowledgeRunResult> {
        const { after = 3 * MINUTE, ...rest } = opts;
        const deps = { vectors: createVectorRepository(createPgvectorStore()), embedder: () => ({ ok: true as const, provider: this.embedder }) };
        return runKnowledgeIndex(this.owner(), { deps, wake: async () => {}, clock: () => new Date(Date.now() + after), ...rest });
    }

    /** Which of these ids have passages, each with the scope of the passages and of their vectors, once. */
    async stored(...ids: string[]): Promise<Array<{ id: string; scope: string | null; vectorScope: string | null }>> {
        return this.prisma.$queryRaw`
            SELECT DISTINCT c."sourceId" AS "id", c."moduleScopeId" AS "scope", e."moduleScopeId" AS "vectorScope"
              FROM "KnowledgeChunk" c JOIN "KnowledgeChunkEmbedding" e ON e."chunkId" = c."id"
             WHERE c."sourceId" = ANY(${ids}) ORDER BY 1`;
    }

    /** Say that the index has everything as it is now. */
    async settleAll(): Promise<void> {
        await this.prisma.$executeRaw`UPDATE pm."KnowledgeSource" SET "dueAt" = NULL, "indexedAt" = now(), "revision" = coalesce("revision", 'test') WHERE "tenantId" = ${this.tenantId}`;
    }

    /** The ids of the texts due: a comment's own, else its record's. */
    async dueIds(): Promise<string[]> {
        const rows = await this.prisma.knowledgeSource.findMany({ where: { tenantId: this.tenantId, dueAt: { not: null } }, select: { workItemId: true, pageId: true, commentId: true } });
        return rows.map((r) => (r.commentId ?? r.workItemId ?? r.pageId)!).sort();
    }

    /** What `act` makes due, on an index that had everything. */
    async marksOf(act: () => Promise<unknown>): Promise<string[]> {
        await this.settleAll();
        await act();
        return this.dueIds();
    }
}
