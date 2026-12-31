'use client';

/**
 * The page editor's toolbar (Islestone module A25; Islestone's
 * `EditorToolbar.tsx`, sub-phase 4.1b, same licensor, itself from this
 * repository's `RichTextEditor.tsx`): the formats of the item text's toolbar,
 * then the page's own blocks: a table, a toggle and a callout with its tone.
 * The link prompt refuses an address outside the page schema's schemes before
 * Tiptap does. "Image" (A32h) stands where the page takes images from this person.
 * "Create work item from selection" comes with A26.
 */
import { useEditorState, type Editor } from '@tiptap/react';
import {
    Bold,
    Code,
    Heading1,
    Heading2,
    Heading3,
    Image as ImageIcon,
    Italic,
    Link as LinkIcon,
    List,
    ListCollapse,
    ListOrdered,
    MessageSquareWarning,
    Quote,
    SeparatorHorizontal,
    SquareCode,
    Strikethrough,
    Table as TableIcon,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';

import { useToast } from '@/components/ui/hooks';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { isAllowedPageUri } from '@/lib/pm/link-uri';
import { CALLOUT_TONES, normaliseCalloutTone, type CalloutTone } from '@/lib/pm/pages/schema';

const HEADINGS = [
    [1, 'heading1', Heading1],
    [2, 'heading2', Heading2],
    [3, 'heading3', Heading3],
] as const;

export function EditorToolbar({ editor, onImage }: { editor: Editor; onImage?: () => void }) {
    const tFormat = useTranslations('modules.pm.itemText.format');
    const t = useTranslations('modules.pm.pages.editor');
    const toast = useToast();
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
            table: e.isActive('table'),
            toggle: e.isActive('details'),
            tone: e.isActive('callout') ? normaliseCalloutTone(e.getAttributes('callout').tone) : null,
        }),
    });
    const chain = () => editor.chain().focus();
    const addLink = () => {
        const url = window.prompt(tFormat('linkPrompt'));
        if (!url) return;
        if (!isAllowedPageUri(url)) toast.error(t('linkRefused'));
        else chain().extendMarkRange('link').setLink({ href: url.trim() }).run();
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
            <Format label={t('table')} active={active.table} onPress={() => chain().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()} icon={<TableIcon size={12} />} />
            <Format label={t('toggle')} active={active.toggle} onPress={() => chain().setDetails().run()} icon={<ListCollapse size={12} />} />
            <Format
                label={t('callout')}
                active={active.tone !== null}
                onPress={() => (active.tone ? chain().lift('callout').run() : chain().wrapIn('callout', { tone: 'info' }).run())}
                icon={<MessageSquareWarning size={12} />}
            />
            {onImage && <Format label={t('image.insert')} onPress={onImage} icon={<ImageIcon size={12} />} />}
            <Format label={tFormat('link')} onPress={addLink} icon={<LinkIcon size={12} />} />
            {active.tone && (
                <ToggleGroup
                    ariaLabel={t('calloutTone')}
                    size="sm"
                    options={CALLOUT_TONES.map((tone) => ({ value: tone, label: t(`tones.${tone}`) }))}
                    selected={active.tone}
                    selectAction={(tone) => chain().updateAttributes('callout', { tone: tone as CalloutTone }).run()}
                />
            )}
        </div>
    );
}

/** On a touch screen each control is 44px, as in the item text's toolbar. */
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
