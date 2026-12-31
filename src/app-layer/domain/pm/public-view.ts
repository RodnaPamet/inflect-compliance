/**
 * WHAT A PUBLIC LINK SAYS (Islestone module 8.4e; plan 4.3 of phase 8): the whole of what
 * leaves the workspace when somebody opens one, field by field.
 *
 * A public page is not a person's page with parts taken out. It is made here, from
 * nothing, by naming what may stand in it, so that a field added to a project or a kind
 * of block added to a page's text stays inside until somebody writes it down here.
 * Every object below is strict: `publicViewOf` parses the finished answer with it, and an
 * answer that holds anything more is refused, not trimmed.
 *
 *   - A ROADMAP says the project's name, its planned dates, its due date, and its
 *     milestones: a name, a date, and whether each is planned, started or done. No work
 *     item, no count, no person, no team, and nothing that says "late".
 *   - A PAGE says its title and its own text. Whatever points out of the page is said by
 *     what it is and never by what it is called: a person, a work item, another page. A
 *     picture is named by a word that means nothing without the link. No project, no
 *     subpage, no comment, no date, no author.
 *
 * No id of any record is in it. Pure and client-safe.
 */
import { z } from 'zod';

import { isAllowedPageUri } from '@/lib/pm/link-uri';
import { textOfNode, type PageJsonNode } from '@/lib/pm/pages/markdown';

/** The deepest nesting that is shown; a page's own projection stops at 48. */
const MAX_DEPTH = 48;

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** What something that leads out of a page is, in place of its name. */
export const PUBLIC_REFERENCES = ['person', 'workItem', 'page', 'address'] as const;
export type PublicReference = (typeof PUBLIC_REFERENCES)[number];

const styles = ['bold', 'italic', 'strike', 'code'] as const;
type Style = (typeof styles)[number];

const inlineSchema = z.discriminatedUnion('is', [
    z.strictObject({ is: z.literal('text'), text: z.string(), styles: z.array(z.enum(styles)).optional(), href: z.string().optional() }),
    z.strictObject({ is: z.literal('break') }),
    z.strictObject({ is: z.literal('reference'), to: z.enum(PUBLIC_REFERENCES) }),
]);
export type PublicInline = z.infer<typeof inlineSchema>;

export type PublicBlock =
    | { is: 'paragraph'; content: PublicInline[] }
    | { is: 'heading'; level: 1 | 2 | 3; anchor: string; content: PublicInline[] }
    | { is: 'list'; ordered: boolean; start?: number; items: PublicBlock[][] }
    | { is: 'quote'; blocks: PublicBlock[] }
    | { is: 'code'; text: string }
    | { is: 'rule' }
    | { is: 'table'; rows: PublicCell[][] }
    | { is: 'toggle'; summary: PublicInline[]; blocks: PublicBlock[] }
    | { is: 'callout'; tone: 'info' | 'success' | 'warning' | 'danger'; blocks: PublicBlock[] }
    | { is: 'contents'; headings: PublicContentsEntry[] }
    | { is: 'reference'; to: PublicReference }
    | { is: 'picture'; ref: string; width?: number; height?: number }
    | { is: 'missingPicture' };
/** A heading in a list of contents: its words as the heading itself says them, with no link and no style of their own. */
export interface PublicContentsEntry {
    level: 1 | 2 | 3;
    anchor: string;
    content: PublicInline[];
}
export interface PublicCell {
    header: boolean;
    colspan?: number;
    rowspan?: number;
    align?: 'left' | 'center' | 'right';
    blocks: PublicBlock[];
}

const level = z.union([z.literal(1), z.literal(2), z.literal(3)]);
/** An anchor counts the page's headings; the id the editor gave a heading stays inside. */
const anchor = z.string().regex(/^h-\d{1,6}$/);
const inlines = z.array(inlineSchema);
const blocksSchema: z.ZodType<PublicBlock[]> = z.lazy(() => z.array(blockSchema));
const blockSchema: z.ZodType<PublicBlock> = z.lazy(() =>
    z.discriminatedUnion('is', [
        z.strictObject({ is: z.literal('paragraph'), content: inlines }),
        z.strictObject({ is: z.literal('heading'), level, anchor, content: inlines }),
        z.strictObject({ is: z.literal('list'), ordered: z.boolean(), start: z.number().int().optional(), items: z.array(blocksSchema) }),
        z.strictObject({ is: z.literal('quote'), blocks: blocksSchema }),
        z.strictObject({ is: z.literal('code'), text: z.string() }),
        z.strictObject({ is: z.literal('rule') }),
        z.strictObject({ is: z.literal('table'), rows: z.array(z.array(cellSchema)) }),
        z.strictObject({ is: z.literal('toggle'), summary: inlines, blocks: blocksSchema }),
        z.strictObject({ is: z.literal('callout'), tone: z.enum(['info', 'success', 'warning', 'danger']), blocks: blocksSchema }),
        z.strictObject({ is: z.literal('contents'), headings: z.array(z.strictObject({ level, anchor, content: inlines })) }),
        z.strictObject({ is: z.literal('reference'), to: z.enum(PUBLIC_REFERENCES) }),
        z.strictObject({ is: z.literal('picture'), ref: z.string().regex(/^[A-Za-z0-9_-]{22}$/), width: z.number().int().positive().optional(), height: z.number().int().positive().optional() }),
        z.strictObject({ is: z.literal('missingPicture') }),
    ]),
);
const cellSchema: z.ZodType<PublicCell> = z.lazy(() =>
    z.strictObject({
        header: z.boolean(),
        colspan: z.number().int().min(2).optional(),
        rowspan: z.number().int().min(2).optional(),
        align: z.enum(['left', 'center', 'right']).optional(),
        blocks: blocksSchema,
    }),
);

export const PUBLIC_MILESTONE_STATES = ['planned', 'started', 'done'] as const;
export type PublicMilestoneState = (typeof PUBLIC_MILESTONE_STATES)[number];

const roadmapSchema = z.strictObject({
    shows: z.literal('roadmap'),
    name: z.string(),
    /** The project's planned first and last day, as its bar on the module's roadmap; null while nothing in it is dated. */
    planned: z.strictObject({ start: day, end: day }).nullable(),
    due: day.nullable(),
    milestones: z.array(z.strictObject({ name: z.string(), due: day.nullable(), state: z.enum(PUBLIC_MILESTONE_STATES) })),
});
const pageSchema = z.strictObject({ shows: z.literal('page'), title: z.string(), blocks: blocksSchema });

/** The whole answer of a public link. */
export const PublicViewSchema = z.discriminatedUnion('shows', [roadmapSchema, pageSchema]);
export type PublicView = z.infer<typeof PublicViewSchema>;
export type PublicRoadmapView = Extract<PublicView, { shows: 'roadmap' }>;
export type PublicPageView = Extract<PublicView, { shows: 'page' }>;

/** The last thing asked of an answer before it leaves: that it holds what is named above and nothing else. */
export const publicViewOf = (view: PublicView): PublicView => PublicViewSchema.parse(view);

/** A milestone by its items: done when every one is, started when one is or was. */
export function publicMilestoneState(progress: { readonly scope: number; readonly done: number; readonly started: number }): PublicMilestoneState {
    if (progress.scope > 0 && progress.done === progress.scope) return 'done';
    return progress.done > 0 || progress.started > 0 ? 'started' : 'planned';
}

// ─── A page's text ────────────────────────────────────────────────────────

/** A picture that may be shown: its name in the link's own address, and its size, so that the text does not jump as it loads. */
export interface PublicPicture {
    readonly ref: string;
    readonly width: number | null;
    readonly height: number | null;
}

export interface PublicPageInput {
    readonly title: string;
    /** The page's stored projection; null while nobody has written in it. */
    readonly doc: PageJsonNode | null;
    /** The picture of an embedded file, by the file's id; undefined for one that may not be shown. */
    readonly pictureOf: (attachmentId: string) => PublicPicture | undefined;
    /** The deployment's own address: a link into it is not shown as one. */
    readonly ownOrigin: string | null;
}

/** The embedded files a text names, each once, in its order: the only ones a link ever opens. */
export function picturesIn(doc: PageJsonNode | null): string[] {
    const out = new Set<string>();
    const visit = (node: PageJsonNode, depth: number) => {
        if (depth > MAX_DEPTH) return;
        const id = node.type === 'image' ? node.attrs?.attachmentId : undefined;
        if (typeof id === 'string') out.add(id);
        for (const child of node.content ?? []) visit(child, depth + 1);
    };
    if (doc) visit(doc, 0);
    return [...out];
}

const originOf = (address: string | null): string | null => {
    try {
        return address ? new URL(address).host.toLowerCase() : null;
    } catch {
        return null;
    }
};

/**
 * Where a link of the text may lead from a public page: a web, mail or phone address that
 * is not this product's own. One into the product (a path, or its own host) names a
 * workspace and a record, and leads somebody outside to a sign-in page.
 */
function publicHref(raw: unknown, ownHost: string | null): string | null {
    if (!isAllowedPageUri(raw)) return null;
    const href = (raw as string).trim();
    if (href.startsWith('/')) return null;
    if (/^(?:mailto|tel):/i.test(href)) return href;
    try {
        const url = new URL(href);
        return (url.protocol === 'https:' || url.protocol === 'http:') && url.host.toLowerCase() !== ownHost ? url.href : null;
    } catch {
        return null;
    }
}

class PageReader {
    private headings = 0;
    private readonly ownHost: string | null;
    /** The page's headings, read before its text so that a list of contents may stand above them. */
    private readonly contents: PublicContentsEntry[] = [];

    constructor(private readonly input: PublicPageInput) {
        this.ownHost = originOf(input.ownOrigin);
        const visit = (node: PageJsonNode, depth: number) => {
            if (depth > MAX_DEPTH) return;
            if (node.type === 'heading') {
                const content = this.inlines(node.content);
                if (says(content)) this.contents.push({ level: levelOf(node), anchor: `h-${this.contents.length + 1}`, content: content.map(wordsOnly) });
            }
            for (const child of node.content ?? []) visit(child, depth + 1);
        };
        if (input.doc) visit(input.doc, 0);
    }

    read(): PublicBlock[] {
        return this.blocks(this.input.doc?.content, 1);
    }

    private blocks(nodes: readonly PageJsonNode[] | undefined, depth: number): PublicBlock[] {
        if (depth > MAX_DEPTH) return [];
        return (nodes ?? []).flatMap((node) => this.block(node, depth) ?? []);
    }

    /** A block this file does not know is left out: it joins by being named here. */
    private block(node: PageJsonNode, depth: number): PublicBlock | null {
        const inside = () => this.blocks(node.content, depth + 1);
        switch (node.type) {
            case 'paragraph':
                return { is: 'paragraph', content: this.inlines(node.content) };
            case 'heading': {
                const content = this.inlines(node.content);
                // One without a word is an empty line: a heading that says nothing is one more stop for whoever listens to the page.
                return says(content) ? { is: 'heading', level: levelOf(node), anchor: `h-${++this.headings}`, content } : { is: 'paragraph', content: [] };
            }
            case 'bulletList':
            case 'orderedList': {
                const start = node.type === 'orderedList' ? Number(node.attrs?.start ?? 1) : 1;
                return {
                    is: 'list',
                    ordered: node.type === 'orderedList',
                    ...(Number.isInteger(start) && start !== 1 ? { start } : {}),
                    items: (node.content ?? []).filter((item) => item.type === 'listItem').map((item) => this.blocks(item.content, depth + 2)),
                };
            }
            case 'blockquote':
                return { is: 'quote', blocks: inside() };
            case 'codeBlock':
                return { is: 'code', text: textOfNode(node) };
            case 'horizontalRule':
                return { is: 'rule' };
            case 'table':
                return { is: 'table', rows: (node.content ?? []).filter((row) => row.type === 'tableRow').map((row) => this.cells(row, depth + 2)) };
            case 'details':
                return {
                    is: 'toggle',
                    summary: this.inlines(node.content?.find((c) => c.type === 'detailsSummary')?.content),
                    blocks: this.blocks(node.content?.find((c) => c.type === 'detailsContent')?.content, depth + 2),
                };
            case 'callout':
                return { is: 'callout', tone: toneOf(node.attrs?.tone), blocks: inside() };
            case 'tableOfContents':
                return { is: 'contents', headings: this.contents };
            case 'workItemEmbed':
                return { is: 'reference', to: 'workItem' };
            case 'image': {
                const id = node.attrs?.attachmentId;
                const picture = typeof id === 'string' ? this.input.pictureOf(id) : undefined;
                if (!picture) return { is: 'missingPicture' };
                return { is: 'picture', ref: picture.ref, ...(picture.width && picture.height ? { width: picture.width, height: picture.height } : {}) };
            }
            default:
                return null;
        }
    }

    private cells(row: PageJsonNode, depth: number): PublicCell[] {
        return (row.content ?? [])
            .filter((cell) => cell.type === 'tableCell' || cell.type === 'tableHeader')
            .map((cell) => {
                const span = (name: 'colspan' | 'rowspan') => {
                    const n = Number(cell.attrs?.[name] ?? 1);
                    return Number.isInteger(n) && n > 1 ? { [name]: n } : {};
                };
                const align = cell.attrs?.align;
                return {
                    header: cell.type === 'tableHeader',
                    ...span('colspan'),
                    ...span('rowspan'),
                    ...(align === 'left' || align === 'center' || align === 'right' ? { align } : {}),
                    blocks: this.blocks(cell.content, depth + 1),
                };
            });
    }

    private inlines(nodes: readonly PageJsonNode[] | undefined): PublicInline[] {
        return (nodes ?? []).flatMap((node): PublicInline[] => {
            switch (node.type) {
                case 'text':
                    return node.text ? [this.text(node.text, node.marks ?? [])] : [];
                case 'hardBreak':
                    return [{ is: 'break' }];
                case 'personMention':
                    return [{ is: 'reference', to: 'person' }];
                case 'workItemMention':
                    return [{ is: 'reference', to: 'workItem' }];
                case 'pageLink':
                    return [{ is: 'reference', to: 'page' }];
                default:
                    return [];
            }
        });
    }

    private text(text: string, marks: NonNullable<PageJsonNode['marks']>): PublicInline {
        const link = marks.find((m) => m.type === 'link');
        const href = link ? publicHref(link.attrs?.href, this.ownHost) : null;
        // A link into the product whose words are the address itself, with its `https://` or without, would say what the link no longer does.
        if (link && !href && (/^\s*(?:\/|[a-z][a-z0-9+.-]*:\/\/)/i.test(text) || (this.ownHost !== null && text.toLowerCase().includes(this.ownHost)))) return { is: 'reference', to: 'address' };
        const own = styles.filter((s: Style) => marks.some((m) => m.type === s));
        return { is: 'text', text, ...(own.length > 0 ? { styles: own } : {}), ...(href ? { href } : {}) };
    }
}

/** Whether anything is there to read. */
const says = (content: readonly PublicInline[]): boolean => content.some((c) => c.is === 'reference' || (c.is === 'text' && c.text.trim() !== ''));

/** What a heading says, for a list of contents, where the whole line is the link. */
const wordsOnly = (inline: PublicInline): PublicInline => (inline.is === 'text' ? { is: 'text', text: inline.text } : inline.is === 'break' ? { is: 'text', text: ' ' } : inline);

function levelOf(node: PageJsonNode): 1 | 2 | 3 {
    const n = Number(node.attrs?.level);
    return n === 2 || n === 3 ? n : 1;
}

function toneOf(raw: unknown): 'info' | 'success' | 'warning' | 'danger' {
    return raw === 'success' || raw === 'warning' || raw === 'danger' ? raw : 'info';
}

/** One page as anyone with its link reads it. */
export function publicPageView(input: PublicPageInput): PublicPageView {
    return { shows: 'page', title: input.title, blocks: new PageReader(input).read() };
}
