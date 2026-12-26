'use client';

/**
 * Move a PM page with the pages below it (Islestone module A24; Islestone's
 * `components/pages/MovePageDialog.tsx`, sub-phase 4.1a, same licensor; its
 * owner decision 341): to another tree (the workspace's or a project's, from
 * the trees the server offered), at its top level or under a page found by
 * title in that tree (`GET /pm/pages/search`). The server holds every rule (no
 * page under itself, ten levels, no archived project) and its refusal is shown
 * here.
 */
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';

import { sightOfRefusedMove } from '@/components/pm/projects/access/access-data';
import { MoveSightNotice } from '@/components/pm/projects/access/AccessEnds';
import { useProjectLabel } from '@/components/pm/projects/access/PrivateMark';
import { SettingsFormModal } from '@/components/pm/settings/SettingsFormModal';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { useToast } from '@/components/ui/hooks';
import type { PageData, PageTreeKey, PageTreeOption } from '@/lib/pm/pages/types';
import type { MoveChangesSight } from '@/lib/pm/projects/access';

import { pageRefusal, usePageSearch, usePageWrites } from './use-pages';

const WORKSPACE: PageTreeKey = { kind: 'workspace' };
const keyOf = (tree: PageTreeKey): string => (tree.kind === 'workspace' ? 'workspace' : `project:${tree.projectId}`);
const TOP_LEVEL = '__top__';

export function MovePageDialog({ page, trees, onClose }: { page: PageData | null; trees: readonly PageTreeOption[]; onClose: () => void }) {
    const tMove = useTranslations('modules.pm.pages.move');
    const toast = useToast();
    const writes = usePageWrites();
    const [treeKey, setTreeKey] = useState(keyOf(WORKSPACE));
    const [parent, setParent] = useState<ComboboxOption | null>(null);
    const [search, setSearch] = useState('');

    /** The server's question: the move changes who sees the page (8.4d). Another place asks anew. */
    const [sight, setSight] = useState<MoveChangesSight | null>(null);

    const [shown, setShown] = useState<PageData | null>(null);
    if (page !== shown) {
        setShown(page);
        if (page) {
            setTreeKey(keyOf(page.projectId ? { kind: 'project', projectId: page.projectId } : WORKSPACE));
            setParent(null);
            setSearch('');
            setSight(null);
        }
    }

    const tree = trees.find((t) => keyOf(t.key) === treeKey)?.key ?? WORKSPACE;
    const found = usePageSearch(search, tree).data?.pages;
    const labelOf = useProjectLabel();
    const treeOptions: ComboboxOption[] = trees.map((t) => ({ value: keyOf(t.key), label: t.project ? labelOf(t.project) : t.label }));
    const pageId = page?.id;
    const parentOptions = useMemo<ComboboxOption[]>(
        () => [{ value: TOP_LEVEL, label: tMove('topLevel') }, ...(found ?? []).filter((p) => p.id !== pageId).map((p) => ({ value: p.id, label: p.title }))],
        [found, pageId, tMove],
    );

    const submit = async (): Promise<string | null> => {
        if (!page) return null;
        try {
            await writes.move(page, {
                projectId: tree.kind === 'project' ? tree.projectId : null,
                parentId: parent && parent.value !== TOP_LEVEL ? parent.value : null,
                ...(sight ? { confirmWhoSees: true } : {}),
            });
            toast.success(tMove('moved', { title: page.title }));
            return null;
        } catch (err) {
            const asked = sightOfRefusedMove(err);
            if (asked) setSight(asked);
            return asked ? '' : pageRefusal(err, tMove('failed'));
        }
    };

    return (
        <SettingsFormModal
            open={page !== null}
            onOpenChange={(o) => !o && onClose()}
            title={tMove('title', { title: page?.title ?? '' })}
            description={tMove('description')}
            submitLabel={sight ? tMove('submitAnyway') : tMove('submit')}
            onSubmit={submit}
        >
            <FormField label={tMove('tree')}>
                <Combobox
                    id="pm-page-move-tree-input"
                    selected={treeOptions.find((o) => o.value === treeKey) ?? null}
                    setSelected={(o) => {
                        if (!o) return;
                        setTreeKey(o.value);
                        setParent(null);
                        setSight(null);
                    }}
                    options={treeOptions}
                    caret
                />
            </FormField>
            <FormField label={tMove('parent')} description={tMove('parentHint')}>
                <Combobox
                    id="pm-page-move-parent-input"
                    selected={parent ?? parentOptions[0] ?? null}
                    setSelected={(o) => setParent(o)}
                    options={parentOptions}
                    onSearchChange={setSearch}
                    shouldFilter={false}
                    caret
                />
            </FormField>
            {sight && <MoveSightNotice sight={sight} />}
        </SettingsFormModal>
    );
}
