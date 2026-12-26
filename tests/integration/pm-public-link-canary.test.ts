/**
 * THE CANARY of the module's public links (Islestone module 8.4e): what reaches
 * somebody with no account from a workspace full of words that must not?
 *
 * The workspace is the one of `pm-project-canary.test.ts`: every record of its open
 * project says one word (`PLAIN`), every record of its private one another (`MARK`). The
 * open project's page is given a text that points at everything a page can point at. Then
 * a link is opened as an anonymous reader opens it, and what comes back, both the answer
 * and the drawn page, is searched:
 *
 *   - the words that may leave are written down here one by one; the open project's word
 *     anywhere else is a leak, and the private one's is a leak everywhere;
 *   - no id of any record, person, file or workspace is in it, whoever it belongs to;
 *   - a link of the private project or its page, planted as a row because no act makes
 *     one, answers what an address that never was answers.
 */
// A page's look says nothing of a workspace, and no CSS is read outside the DOM project.
jest.mock('@/components/pm/pages/editor/page-text.css', () => ({}));

import { createHash, randomBytes } from 'node:crypto';

import type { PrismaClient } from '@prisma/client';
import { renderToStaticMarkup } from 'react-dom/server';
import * as Y from 'yjs';

import { storePageContent } from '@/app-layer/usecases/pm/page-content-store';
import { makePublicLink } from '@/app-layer/usecases/pm/public-link';
import { openPublicLink } from '@/app-layer/usecases/pm/public-link-read';
import PublicLinkPage from '@/app/pm-share/[token]/page';
import { replaceDocContent } from '@/lib/pm/pages/projection';

import { prismaTestClient } from '../helpers/db';
import { MARK, PLAIN, PmCanaryWorld } from '../helpers/pm-canary-world';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(300_000);

const inTwentyDays = () => new Date(Date.now() + 20 * 86_400_000).toISOString().slice(0, 10);
/** What an id of this database looks like: a cuid or a uuid. Asked besides the ids that are known. */
const AN_ID = /\bc[a-z0-9]{24}\b|\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/;

describeFn('what a public link says of a workspace full of other things', () => {
    const prisma: PrismaClient = prismaTestClient();
    const w = new PmCanaryWorld(prisma);
    let ids: string[] = [];

    beforeAll(async () => {
        await w.build();
        const { open, marked, shared, users } = w;
        const text = (words: string, marks?: unknown[]) => ({ type: 'text', text: words, ...(marks ? { marks } : {}) });
        const line = (...content: unknown[]) => ({ type: 'paragraph', content });
        const ref = (type: string, id: string) => ({ type, attrs: { id } });
        const link = (href: string) => ({ type: 'link', attrs: { href } });
        // Everything a page's text can hold that leads out of it, into both projects.
        const doc = {
            type: 'doc',
            content: [
                { type: 'tableOfContents' },
                { type: 'heading', attrs: { level: 1 }, content: [text(`${PLAIN} heading with `), ref('personMention', users.member)] },
                { type: 'heading', attrs: { level: 2 }, content: [text(`https://app.example.com/t/${w.tenantId}/pm/items/${open.key}`, [link(`/t/${w.tenantId}/pm/items/${open.key}`)])] },
                line(text(`${PLAIN} page text `), ref('personMention', users.member), ref('workItemMention', open.workItemId!), ref('workItemMention', marked.workItemId!), ref('pageLink', open.sketchId!), ref('pageLink', marked.pageId!)),
                ref('workItemEmbed', open.waitsId!),
                ref('workItemEmbed', marked.waitsId!),
                line(text('the plan', [link(`/t/${w.tenantId}/pm/pages/${marked.pageId}`)]), text(' and the norm', [link('https://standards.example.org/7')])),
                { type: 'image', attrs: { attachmentId: open.pageAttachmentId } },
                { type: 'image', attrs: { attachmentId: marked.pageAttachmentId } },
                { type: 'image', attrs: { attachmentId: open.attachmentId } },
            ],
        };
        // The store keeps an image whose file is the page's own and embedded, and drops the other two before a reader could meet them.
        await prisma.attachment.update({ where: { id: open.pageAttachmentId! }, data: { placement: 'EMBEDDED' } });
        const y = new Y.Doc();
        if (!replaceDocContent(y, doc as never)) throw new Error('the page text does not project');
        await storePageContent({ tenantId: w.tenantId, pageId: open.pageId!, state: Y.encodeStateAsUpdate(y), auditFor: [] });
        ids = [w.tenantId, ...[open, marked, shared, users].flatMap((of) => Object.values(of) as string[])].filter((v) => typeof v === 'string' && v.length > 8);
        // The world writes a link for each project and page itself; one is made here as a person makes it.
        await prisma.publicLink.deleteMany({ where: { tenantId: w.tenantId, OR: [{ projectId: open.projectId }, { pageId: open.pageId }] } });
    });
    afterAll(async () => {
        await w.end();
    });

    /** What an anonymous reader gets of a link made now: the answer, and the page drawn from it. */
    async function read(of: { projectId: string } | { pageId: string }) {
        const { address } = await makePublicLink(w.as('owner'), of, { lastDay: inTwentyDays() });
        const token = address.slice(address.lastIndexOf('/') + 1);
        const opened = await openPublicLink(token);
        const html = renderToStaticMarkup(await PublicLinkPage({ params: Promise.resolve({ token }) }));
        return { opened, html, said: `${JSON.stringify(opened)}\n${html}` };
    }

    /** Everything of the workspace that is in a text besides the words that may be. */
    function leaks(said: string, mayBe: readonly string[]): string[] {
        const rest = mayBe.reduce((left, words) => left.replaceAll(words, ''), said);
        return [...[MARK, MARK.toUpperCase(), PLAIN, PLAIN.toUpperCase(), 'The member', '@example.com', '/t/', 'storageKey'].filter((word) => rest.includes(word)), ...ids.filter((id) => rest.includes(id)), ...(rest.match(AN_ID) ?? [])];
    }

    it('says of a roadmap the name, the dates and the milestones, and nothing else', async () => {
        const { opened, html, said } = await read({ projectId: w.open.projectId! });
        const [milestone] = await prisma.milestone.findMany({ where: { id: w.open.milestoneId! }, select: { dueDate: true } });
        expect(opened?.view).toEqual({
            shows: 'roadmap',
            name: `${PLAIN} project`,
            planned: { start: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), end: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) },
            due: null,
            milestones: [{ name: `${PLAIN} milestone`, due: milestone!.dueDate!.toISOString().slice(0, 10), state: 'started' }],
        });
        expect(html).toContain(`${PLAIN} milestone`);
        expect(leaks(said, [`${PLAIN} project`, `${PLAIN} milestone`])).toEqual([]);
    });

    it('says of a page its title and its own words, and of what they point at only what it is', async () => {
        const { opened, html, said } = await read({ pageId: w.open.pageId! });
        const person = { is: 'reference', to: 'person' };
        const item = { is: 'reference', to: 'workItem' };
        const page = { is: 'reference', to: 'page' };
        const address = { is: 'reference', to: 'address' };
        const heading = { is: 'text', text: `${PLAIN} heading with ` };
        expect(opened?.view).toEqual({
            shows: 'page',
            title: `${PLAIN} page`,
            blocks: [
                { is: 'contents', headings: [{ level: 1, anchor: 'h-1', content: [heading, person] }, { level: 2, anchor: 'h-2', content: [address] }] },
                { is: 'heading', level: 1, anchor: 'h-1', content: [heading, person] },
                { is: 'heading', level: 2, anchor: 'h-2', content: [address] },
                { is: 'paragraph', content: [{ is: 'text', text: `${PLAIN} page text ` }, person, item, item, page, page] },
                item,
                item,
                { is: 'paragraph', content: [{ is: 'text', text: 'the plan' }, { is: 'text', text: ' and the norm', href: 'https://standards.example.org/7' }] },
                // The page's own file, which is no picture. Its name is not said.
                { is: 'missingPicture' },
            ],
        });
        expect(html).toContain(`${PLAIN} page text`);
        expect(leaks(said, [`${PLAIN} page text`, `${PLAIN} page`, `${PLAIN} heading`])).toEqual([]);
    });

    it('has teeth: the same search finds a word, a name and an id that are planted', () => {
        expect(leaks(`${PLAIN} project ${PLAIN} item`, [`${PLAIN} project`])).toEqual([PLAIN]);
        expect(leaks(`x ${w.users.member} The member`, [])).toEqual(expect.arrayContaining(['The member', w.users.member]));
        expect(leaks(`x ${w.open.workItemId}`, [])).toContain(w.open.workItemId);
        expect(ids.length).toBeGreaterThan(80);
    });

    it('says nothing of the private project and its page, though a row names each', async () => {
        for (const of of [{ projectId: w.marked.projectId! }, { pageId: w.marked.pageId! }]) {
            const token = randomBytes(32).toString('base64url');
            const moved = await prisma.publicLink.updateMany({ where: { tenantId: w.tenantId, ...of }, data: { tokenHash: createHash('sha256').update(token).digest('hex') } });
            expect(moved.count).toBe(1);
            expect(await openPublicLink(token)).toBeNull();
        }
    });
});
