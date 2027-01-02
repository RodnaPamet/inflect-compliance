'use client';

/**
 * How a page's references are drawn (Islestone module A26c; Islestone's
 * `references.tsx`, sub-phase 4.1c, same licensor; its owner decisions 353 and
 * 354). A node stores an id and nothing else; its view shows what the reader
 * may see NOW:
 *
 *   - a person: `@` and their current name; a chip only once the page has
 *     recorded the mention, else plain text; "@Unknown person" for somebody
 *     who is no member;
 *   - a work-item chip and embed: its current key, title and state (the embed
 *     adds the assignee, the due date and the review), or "No access";
 *   - a page link: the page's current title, or "No access".
 *
 * `ReferenceProvider` reads every id the document names, again on each change,
 * and hands the answers to the views, which Tiptap renders inside the editor's
 * React tree. The live editor and a stored page share all of it.
 */
import { NodeViewWrapper, type Editor, type NodeViewProps } from '@tiptap/react';
import { useTranslations } from 'next-intl';
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';

import { formatDate } from '@inflect/ui/lib/format-date';
import Link from '@/components/pm/links';
import { ReviewBadge, StateBadge } from '@/components/pm/work-items/badges';
import { memberLabel, useMembers } from '@/components/pm/work-items/data/use-work-config';
import type { PageRefData } from '@/lib/pm/pages/types';
import type { WorkItemRef } from '@/lib/pm/work-items/refs';
import { useTenantHref } from '@/lib/tenant-context-provider';

import { usePageMentions, usePageRefs, useWorkItemRefs } from './use-page-references';

interface ReferenceData {
    /** A member's name, or null for somebody who is none (or before the roster is read). */
    nameOf: (userId: string) => string | null;
    recorded: ReadonlySet<string>;
    items: ReadonlyMap<string, WorkItemRef>;
    pages: ReadonlyMap<string, PageRefData>;
}

const ReferenceContext = createContext<ReferenceData>({ nameOf: () => null, recorded: new Set(), items: new Map(), pages: new Map() });

interface NamedIds {
    items: string[];
    pages: string[];
    people: string[];
}

const NOTHING: NamedIds = { items: [], pages: [], people: [] };
const KIND_OF: Readonly<Record<string, keyof NamedIds>> = { workItemMention: 'items', workItemEmbed: 'items', pageLink: 'pages', personMention: 'people' };

/** The ids a document names, by kind, once each. */
export function referenceIdsOf(editor: Editor): NamedIds {
    const found = { items: new Set<string>(), pages: new Set<string>(), people: new Set<string>() };
    editor.state.doc.descendants((node) => {
        const kind = KIND_OF[node.type.name];
        if (kind && typeof node.attrs.id === 'string') found[kind].add(node.attrs.id);
    });
    return { items: [...found.items].sort(), pages: [...found.pages].sort(), people: [...found.people].sort() };
}

const same = (a: NamedIds, b: NamedIds) => JSON.stringify(a) === JSON.stringify(b);

export function ReferenceProvider({ editor, pageId, children }: { editor: Editor | null; pageId: string; children: ReactNode }) {
    const [ids, setIds] = useState<NamedIds>(NOTHING);
    useEffect(() => {
        if (!editor) return undefined;
        const refresh = () => {
            const next = referenceIdsOf(editor);
            setIds((current) => (same(current, next) ? current : next));
        };
        refresh();
        editor.on('update', refresh);
        editor.on('create', refresh);
        return () => {
            editor.off('update', refresh);
            editor.off('create', refresh);
        };
    }, [editor]);
    const items = useWorkItemRefs(ids.items);
    const pages = usePageRefs(ids.pages);
    const recorded = usePageMentions(pageId, ids.people);
    const { byId } = useMembers(ids.people.length > 0 || ids.items.length > 0);
    const value = useMemo<ReferenceData>(() => ({ nameOf: (id) => memberLabel(byId.get(id)), recorded, items, pages }), [byId, recorded, items, pages]);
    return <ReferenceContext.Provider value={value}>{children}</ReferenceContext.Provider>;
}

const idOf = (node: NodeViewProps['node']): string => (typeof node.attrs.id === 'string' ? node.attrs.id : '');

/** What stands for a reference that is not a link: it is being read, or the reader may not see it. */
function Unlinked({ reading, noAccess }: { reading: boolean; noAccess: string }) {
    const tWait = useTranslations('modules.pm.pages.editor.refs');
    return <span className="pm-page-ref pm-page-ref-none">{reading ? tWait('loading') : noAccess}</span>;
}

export function PersonMentionView({ node }: NodeViewProps) {
    const tPerson = useTranslations('modules.pm.itemText');
    const { nameOf, recorded } = useContext(ReferenceContext);
    const id = idOf(node);
    const name = nameOf(id);
    const chip = name !== null && recorded.has(id);
    return (
        <NodeViewWrapper as="span" className={chip ? 'pm-page-ref' : name ? undefined : 'text-content-muted'} data-person-mention={chip ? 'recorded' : 'text'}>
            @{name ?? tPerson('unknownPerson')}
        </NodeViewWrapper>
    );
}

export function WorkItemMentionView({ node }: NodeViewProps) {
    const tChip = useTranslations('modules.pm.pages.editor.refs');
    const tenantHref = useTenantHref();
    const ref = useContext(ReferenceContext).items.get(idOf(node));
    return (
        <NodeViewWrapper as="span" data-work-item-mention="">
            {ref?.access === 'read' ? (
                <Link href={tenantHref(`/pm/work-items/${encodeURIComponent(ref.key)}`)} className="pm-page-ref" title={`${ref.key} ${ref.title} · ${ref.stateName}`}>
                    {ref.key} {ref.title}
                </Link>
            ) : (
                <Unlinked reading={!ref} noAccess={tChip('noAccess')} />
            )}
        </NodeViewWrapper>
    );
}

export function WorkItemEmbedView({ node }: NodeViewProps) {
    const tEmbed = useTranslations('modules.pm.pages.editor.refs');
    const tenantHref = useTenantHref();
    const { items, nameOf } = useContext(ReferenceContext);
    const ref = items.get(idOf(node));
    return (
        <NodeViewWrapper as="div" className="pm-page-embed" data-work-item-embed="" contentEditable={false}>
            {ref?.access === 'read' ? (
                <>
                    <Link href={tenantHref(`/pm/work-items/${encodeURIComponent(ref.key)}`)}>
                        {ref.key} {ref.title}
                    </Link>
                    <div className="flex flex-wrap items-center gap-tight text-xs text-content-muted">
                        <StateBadge name={ref.stateName} category={ref.stateCategory} />
                        <span>{ref.assigneeId ? tEmbed('assignedTo', { name: nameOf(ref.assigneeId) ?? tEmbed('somebody') }) : tEmbed('unassigned')}</span>
                        {ref.dueDate && <span>{tEmbed('due', { date: formatDate(ref.dueDate) })}</span>}
                        <ReviewBadge review={ref.review} />
                    </div>
                </>
            ) : (
                <Unlinked reading={!ref} noAccess={tEmbed('noAccessItem')} />
            )}
        </NodeViewWrapper>
    );
}

export function PageLinkView({ node }: NodeViewProps) {
    const tPage = useTranslations('modules.pm.pages.editor.refs');
    const tenantHref = useTenantHref();
    const ref = useContext(ReferenceContext).pages.get(idOf(node));
    return (
        <NodeViewWrapper as="span" data-page-link="">
            {ref?.access === 'read' ? (
                <Link href={tenantHref(`/pm/pages/${encodeURIComponent(ref.id)}`)} className="pm-page-ref">
                    {ref.title}
                </Link>
            ) : (
                <Unlinked reading={!ref} noAccess={tPage('noAccess')} />
            )}
        </NodeViewWrapper>
    );
}
