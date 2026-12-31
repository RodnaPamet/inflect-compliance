'use client';

/**
 * A PM work item's text, shown (Islestone module A12d; Islestone's
 * `RichText.tsx` and `ItemRichText`, same licensor; its owner decisions 131,
 * 340 and 368): its description, its comments and the marked answer.
 *
 * The stored item-text document is walked with one element per node and mark
 * of the set (`src/lib/pm/item-text.ts`); a node outside it renders nothing,
 * and nothing is ever set as HTML. Islestone walks it with
 * `@tiptap/static-renderer`, which this repository does not carry.
 *
 *   - A person's mention is a chip only when the source's `Mention` rows name
 *     them (`mentions`, from the server); any other is their name as text, or
 *     "Unknown person" for someone who is no member.
 *   - An agent's is a chip only for the agent the comment asked (`askedAgent`,
 *     from the server, 6.3d), whose name comes with it; any other is "Unknown
 *     agent" as text.
 *   - A link opens in a new tab, and only while its target passes the
 *     module's schemes.
 *   - A work-item key whose prefix is one of the workspace's projects links
 *     to its item, but not inside a link or code.
 */
import { Heading } from '@inflect/ui/components/ui/typography';
import { useTranslations } from 'next-intl';
import { Fragment, useMemo, type ReactNode } from 'react';

import Link from '@/components/pm/links';
import type { AskedAgent } from '@/lib/pm/delegate/types';
import type { ItemTextDocument, ItemTextMark, ItemTextNode } from '@/lib/pm/item-text';
import { segmentKeys } from '@/lib/pm/keys-in-text';
import { isAllowedPageUri } from '@/lib/pm/link-uri';
import { useTenantHref } from '@/lib/tenant-context-provider';

import { useAgentName } from '../agent-name';
import { memberLabel, useMembers, useWorkConfig } from '../work-items/data/use-work-config';
import { ITEM_TEXT_CLASS, PERSON_CHIP_CLASS } from './item-text-styles';

interface Reading {
    /** A person's name, or undefined for someone who is no member. */
    nameOf: (userId: string) => string | undefined;
    recorded: ReadonlySet<string>;
    unknownPerson: string;
    askedAgent: { id: string; name: string } | null;
    unknownAgent: string;
    isKnownPrefix: (prefix: string) => boolean;
    keyHref: (key: string) => string;
}

function textOf(node: ItemTextNode, read: Reading): ReactNode {
    const text = node.text ?? '';
    if ((node.marks ?? []).some((m) => m.type === 'link' || m.type === 'code')) return text;
    return segmentKeys(text, read.isKnownPrefix).map((s, i) =>
        s.kind === 'text' ? (
            <Fragment key={i}>{s.text}</Fragment>
        ) : (
            <Link key={i} href={read.keyHref(s.key)}>
                {s.key}
            </Link>
        ),
    );
}

function marked(mark: ItemTextMark, inner: ReactNode): ReactNode {
    switch (mark.type) {
        case 'bold':
            return <strong>{inner}</strong>;
        case 'italic':
            return <em>{inner}</em>;
        case 'strike':
            return <s>{inner}</s>;
        case 'code':
            return <code>{inner}</code>;
        case 'link': {
            const href = mark.attrs?.href;
            if (typeof href !== 'string' || !isAllowedPageUri(href)) return inner;
            return (
                <a href={href.trim()} target="_blank" rel="noopener noreferrer nofollow">
                    {inner}
                </a>
            );
        }
        default:
            return inner;
    }
}

function Person({ id, read }: { id: string; read: Reading }) {
    const name = read.nameOf(id);
    const chip = name !== undefined && read.recorded.has(id);
    return (
        <span className={chip ? PERSON_CHIP_CLASS : name ? undefined : 'text-content-muted'} data-person-mention={chip ? 'recorded' : 'text'}>
            @{name ?? read.unknownPerson}
        </span>
    );
}

function Agent({ id, read }: { id: string; read: Reading }) {
    const asked = read.askedAgent?.id === id ? read.askedAgent : null;
    return (
        <span className={asked ? PERSON_CHIP_CLASS : 'text-content-muted'} data-agent-chip={asked ? 'asked' : 'text'}>
            @{asked?.name ?? read.unknownAgent}
        </span>
    );
}

function nodeOf(node: ItemTextNode, read: Reading): ReactNode {
    const inside = () => (node.content ?? []).map((child, i) => <Fragment key={i}>{nodeOf(child, read)}</Fragment>);
    switch (node.type) {
        case 'paragraph':
            return <p>{inside()}</p>;
        case 'heading':
            // Under the panel's own headings in the outline; the sizes are `ITEM_TEXT_CLASS`'s in the editor.
            if (node.attrs?.level === 1) return <Heading level={2} as="h4">{inside()}</Heading>;
            if (node.attrs?.level === 2) return <Heading level={3} as="h5">{inside()}</Heading>;
            return <Heading level={3} tone="muted" as="h6">{inside()}</Heading>;
        case 'blockquote':
            return <blockquote>{inside()}</blockquote>;
        case 'bulletList':
            return <ul>{inside()}</ul>;
        case 'orderedList': {
            const start = node.attrs?.start;
            return <ol start={typeof start === 'number' && Number.isInteger(start) && start > 0 ? start : undefined}>{inside()}</ol>;
        }
        case 'listItem':
            return <li>{inside()}</li>;
        case 'codeBlock':
            return (
                <pre>
                    <code>{(node.content ?? []).map((child) => child.text ?? '').join('')}</code>
                </pre>
            );
        case 'horizontalRule':
            return <hr />;
        case 'hardBreak':
            return <br />;
        case 'personMention':
            return typeof node.attrs?.id === 'string' ? <Person id={node.attrs.id} read={read} /> : null;
        case 'agentMention':
            return typeof node.attrs?.id === 'string' ? <Agent id={node.attrs.id} read={read} /> : null;
        case 'text':
            return (node.marks ?? []).reduceRight<ReactNode>((inner, mark) => marked(mark, inner), textOf(node, read));
        default:
            return null;
    }
}

const NOBODY: readonly string[] = [];

export function ItemRichText({
    document,
    mentions = NOBODY,
    askedAgent = null,
    className,
}: {
    document: ItemTextDocument | null;
    mentions?: readonly string[];
    askedAgent?: AskedAgent | null;
    className?: string;
}) {
    const tText = useTranslations('modules.pm.itemText');
    const agentName = useAgentName();
    const { byId } = useMembers();
    const { projects } = useWorkConfig();
    const tenantHref = useTenantHref();
    const read = useMemo<Reading>(() => {
        const prefixes = new Set(projects.map((p) => p.keyPrefix));
        return {
            nameOf: (id) => memberLabel(byId.get(id)) ?? undefined,
            recorded: new Set(mentions),
            unknownPerson: tText('unknownPerson'),
            askedAgent: askedAgent && { id: askedAgent.id, name: agentName(askedAgent) },
            unknownAgent: tText('unknownAgent'),
            isKnownPrefix: (prefix) => prefixes.has(prefix),
            keyHref: (key) => tenantHref(`/pm/work-items/${encodeURIComponent(key)}`),
        };
    }, [byId, mentions, askedAgent, projects, tText, agentName, tenantHref]);
    if (!document) return null;
    return (
        <div className={[ITEM_TEXT_CLASS, className].filter(Boolean).join(' ')}>
            {document.content.map((block, i) => (
                <Fragment key={i}>{nodeOf(block, read)}</Fragment>
            ))}
        </div>
    );
}
