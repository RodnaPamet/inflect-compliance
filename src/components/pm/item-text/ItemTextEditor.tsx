'use client';

/**
 * The PM module's item-text editor (Islestone module A12d; Islestone's
 * `ItemTextEditor.tsx` and the item-text part of its `EditorToolbar.tsx`, same
 * licensor, both from this repository's `RichTextEditor.tsx`): what a person
 * writes a work item's description or a comment in.
 *
 * It holds the item-text set and nothing else (`itemTextSchemaExtensions`),
 * with Tiptap's own undo; `@` picks a person (`./person-suggestion.ts`);
 * `Mod-Enter` submits. An agent stands only in the text the caller lets hold it
 * (`agents`, 6.3d): one pasted into any other is left out, as the server would.
 * A new comment that may ask one (`onAgentsWanted`) offers them after the people,
 * while its text names none.
 * Its value is the editor's JSON document, which the server validates and
 * sanitises. The caller gives a new `key` to start it over.
 *
 * Loaded when a person starts writing (`./ItemTextBox.tsx`), never with a view.
 */
import { EditorContent, NodeViewWrapper, ReactNodeViewRenderer, useEditor, useEditorState, type Editor, type NodeViewProps } from '@tiptap/react';
import Placeholder from '@tiptap/extension-placeholder';
import { Fragment as PMFragment, Slice, type Node as PMNode } from '@tiptap/pm/model';
import { Bold, Code, Heading1, Heading2, Heading3, Italic, Link as LinkIcon, List, ListOrdered, Quote, SeparatorHorizontal, SquareCode, Strikethrough } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { createContext, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';

import { Card } from '@/components/ui/card';
import type { ItemTextDocument } from '@/lib/pm/item-text';
import { AgentMention, itemTextSchemaExtensions, PersonMention } from '@/lib/pm/item-text-schema';
import { isAllowedPageUri } from '@/lib/pm/link-uri';
import { agentIdsOf } from '@/lib/pm/mention-token';

import { ITEM_TEXT_CLASS, PERSON_CHIP_CLASS } from './item-text-styles';
import { PersonPickList } from './PersonPickList';
import { findPeople, PersonSuggestion, refind, type PersonOption, type PersonPickState } from './person-suggestion';

export interface ItemTextEditorProps {
    id?: string;
    /** The document to start from (an edit), or none. */
    initial: ItemTextDocument | null;
    /** Called with the editor's document on every change. */
    onChange: (doc: ItemTextDocument) => void;
    /** `Mod-Enter`. */
    onSubmit?: () => void;
    /** The people `@` may name; none where a text mentions nobody. */
    people: readonly PersonOption[];
    /** The agents this text may hold (6.3d): of a comment being edited the one it asked, of a new one those that can be asked now. */
    agents?: readonly PersonOption[];
    /** Given where `@` offers `agents` too: called when the person first writes an `@`, for the caller to read them then. */
    onAgentsWanted?: () => void;
    /** The text box's accessible name. */
    label: string;
    placeholder?: string;
    autoFocus?: boolean;
}

const NamesContext = createContext<{ people: ReadonlyMap<string, string>; agents: ReadonlyMap<string, string> }>({ people: new Map(), agents: new Map() });
const NO_AGENTS: readonly PersonOption[] = [];
const namesOf = (options: readonly PersonOption[]) => new Map(options.map((o) => [o.id, o.label]));

/** A person, or an agent, in the text being written, by the name they have now. */
function DraftMention({ node }: NodeViewProps) {
    const tMention = useTranslations('modules.pm.itemText');
    const { people, agents } = useContext(NamesContext);
    const isAgent = node.type.name === AgentMention.name;
    const name = typeof node.attrs.id === 'string' ? (isAgent ? agents : people).get(node.attrs.id) : undefined;
    return (
        <NodeViewWrapper as="span" className={PERSON_CHIP_CLASS}>
            @{name ?? tMention(isAgent ? 'unknownAgent' : 'unknownPerson')}
        </NodeViewWrapper>
    );
}

const DRAFTED = [PersonMention, AgentMention].map((mention) => mention.extend({ addNodeView: () => ReactNodeViewRenderer(DraftMention) }));

const agentsIn = (doc: PMNode): string[] => agentIdsOf(doc.toJSON() as ItemTextDocument);

/** What was pasted or dropped, without the agents the text may not hold. */
function withoutAgents(slice: Slice, keeps: (agentId: string) => boolean): Slice {
    const kept = (content: PMFragment): PMFragment => {
        const out: PMNode[] = [];
        content.forEach((node) => {
            if (node.type.name !== AgentMention.name) out.push(node.isLeaf ? node : node.copy(kept(node.content)));
            else if (keeps(String(node.attrs.id))) out.push(node);
        });
        return PMFragment.fromArray(out);
    };
    return new Slice(kept(slice.content), slice.openStart, slice.openEnd);
}

export function ItemTextEditor({ id, initial, onChange, onSubmit, people, agents = NO_AGENTS, onAgentsWanted, label, placeholder = '', autoFocus = false }: ItemTextEditorProps) {
    const listId = useId();
    const [pick, setPick] = useState<PersonPickState | null>(null);
    const [mentioned, setMentioned] = useState(false);
    const offersAgents = onAgentsWanted !== undefined;
    // The extensions are built once per editor; what they call changes, so they read the latest.
    const latest = useRef({ people, agents, offersAgents, onAgentsWanted, onChange, onSubmit });
    useEffect(() => {
        latest.current = { people, agents, offersAgents, onAgentsWanted, onChange, onSubmit };
    });
    useEffect(() => {
        if (mentioned && offersAgents) latest.current.onAgentsWanted?.();
    }, [mentioned, offersAgents]);
    const names = useMemo(() => ({ people: namesOf(people), agents: namesOf(agents) }), [people, agents]);

    const editor = useEditor({
        extensions: [
            ...itemTextSchemaExtensions({ undo: true }).map((ext) => DRAFTED.find((d) => d.name === ext.name) ?? ext),
            Placeholder.configure({ placeholder }),
            // The refs are read when a person types, never while rendering.
            // eslint-disable-next-line react-hooks/refs
            PersonSuggestion.configure({
                listId,
                find: (query, doc) => [
                    ...findPeople(latest.current.people, query),
                    ...(latest.current.offersAgents && agentsIn(doc).length === 0 ? findPeople(latest.current.agents, query).map((agent) => ({ ...agent, agent: true })) : []),
                ],
                onState: setPick,
                onOpen: () => setMentioned(true),
            }),
        ],
        content: initial ?? undefined,
        immediatelyRender: false,
        autofocus: autoFocus ? 'end' : false,
        onUpdate: ({ editor: e }) => latest.current.onChange(e.getJSON() as ItemTextDocument),
        editorProps: {
            // One agent a text: the one it names already, or the first pasted.
            transformPasted: (slice, view) => {
                let [named] = agentsIn(view.state.doc);
                return withoutAgents(slice, (agentId) => latest.current.agents.some((a) => a.id === agentId) && (named ??= agentId) === agentId);
            },
            // `Mod-Enter`, once however long it is held.
            handleKeyDown: (_view, event) => {
                if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey)) return false;
                if (!event.repeat) latest.current.onSubmit?.();
                return true;
            },
            attributes: {
                ...(id ? { id } : {}),
                class: `min-h-24 p-3 outline-none ${ITEM_TEXT_CLASS}`,
                role: 'textbox',
                'aria-multiline': 'true',
                'aria-label': label,
            },
        },
    });

    useEffect(() => {
        if (editor && !editor.isDestroyed) refind(editor);
    }, [editor, people, agents, offersAgents]);

    return (
        <NamesContext.Provider value={names}>
            <Card elevation="inset" density="none">
                {editor && <Toolbar editor={editor} />}
                <EditorContent editor={editor} />
            </Card>
            <PersonPickList listId={listId} pick={pick} />
        </NamesContext.Provider>
    );
}

// ─── The toolbar ──────────────────────────────────────────────────────────

const HEADINGS = [
    [1, 'heading1', Heading1],
    [2, 'heading2', Heading2],
    [3, 'heading3', Heading3],
] as const;

function Toolbar({ editor }: { editor: Editor }) {
    const tFormat = useTranslations('modules.pm.itemText.format');
    const active = useEditorState({
        editor,
        selector: ({ editor: e }) => ({
            bold: e.isActive('bold'),
            italic: e.isActive('italic'),
            strike: e.isActive('strike'),
            code: e.isActive('code'),
            heading: HEADINGS.find(([level]) => e.isActive('heading', { level }))?.[0] ?? null,
            bulletList: e.isActive('bulletList'),
            orderedList: e.isActive('orderedList'),
            blockquote: e.isActive('blockquote'),
            codeBlock: e.isActive('codeBlock'),
        }),
    });
    const chain = () => editor.chain().focus();
    const addLink = () => {
        const url = window.prompt(tFormat('linkPrompt'));
        if (url && isAllowedPageUri(url)) chain().extendMarkRange('link').setLink({ href: url.trim() }).run();
    };
    return (
        <div role="toolbar" aria-label={tFormat('toolbar')} className="flex flex-wrap items-center gap-1 border-b border-border-subtle px-2 py-1">
            <Format label={tFormat('bold')} active={active.bold} onPress={() => chain().toggleBold().run()} icon={<Bold size={12} />} />
            <Format label={tFormat('italic')} active={active.italic} onPress={() => chain().toggleItalic().run()} icon={<Italic size={12} />} />
            <Format label={tFormat('strike')} active={active.strike} onPress={() => chain().toggleStrike().run()} icon={<Strikethrough size={12} />} />
            <Format label={tFormat('code')} active={active.code} onPress={() => chain().toggleCode().run()} icon={<Code size={12} />} />
            {HEADINGS.map(([level, key, Icon]) => (
                <Format key={key} label={tFormat(key)} active={active.heading === level} onPress={() => chain().toggleHeading({ level }).run()} icon={<Icon size={12} />} />
            ))}
            <Format label={tFormat('bulletList')} active={active.bulletList} onPress={() => chain().toggleBulletList().run()} icon={<List size={12} />} />
            <Format label={tFormat('orderedList')} active={active.orderedList} onPress={() => chain().toggleOrderedList().run()} icon={<ListOrdered size={12} />} />
            <Format label={tFormat('quote')} active={active.blockquote} onPress={() => chain().toggleBlockquote().run()} icon={<Quote size={12} />} />
            <Format label={tFormat('codeBlock')} active={active.codeBlock} onPress={() => chain().toggleCodeBlock().run()} icon={<SquareCode size={12} />} />
            <Format label={tFormat('divider')} onPress={() => chain().setHorizontalRule().run()} icon={<SeparatorHorizontal size={12} />} />
            <Format label={tFormat('link')} onPress={addLink} icon={<LinkIcon size={12} />} />
        </div>
    );
}

/** On a touch screen each control is 44px, as in `RichTextEditor`. */
function Format({ label, active, onPress, icon }: { label: string; active?: boolean; onPress: () => void; icon: ReactNode }) {
    return (
        <button
            type="button"
            onClick={onPress}
            aria-label={label}
            aria-pressed={active}
            title={label}
            className={`inline-flex h-6 w-6 items-center justify-center rounded-md transition-colors pointer-coarse:h-11 pointer-coarse:w-11 ${active ? 'bg-bg-muted text-content-emphasis' : 'text-content-muted hover:bg-bg-muted hover:text-content-emphasis'}`}
        >
            {icon}
        </button>
    );
}
