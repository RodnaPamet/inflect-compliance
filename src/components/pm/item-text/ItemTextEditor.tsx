'use client';

/**
 * The PM module's item-text editor (Islestone module A12d; Islestone's
 * `ItemTextEditor.tsx` and the item-text part of its `EditorToolbar.tsx`, same
 * licensor, both from this repository's `RichTextEditor.tsx`): what a person
 * writes a work item's description or a comment in.
 *
 * It holds the item-text set and nothing else (`itemTextSchemaExtensions`),
 * with Tiptap's own undo; `@` picks a person (`./person-suggestion.ts`);
 * `Mod-Enter` submits. Its value is the editor's JSON document, which the
 * server validates and sanitises. The caller gives a new `key` to start it
 * over.
 *
 * Loaded when a person starts writing (`./ItemTextBox.tsx`), never with a view.
 */
import * as PopoverPrimitive from '@radix-ui/react-popover';
import { EditorContent, NodeViewWrapper, ReactNodeViewRenderer, useEditor, useEditorState, type Editor, type NodeViewProps } from '@tiptap/react';
import Placeholder from '@tiptap/extension-placeholder';
import { Bold, Code, Heading1, Heading2, Heading3, Italic, Link as LinkIcon, List, ListOrdered, Quote, SeparatorHorizontal, SquareCode, Strikethrough } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { createContext, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';

import { Card } from '@/components/ui/card';
import type { ItemTextDocument } from '@/lib/pm/item-text';
import { itemTextSchemaExtensions, PersonMention } from '@/lib/pm/item-text-schema';
import { isAllowedPageUri } from '@/lib/pm/link-uri';

import { ITEM_TEXT_CLASS, PERSON_CHIP_CLASS } from './item-text-styles';
import { findPeople, personOptionId, PersonSuggestion, type PersonOption, type PersonPickState } from './person-suggestion';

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
    /** The text box's accessible name. */
    label: string;
    placeholder?: string;
    autoFocus?: boolean;
}

const NamesContext = createContext<ReadonlyMap<string, string>>(new Map());

/** A person in the text being written, by the name they have now. */
function DraftPerson({ node }: NodeViewProps) {
    const tPerson = useTranslations('modules.pm.itemText');
    const names = useContext(NamesContext);
    const name = typeof node.attrs.id === 'string' ? names.get(node.attrs.id) : undefined;
    return (
        <NodeViewWrapper as="span" className={PERSON_CHIP_CLASS}>
            @{name ?? tPerson('unknownPerson')}
        </NodeViewWrapper>
    );
}

export function ItemTextEditor({ id, initial, onChange, onSubmit, people, label, placeholder = '', autoFocus = false }: ItemTextEditorProps) {
    const tEditor = useTranslations('modules.pm.itemText');
    const listId = useId();
    const [pick, setPick] = useState<PersonPickState | null>(null);
    const anchor = useMemo(() => ({ current: pick && { getBoundingClientRect: pick.at } }), [pick]);
    // The extensions are built once per editor; what they call changes, so they read the latest.
    const latest = useRef({ people, onChange, onSubmit });
    useEffect(() => {
        latest.current = { people, onChange, onSubmit };
    });
    const names = useMemo(() => new Map(people.map((p) => [p.id, p.label])), [people]);

    const editor = useEditor({
        extensions: [
            ...itemTextSchemaExtensions({ undo: true }).map((ext) => (ext.name === PersonMention.name ? PersonMention.extend({ addNodeView: () => ReactNodeViewRenderer(DraftPerson) }) : ext)),
            Placeholder.configure({ placeholder }),
            // The refs are read when a person types, never while rendering.
            // eslint-disable-next-line react-hooks/refs
            PersonSuggestion.configure({
                listId,
                find: (query) => findPeople(latest.current.people, query),
                onState: setPick,
            }),
        ],
        content: initial ?? undefined,
        immediatelyRender: false,
        autofocus: autoFocus ? 'end' : false,
        onUpdate: ({ editor: e }) => latest.current.onChange(e.getJSON() as ItemTextDocument),
        editorProps: {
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

    return (
        <NamesContext.Provider value={names}>
            <Card elevation="inset" density="none">
                {editor && <Toolbar editor={editor} />}
                <EditorContent editor={editor} />
            </Card>
            {pick && (
                // A layer of its own above a sheet or window, so Escape closes this list and not what is around it.
                <PopoverPrimitive.Root open onOpenChange={() => pick.close()}>
                    <PopoverPrimitive.Anchor virtualRef={anchor} />
                    <PopoverPrimitive.Content
                        asChild
                        align="start"
                        sideOffset={4}
                        collisionPadding={8}
                        // The caret stays in the text, which is outside this layer.
                        onOpenAutoFocus={(e) => e.preventDefault()}
                        onCloseAutoFocus={(e) => e.preventDefault()}
                        onFocusOutside={(e) => e.preventDefault()}
                    >
                        <ul id={listId} role="listbox" aria-label={tEditor('people')} className="surface-popup-texture z-50 max-h-72 w-64 max-w-[calc(100vw-1rem)] overflow-y-auto rounded-lg p-1 text-sm">
                            {pick.items.map((person, i) => (
                                <li
                                    key={person.id}
                                    id={personOptionId(listId, i)}
                                    role="option"
                                    aria-selected={i === pick.selected}
                                    className={`cursor-pointer truncate rounded px-2 py-1 pointer-coarse:py-3 ${i === pick.selected ? 'bg-bg-muted text-content-emphasis' : 'text-content-default'}`}
                                    // Before the text box loses the caret.
                                    onMouseDown={(e) => {
                                        e.preventDefault();
                                        pick.choose(i);
                                    }}
                                >
                                    {person.label}
                                </li>
                            ))}
                        </ul>
                    </PopoverPrimitive.Content>
                </PopoverPrimitive.Root>
            )}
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
