'use client';

/**
 * A PM page's title form (Islestone module A24; Islestone's
 * `components/pages/PageTitleDialog.tsx`, sub-phase 4.1a, same licensor):
 * create a page or a canvas in a tree (under an optional parent), or rename one (the
 * version it was based on goes as `If-Match`; a 409 says someone else changed
 * it). The server's refusal is shown in the dialog. Opened only where the
 * server offered the write. Built on the module's Settings form modal so every
 * small form reads alike. Where the server offers electrical design, a new
 * canvas is asked its kind (A34e, `CanvasKindChoice.tsx`).
 */
import { useTranslations } from 'next-intl';
import dynamic from 'next/dynamic';
import { useState } from 'react';

import { SettingsFormModal } from '@/components/pm/settings/SettingsFormModal';
import { FormField } from '@/components/ui/form-field';
import { useToast } from '@/components/ui/hooks';
import { Input } from '@/components/ui/input';
import { PAGE_TITLE_MAX, type PageData, type PageKindValue, type PageTreeKey } from '@/lib/pm/pages/types';

import type { CanvasChoice } from './CanvasKindChoice';
import { pageRefusal, usePageWrites } from './use-pages';

const CanvasKindChoice = dynamic(() => import('./CanvasKindChoice'), { ssr: false });

export type PageTitleDialogTarget =
    | { mode: 'create'; tree: PageTreeKey; parentId: string | null; kind?: PageKindValue; /** Ask a canvas's kind. */ electricalDesign?: boolean }
    | { mode: 'rename'; page: Pick<PageData, 'id' | 'title' | 'version'> };

export function PageTitleDialog({ target, onClose, onCreated }: { target: PageTitleDialogTarget | null; onClose: () => void; /** `starter`: open it with the solar single-line diagram drawn. */ onCreated?: (page: PageData, starter: boolean) => void }) {
    const tForm = useTranslations('modules.pm.pages.form');
    const toast = useToast();
    const writes = usePageWrites();
    const [title, setTitle] = useState('');
    const [choice, setChoice] = useState<CanvasChoice>('whiteboard');
    const renaming = target?.mode === 'rename';
    const canvas = target?.mode === 'create' && target.kind === 'CANVAS';

    const [shown, setShown] = useState<PageTitleDialogTarget | null>(null);
    if (target !== shown) {
        setShown(target);
        if (target) setTitle(target.mode === 'rename' ? target.page.title : '');
        setChoice('whiteboard');
    }

    const submit = async (): Promise<string | null> => {
        if (!target) return null;
        const text = title.trim();
        try {
            if (target.mode === 'rename') {
                if (!text) return tForm('titleRequired');
                await writes.rename(target.page, text);
                toast.success(tForm('renamed'));
            } else {
                const created = await writes.create({
                    projectId: target.tree.kind === 'project' ? target.tree.projectId : null,
                    parentId: target.parentId,
                    ...(canvas ? { kind: 'CANVAS' as const, ...(choice === 'whiteboard' ? {} : { canvasKind: 'ELECTRICAL_DESIGN' as const }) } : {}),
                    ...(text ? { title: text } : {}),
                });
                toast.success(canvas ? tForm('canvasCreated') : tForm('created'));
                onCreated?.(created, choice === 'solar');
            }
            return null;
        } catch (err) {
            return pageRefusal(err, tForm('failed'));
        }
    };

    return (
        <SettingsFormModal
            open={target !== null}
            onOpenChange={(o) => !o && onClose()}
            title={renaming ? tForm('renameTitle') : canvas ? tForm('createCanvasTitle') : target?.mode === 'create' && target.parentId ? tForm('createSubpageTitle') : tForm('createTitle')}
            submitLabel={renaming ? tForm('rename') : canvas ? tForm('createCanvas') : tForm('create')}
            onSubmit={submit}
        >
            <FormField label={tForm('title')} description={renaming ? undefined : tForm('titleHint')} required={renaming}>
                <Input id="pm-page-title-input" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={PAGE_TITLE_MAX} />
            </FormField>
            {canvas && target.electricalDesign && <CanvasKindChoice value={choice} onChange={setChoice} />}
        </SettingsFormModal>
    );
}
