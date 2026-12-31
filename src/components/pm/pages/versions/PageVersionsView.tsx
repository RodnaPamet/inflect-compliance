'use client';

/**
 * A PM page's versions (Islestone module A27b; Islestone's
 * `PageVersionsView.tsx`, sub-phase 4.1e, same licensor; its owner decisions
 * 348 to 350): the list, newest first, with "Current" (the page's stored
 * content) at its head; the chosen version drawn read-only as a stored page is
 * (`DrawnPage`); "Save version" with an optional name; "Restore this version"
 * through the undo toast; and "Compare". Each write is offered only where the
 * server said so, and people are named only when it named them. A canvas's
 * version is drawn from its records (A30b, `../../canvas/CanvasVersionView.tsx`).
 * The drawing and the compare are loaded on demand: neither Tiptap nor tldraw
 * nor jsdiff is in the first load.
 */
import { useTranslations } from 'next-intl';
import dynamic from 'next/dynamic';
import { useState } from 'react';

import { EntityDetailLayout } from '@/components/layout/EntityDetailLayout';
import { SettingsFormModal } from '@/components/pm/settings/SettingsFormModal';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { FormField } from '@/components/ui/form-field';
import { useToast } from '@/components/ui/hooks';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { isBlankDocument } from '@/lib/pm/pages/types';
import { CURRENT_VERSION_ID, PAGE_VERSION_NAME_MAX, type PageVersionData, type PageVersionsData } from '@/lib/pm/pages/versions';
import { useModuleIsReadOnly, useTenantHref } from '@/lib/tenant-context-provider';
import { Heading } from '@inflect/ui/components/ui/typography';
import { formatDateTime } from '@inflect/ui/lib/format-date';

import { pageRefusal } from '../use-pages';
import type { ComparedVersions } from './PageVersionDiff';
import { usePageVersionContent, usePageVersions, usePageVersionWrites } from './use-page-versions';

const DrawnPage = dynamic(() => import('../editor/DrawnPage'), { ssr: false, loading: () => <Skeleton className="h-40 w-full" /> });
const CanvasVersionPreview = dynamic(() => import('../../canvas/CanvasVersionView').then((m) => m.CanvasVersionPreview), { ssr: false, loading: () => <Skeleton className="h-[55vh] w-full" /> });
const PageVersionDiff = dynamic(() => import('./PageVersionDiff'), { ssr: false, loading: () => <Skeleton className="h-24 w-full" /> });

const ORIGIN_KEY = { AUTOMATIC: 'automatic', SAVED: 'saved', BEFORE_RESTORE: 'beforeRestore' } as const;

function SaveVersionDialog({ open, onClose, onSave }: { open: boolean; onClose: () => void; onSave: (name: string | null) => Promise<void> }) {
    const tSave = useTranslations('modules.pm.pages.versions.saveForm');
    const [name, setName] = useState('');
    return (
        <SettingsFormModal
            open={open}
            onOpenChange={(o) => {
                if (o) return;
                setName('');
                onClose();
            }}
            title={tSave('title')}
            description={tSave('description')}
            submitLabel={tSave('submit')}
            onSubmit={async () => {
                try {
                    await onSave(name.trim() || null);
                    return null;
                } catch (err) {
                    return pageRefusal(err, tSave('failed'));
                }
            }}
        >
            <FormField label={tSave('name')} description={tSave('nameHint')}>
                <Input id="pm-page-version-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={PAGE_VERSION_NAME_MAX} />
            </FormField>
        </SettingsFormModal>
    );
}

function Row({ active, onSelect, title, children }: { active: boolean; onSelect: () => void; title: string; children: React.ReactNode }) {
    return (
        <li>
            <button type="button" className={`w-full px-default py-tight text-left ${active ? 'bg-bg-muted' : ''}`} aria-current={active ? 'true' : undefined} onClick={onSelect}>
                <span className="block break-words text-sm font-medium text-content-emphasis">{title}</span>
                {children}
            </button>
        </li>
    );
}

export function PageVersionsView({ initial, back }: { initial: PageVersionsData; back?: { smart: true } }) {
    const t = useTranslations('modules.pm.pages.versions');
    const tenantHref = useTenantHref();
    const toast = useToast();
    const pageId = initial.page.id;
    // The canvas's own page shows its text alone then, so its picture is taken from here.
    const exportable = useModuleIsReadOnly('PM');
    const { data: list = initial } = usePageVersions(pageId, initial);
    const writes = usePageVersionWrites(pageId);
    const hasCurrent = list.currentAt !== null;
    const [selected, setSelected] = useState<string | null>(hasCurrent ? CURRENT_VERSION_ID : (list.versions[0]?.id ?? null));
    const [compared, setCompared] = useState<ComparedVersions | null>(null);
    const [saving, setSaving] = useState(false);
    const content = usePageVersionContent(pageId, selected);

    const labelOf = (v: PageVersionData) => (v.name ? t('namedLabel', { number: v.number, name: v.name }) : t('label', { number: v.number }));
    const contributors = (v: PageVersionData) => {
        const names = v.contributorIds.flatMap((id) => list.people[id] ?? []);
        return names.length === v.contributorIds.length ? t('contributors', { names: names.join(', ') }) : t('contributorCount', { count: v.contributorIds.length });
    };
    const chosen = list.versions.find((v) => v.id === selected) ?? null;
    const chosenLabel = chosen ? labelOf(chosen) : t('current');
    const options = [...(hasCurrent ? [{ value: CURRENT_VERSION_ID, label: t('current') }] : []), ...list.versions.map((v) => ({ value: v.id, label: labelOf(v) }))];

    const mayCompare = options.length >= 2 && !compared;

    /** The chosen version against the newest side; the newest two when that is the one chosen. */
    const openCompare = () => {
        const toId = options[0]!.value;
        setCompared({ fromId: selected && selected !== toId ? selected : options[1]!.value, toId });
    };

    return (
        <EntityDetailLayout
            back={back}
            breadcrumbs={[{ label: list.page.title, href: tenantHref(`/pm/pages/${encodeURIComponent(pageId)}`) }, { label: t('heading') }]}
            title={t('title', { title: list.page.title })}
            actions={
                (mayCompare || list.affordances.save) && (
                    <span className="flex flex-wrap gap-tight">
                        {mayCompare && <Button variant="secondary" text={t('compareAction')} onClick={openCompare} />}
                        {list.affordances.save && <Button variant="primary" text={t('save')} onClick={() => setSaving(true)} />}
                    </span>
                )
            }
        >
            {compared && (
                <section aria-labelledby="pm-page-versions-compare-heading" className="space-y-default">
                    <div className="flex flex-wrap items-center justify-between gap-tight">
                        <Heading level={2} id="pm-page-versions-compare-heading">
                            {t('compareHeading')}
                        </Heading>
                        <Button variant="secondary" text={t('closeCompare')} onClick={() => setCompared(null)} />
                    </div>
                    <PageVersionDiff pageId={pageId} canvasKind={initial.page.canvasKind} options={options} {...compared} onChange={setCompared} />
                </section>
            )}
            {options.length === 0 ? (
                <div className="space-y-tight">
                    <p className="text-sm text-content-default">{t('none')}</p>
                    <p className="text-sm text-content-muted">{t('noneHint')}</p>
                </div>
            ) : (
                <div className="grid gap-default md:grid-cols-[minmax(14rem,18rem)_1fr]">
                    <section aria-labelledby="pm-page-versions-list-heading" className="space-y-tight">
                        <Heading level={2} id="pm-page-versions-list-heading">
                            {t('heading')}
                        </Heading>
                        <ul className="divide-y divide-border-subtle rounded-md border border-border-subtle" data-testid="pm-page-versions-list">
                            {hasCurrent && (
                                <Row active={selected === CURRENT_VERSION_ID} onSelect={() => setSelected(CURRENT_VERSION_ID)} title={t('current')}>
                                    <span className="block text-xs text-content-muted">{t('storedAt', { when: formatDateTime(list.currentAt) })}</span>
                                </Row>
                            )}
                            {list.versions.map((v) => {
                                const by = v.createdByUserId ? list.people[v.createdByUserId] : undefined;
                                return (
                                    <Row key={v.id} active={selected === v.id} onSelect={() => setSelected(v.id)} title={labelOf(v)}>
                                        <span className="block text-xs text-content-muted">
                                            {[t(`origin.${ORIGIN_KEY[v.origin]}`), formatDateTime(v.createdAt), ...(by ? [t('by', { name: by })] : [])].join(' · ')}
                                        </span>
                                        {v.contributorIds.length > 0 && <span className="block text-xs text-content-muted">{contributors(v)}</span>}
                                    </Row>
                                );
                            })}
                        </ul>
                        {list.truncated && <p className="text-xs text-content-muted">{t('truncated')}</p>}
                    </section>
                    <section aria-labelledby="pm-page-version-content-heading" className="min-w-0 space-y-default">
                        <div className="flex flex-wrap items-center justify-between gap-tight">
                            <Heading level={2} id="pm-page-version-content-heading">
                                {chosenLabel}
                            </Heading>
                            {chosen && list.affordances.restore && (
                                <Button variant="secondary" text={t('restore')} onClick={() => writes.restore(chosen, () => setSelected(CURRENT_VERSION_ID))} />
                            )}
                        </div>
                        {content.error ? (
                            <p role="alert" className="text-sm text-content-error">
                                {pageRefusal(content.error, t('loadFailed'))}
                            </p>
                        ) : !content.data ? (
                            <Skeleton className="h-40 w-full" />
                        ) : content.data.canvas?.records.some((r) => r.typeName === 'shape') ? (
                            <CanvasVersionPreview pageId={pageId} canvasKind={initial.page.canvasKind} records={content.data.canvas.records} label={t('canvas.drawing', { version: chosenLabel })} exportable={exportable && selected === CURRENT_VERSION_ID} />
                        ) : content.data.canvas || isBlankDocument(content.data.content) ? (
                            <p className="text-sm text-content-muted">{t('empty')}</p>
                        ) : (
                            <Card elevation="inset" density="none">
                                <DrawnPage pageId={pageId} content={content.data.content!} label={chosenLabel} />
                            </Card>
                        )}
                    </section>
                </div>
            )}
            <SaveVersionDialog
                open={saving}
                onClose={() => setSaving(false)}
                onSave={async (name) => {
                    const { version } = await writes.save(name);
                    toast.success(t('saved', { number: version.number }));
                    setSelected(version.id);
                }}
            />
        </EntityDetailLayout>
    );
}
