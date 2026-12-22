'use client';

/**
 * The slash menu's reference dialogs (Islestone module A26c; Islestone's
 * `ReferenceDialogs.tsx`, sub-phase 4.1c, same licensor; its owner decisions
 * 352 and 353): "Work item" (an embed) and "Mention work item" pick an item by
 * its key or title, "Link to page" a page by its title. Each puts a node
 * holding the id alone where the caret was.
 */
import type { Editor } from '@tiptap/react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';

import { SettingsFormModal } from '@/components/pm/settings/SettingsFormModal';
import { WorkItemPicker } from '@/components/pm/work-items/WorkItemPicker';
import { FormField } from '@/components/ui/form-field';

import { PagePicker } from '../PagePicker';
import type { ReferenceKind } from './slash-menu';

interface Picked {
    id: string;
    label: string;
}

const space = { type: 'text', text: ' ' };
const NODES: Readonly<Record<ReferenceKind, (id: string) => Array<Record<string, unknown>>>> = {
    embed: (id) => [{ type: 'workItemEmbed', attrs: { id } }],
    mention: (id) => [{ type: 'workItemMention', attrs: { id } }, space],
    page: (id) => [{ type: 'pageLink', attrs: { id } }, space],
};

export default function ReferenceDialog({ editor, kind, onClose }: { editor: Editor; kind: ReferenceKind; onClose: () => void }) {
    const tRefs = useTranslations('modules.pm.pages.editor.refs');
    const [picked, setPicked] = useState<Picked | null>(null);
    const label = kind === 'page' ? tRefs('page') : tRefs('item');
    return (
        <SettingsFormModal
            open
            onOpenChange={(open) => !open && onClose()}
            title={tRefs(`title.${kind}`)}
            submitLabel={tRefs('insert')}
            submitDisabled={!picked}
            onSubmit={async () => {
                if (picked) editor.chain().focus().insertContent(NODES[kind](picked.id)).run();
                return null;
            }}
        >
            <FormField label={label}>
                {kind === 'page' ? <PagePicker id="pm-page-ref-page" value={picked} onChange={setPicked} label={label} /> : <WorkItemPicker id="pm-page-ref-item" value={picked} onChange={setPicked} label={label} />}
            </FormField>
        </SettingsFormModal>
    );
}
