'use client';

/**
 * A PM work item's detail, as a full page (`variant="page"`, inside
 * `EntityDetailLayout`) and as the sheet the list opens (`variant="sheet"`)
 * (Islestone module A3; Islestone's `WorkItemDetail.tsx`, same licensor, cut
 * to A2's fields and A5c's custom fields: cycles, milestones, goals,
 * estimates, field sets, reviews, time, attachments, repeats and presence
 * arrive with their areas). Both read the same SWR keys, so a change made in either is the
 * other's at once, and in every list.
 *
 * Every field write is optimistic, versioned (`If-Match`) and rolled back on
 * refusal; a delete leaves every view at once and is sent when the undo window
 * closes. What the reader may change is the server's answer
 * (`WorkItemAffordances`), never a role read here.
 */
import { Heading } from '@inflect/ui/components/ui/typography';
import { useTranslations } from 'next-intl';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { EntityDetailLayout, type EntityDetailLayoutProps } from '@/components/layout/EntityDetailLayout';
import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { useGuardedPush } from '@/lib/nav/use-guarded-push';
import { itemTextPlainText } from '@/lib/pm/item-text';
import { useTenantHref } from '@/lib/tenant-context-provider';
import type { WorkItemRow } from '@/lib/pm/work-items/types';

import { PriorityBadge, StateBadge } from './badges';
import { useWorkConfig } from './data/use-work-config';
import { useWorkItem, useWorkItemCollab } from './data/use-work-item-collab';
import { toRow, useWorkItemMutations } from './data/use-work-item-mutations';
import { useProjectCustomFields } from './data/use-custom-fields';
import { CustomFieldInput } from './fields/CustomFieldInput';
import { ActivityPanel, CommentsPanel, LinksPanel, RelationsPanel, WatchersPanel } from './detail/collab-panels';
import { draftBasis, followDraft, type DraftBase } from './detail/draft-basis';
import { RepeatControl } from './detail/RepeatControl';
import { SubItemsPanel } from './detail/SubItemsPanel';
import { AssigneePicker, CyclePicker, LabelsPicker, MilestonePicker, PriorityPicker, StatePicker, TypePicker, WaitingOnPicker } from './pickers';

export type DetailTab = 'overview' | 'sub-items' | 'links' | 'comments' | 'activity';
const TABS: readonly DetailTab[] = ['overview', 'sub-items', 'links', 'comments', 'activity'];

/** A work item's page, by its key. */
export function workItemPagePath(key: string): string {
    return `/pm/work-items/${encodeURIComponent(key)}`;
}

export interface WorkItemDetailProps {
    workItemId: string;
    variant: 'page' | 'sheet';
    /** Open another item (a sub-item, the parent): the page navigates, the sheet switches. */
    onOpenItem?: (row: { id: string; key: string }) => void;
    /** Called after a delete leaves the view (the sheet closes; the page goes back to the project). */
    onDeleted?: () => void;
    /** The page's back affordance (the sheet has its own close). */
    back?: EntityDetailLayoutProps['back'];
}

function PropertyRow({ label, htmlFor, children }: { label: string; htmlFor?: string; children: ReactNode }) {
    return (
        <div className="grid grid-cols-[7rem_1fr] items-center gap-tight">
            {htmlFor ? (
                <label htmlFor={htmlFor} className="text-xs text-content-muted">
                    {label}
                </label>
            ) : (
                <span className="text-xs text-content-muted">{label}</span>
            )}
            <div className="min-w-0">{children}</div>
        </div>
    );
}

export function WorkItemDetail({ workItemId, variant, onOpenItem, onDeleted, back }: WorkItemDetailProps) {
    const t = useTranslations('modules.pm.workItems');
    const push = useGuardedPush();
    const tenantHref = useTenantHref();
    const config = useWorkConfig();
    const can = config.affordances;
    const mutations = useWorkItemMutations();
    const collab = useWorkItemCollab(workItemId);
    const { data: item, error, isLoading } = useWorkItem(workItemId);
    // A5c: the item's project's live fields, read wherever the detail opens.
    const projectFields = useProjectCustomFields(item?.projectId);
    const [tab, setTab] = useState<DetailTab>('overview');

    // The title follows the server only while the person has not changed it.
    const [title, setTitle] = useState('');
    const titleBase = useRef<DraftBase | null>(null);
    const drafts = useRef({ title });
    useEffect(() => {
        drafts.current = { title };
    });
    const serverTitle = item?.title;
    const serverVersion = item?.version;
    useEffect(() => {
        if (serverTitle === undefined || serverVersion === undefined) return;
        const next = followDraft(titleBase.current, drafts.current.title, { text: serverTitle, version: serverVersion });
        titleBase.current = next.base;
        if (next.text !== null) setTitle(next.text);
    }, [serverTitle, serverVersion]);
    const [description, setDescription] = useState<string | null>(null);

    const row = useMemo<WorkItemRow | null>(() => (item ? toRow(item) : null), [item]);
    const openItem = (target: { id: string; key: string }) => {
        if (onOpenItem) onOpenItem(target);
        else push(tenantHref(workItemPagePath(target.key)));
    };
    const notFound = !!error && 'status' in error && (error as { status?: number }).status === 404;

    if (variant === 'sheet' && (isLoading || !item || !row)) {
        if (notFound) return <p role="alert">{t('detail.notFound')}</p>;
        if (error) return <p role="alert">{t('detail.loadFailed')}</p>;
        return <p aria-busy="true">{t('detail.loading')}</p>;
    }

    const archived = !!item?.project?.archivedAt;
    const mayEdit = can.edit && !archived;
    const isClosed = item?.stateCategory === 'DONE' || item?.stateCategory === 'CANCELLED';
    const project = item ? config.projectById.get(item.projectId) : undefined;
    const serverDescription = item?.description ? itemTextPlainText(item.description) : '';

    const saveTitle = () => {
        if (!row || !item) return;
        const next = title.trim();
        if (!next || next === item.title) {
            setTitle(item.title);
            return;
        }
        void mutations.updateFields(draftBasis(row, titleBase.current), { title: next });
    };
    const saveDescription = async () => {
        if (!row || description === null) return;
        if (description === serverDescription) {
            setDescription(null);
            return;
        }
        // The server keeps a string as an item-text document by its lines.
        const saved = await mutations.updateFields(row, { description: description.trim() ? description : null });
        if (saved) setDescription(null);
    };
    const changeLabels = (next: string[]) => {
        if (!item) return;
        const added = next.filter((id) => !item.labelIds.includes(id));
        const removed = item.labelIds.filter((id) => !next.includes(id));
        if (added.length) void collab.addLabels(added);
        for (const id of removed) collab.removeLabel(id);
    };
    const remove = () => {
        if (!row) return;
        mutations.remove(row, () => {
            if (onDeleted) onDeleted();
            else push(tenantHref(project ? `/pm/projects/${project.keyPrefix}` : '/pm/work-items'));
        });
    };

    const properties = item && row && (
        <div className="space-y-tight" aria-label={t('detail.properties')} role="group">
            <PropertyRow label={t('fields.state')} htmlFor={`pm-state-${item.id}`}>
                <StatePicker id={`pm-state-${item.id}`} teamId={item.teamId} value={item.stateId} current={{ id: item.state.id, name: item.state.name }} disabled={!mayEdit} onChange={(stateId) => void mutations.setState(row, stateId)} />
            </PropertyRow>
            <PropertyRow label={t('fields.assignee')} htmlFor={`pm-assignee-${item.id}`}>
                <AssigneePicker id={`pm-assignee-${item.id}`} value={item.assigneeId} disabled={!can.assign || archived} onChange={(assigneeId) => void mutations.assign(row, assigneeId)} />
            </PropertyRow>
            {/* A10a: whom the open item waits on; a closed one waits on nobody. */}
            <PropertyRow label={t('fields.waitingOn')} htmlFor={isClosed ? undefined : `pm-waiting-on-${item.id}`}>
                {isClosed ? (
                    <span className="text-sm text-content-muted">{t('detail.waitingOnClosed')}</span>
                ) : (
                    <WaitingOnPicker id={`pm-waiting-on-${item.id}`} value={item.waitingOnUserId ?? null} disabled={!mayEdit} onChange={(userId) => void mutations.setWaitingOn(row, userId)} />
                )}
            </PropertyRow>
            <PropertyRow label={t('fields.priority')} htmlFor={`pm-priority-${item.id}`}>
                <PriorityPicker id={`pm-priority-${item.id}`} value={item.priority} disabled={!mayEdit} onChange={(priority) => void mutations.updateFields(row, { priority })} />
            </PropertyRow>
            <PropertyRow label={t('fields.type')} htmlFor={`pm-type-${item.id}`}>
                <TypePicker id={`pm-type-${item.id}`} value={item.typeId} disabled={!mayEdit} onChange={(typeId) => void mutations.updateFields(row, { typeId })} />
            </PropertyRow>
            <PropertyRow label={t('fields.labels')} htmlFor={`pm-labels-${item.id}`}>
                <LabelsPicker id={`pm-labels-${item.id}`} teamId={item.teamId} value={item.labelIds} disabled={!mayEdit} onChange={changeLabels} />
            </PropertyRow>
            {(config.openCyclesOfTeam(item.teamId).length > 0 || item.cycleId) && (
                <PropertyRow label={t('fields.cycle')} htmlFor={`pm-cycle-${item.id}`}>
                    <CyclePicker id={`pm-cycle-${item.id}`} label={t('fields.cycle')} teamId={item.teamId} value={item.cycleId} disabled={!mayEdit} onChange={(cycleId) => void mutations.setCycle(row, cycleId)} />
                </PropertyRow>
            )}
            {(config.milestonesOfProject(item.projectId).length > 0 || item.milestoneId) && (
                <PropertyRow label={t('fields.milestone')} htmlFor={`pm-milestone-${item.id}`}>
                    <MilestonePicker id={`pm-milestone-${item.id}`} label={t('fields.milestone')} projectId={item.projectId} value={item.milestoneId} disabled={!mayEdit} onChange={(milestoneId) => void mutations.setMilestone(row, milestoneId)} />
                </PropertyRow>
            )}
            <PropertyRow label={t('fields.dueDate')} htmlFor={`pm-due-${item.id}`}>
                <DatePicker id={`pm-due-${item.id}`} value={parseYMD(item.dueDate)} disabled={!mayEdit} clearable onChange={(d) => void mutations.updateFields(row, { dueDate: toYMD(d) })} />
            </PropertyRow>
            <PropertyRow label={t('fields.startDate')} htmlFor={`pm-start-${item.id}`}>
                <DatePicker id={`pm-start-${item.id}`} value={parseYMD(item.startDate)} disabled={!mayEdit} clearable onChange={(d) => void mutations.updateFields(row, { startDate: toYMD(d) })} />
            </PropertyRow>
            <PropertyRow label={t('fields.repeat')}>
                <RepeatControl itemId={item.id} hasDueDate={item.dueDate !== null} />
            </PropertyRow>
            {projectFields
                .filter((f) => !f.archived && f.projectId === item.projectId)
                .map((field) => (
                    <PropertyRow key={field.id} label={field.name} htmlFor={`pm-cf-${field.id}-${item.id}`}>
                        <CustomFieldInput
                            id={`pm-cf-${field.id}-${item.id}`}
                            field={field}
                            value={item.customFields?.[field.id]}
                            disabled={!mayEdit}
                            onChange={(value) => void mutations.setCustomField(row, field.id, value)}
                        />
                    </PropertyRow>
                ))}
        </div>
    );

    const titleEditor = item && (
        <Input
            id={`pm-title-${item.id}`}
            aria-label={t('fields.title')}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={saveTitle}
            onKeyDown={(e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    saveTitle();
                }
            }}
            className="text-base font-semibold"
            maxLength={500}
        />
    );

    const sectionFor = (key: DetailTab): ReactNode => {
        if (!item || !row) return null;
        switch (key) {
            case 'overview':
                return (
                    <div className="space-y-section">
                        {variant === 'sheet' && properties}
                        {mayEdit && <div className="space-y-tight">{titleEditor}</div>}
                        <section aria-labelledby={`pm-description-${item.id}`} className="space-y-tight">
                            <Heading level={3} as="h2" id={`pm-description-${item.id}`}>
                                {t('fields.description')}
                            </Heading>
                            {mayEdit && description !== null ? (
                                <>
                                    <Textarea id={`pm-description-input-${item.id}`} aria-label={t('fields.description')} value={description} onChange={(e) => setDescription(e.target.value)} rows={6} maxLength={20_000} autoFocus />
                                    <div className="flex gap-tight">
                                        <Button variant="secondary" size="sm" text={t('detail.saveDescription')} disabled={description === serverDescription} onClick={() => void saveDescription()} />
                                        <Button variant="ghost" size="sm" text={t('detail.cancel')} onClick={() => setDescription(null)} />
                                    </div>
                                </>
                            ) : (
                                <>
                                    {serverDescription ? <p className="whitespace-pre-wrap break-words text-sm text-content-default">{serverDescription}</p> : <p className="text-sm text-content-muted">{t('detail.noDescription')}</p>}
                                    {mayEdit && <Button id={`pm-edit-description-${item.id}`} variant="ghost" size="sm" text={t('detail.editDescription')} onClick={() => setDescription(serverDescription)} />}
                                </>
                            )}
                        </section>
                        <WatchersPanel workItemId={item.id} canEdit={mayEdit} />
                    </div>
                );
            case 'sub-items':
                return <SubItemsPanel parent={row} canCreate={can.create && !archived} canEdit={mayEdit} onOpen={openItem} />;
            case 'links':
                return (
                    <div className="space-y-section">
                        <RelationsPanel workItemId={item.id} canEdit={mayEdit} />
                        <LinksPanel workItemId={item.id} canEdit={mayEdit} />
                    </div>
                );
            case 'comments':
                return <CommentsPanel workItemId={item.id} canComment={can.comment && !archived} />;
            case 'activity':
                return <ActivityPanel workItemId={item.id} />;
        }
    };

    const tabs = TABS.map((key) => ({
        key,
        label: t(`detail.tabs.${key}`),
        ...(key === 'sub-items' && item ? { count: item.counts.subItems } : {}),
        ...(key === 'comments' && item ? { count: item.counts.comments } : {}),
    }));

    const meta = item && (
        <div className="flex flex-wrap items-center gap-tight text-xs text-content-muted">
            <span className="font-mono">{item.key}</span>
            <StateBadge name={item.state?.name ?? config.stateById.get(item.stateId)?.name} category={item.stateCategory} />
            <PriorityBadge priority={item.priority} />
            {item.type && <span>{item.type.name}</span>}
            {project && <span>{project.name}</span>}
            {archived && <span>{t('detail.archivedProject')}</span>}
            {item.parent && (
                <span>
                    {t('detail.subItemOf')}{' '}
                    <button type="button" className="underline" onClick={() => openItem(item.parent!)}>
                        {item.parent.key}
                    </button>
                </span>
            )}
        </div>
    );

    const actions = can.delete && item && <Button id={`pm-delete-${item.id}`} variant="secondary" text={t('detail.deleteItem')} onClick={remove} />;

    if (variant === 'sheet') {
        return (
            <div className="space-y-section" data-testid="pm-work-item-sheet-body">
                <div className="space-y-tight">
                    {meta}
                    <Heading level={2}>{item!.title}</Heading>
                    <div className="flex flex-wrap gap-tight">
                        <a href={tenantHref(workItemPagePath(item!.key))} className="text-sm text-content-info underline">
                            {t('detail.openFullPage')}
                        </a>
                        {actions}
                    </div>
                </div>
                <ToggleGroup ariaLabel={t('detail.sections')} options={tabs.map((x) => ({ value: x.key, label: x.label }))} selected={tab} selectAction={(v) => setTab(v as DetailTab)} />
                {sectionFor(tab)}
            </div>
        );
    }

    return (
        <EntityDetailLayout<DetailTab>
            back={back}
            title={item?.title ?? ''}
            meta={meta}
            actions={actions || undefined}
            loading={isLoading && !item}
            error={notFound ? null : error ? t('detail.loadFailed') : null}
            empty={notFound ? { message: t('detail.notFound') } : null}
            tabs={tabs}
            activeTab={tab}
            onTabChange={setTab}
            rail={properties || undefined}
        >
            {sectionFor(tab)}
        </EntityDetailLayout>
    );
}
