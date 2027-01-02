'use client';

/**
 * A PM work item's detail, as a full page (`variant="page"`, inside
 * `EntityDetailLayout`) and as the sheet the list opens (`variant="sheet"`)
 * (Islestone module A3; Islestone's `WorkItemDetail.tsx`, same licensor, cut
 * to the fields of the areas built so far). Its files (A31c) load apart from it,
 * where the deployment opened them.
 * Both read the same SWR keys, so a change made in either is the other's at
 * once, and in every list. The people who have the item open besides the reader
 * stand in its first row (A28c).
 *
 * The type's field set (A10b): a hidden field with no value is not offered, a
 * required one is marked, and an open item lists what it lacks. The marked
 * answer (A10c) is pinned under the description, and the review steps (A13d)
 * follow it; while a round is open the item waits on its reviewers, so the
 * waiting-on picker steps aside. An item may be handed to an agent, which stands
 * beside the assignee; its sessions follow the answer (6.3b).
 *
 * Every field write is optimistic, versioned (`If-Match`) and rolled back on
 * refusal; a delete leaves every view at once and is sent when the undo window
 * closes. What the reader may change is the server's answer
 * (`WorkItemAffordances`), never a role read here. A guest is offered what their level
 * in the item's own project gives, and none of what no guest has: the agent, the reviews,
 * who watches, the repeating, why it is late, who is here (8.4g).
 */
import { Heading } from '@inflect/ui/components/ui/typography';
import { useTranslations } from 'next-intl';
import dynamic from 'next/dynamic';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { EntityDetailLayout, type EntityDetailLayoutProps } from '@/components/layout/EntityDetailLayout';
import { useIsGuest } from '@/components/guest/guest-view';
import { TimePanel } from '@/components/pm/time/TimePanel';
import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { TextLink } from '@/components/ui/text-link';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { useGuardedPush } from '@/lib/nav/use-guarded-push';
import { waitingOnKeyOf } from '@/lib/pm/firms/firm';
import { itemTextHasContent, itemTextPlainText, type ItemTextDocument } from '@/lib/pm/item-text';
import { useCurrentUserId, useTenantHref } from '@/lib/tenant-context-provider';
import { countedEstimate } from '@/lib/pm/work-items/estimate';
import { fieldSetGaps, isClosedCategory, isFieldEmpty, requirementOf, type BuiltInField, type FieldKey, type FieldValues } from '@/lib/pm/work-items/field-sets';
import type { WorkItemRow } from '@/lib/pm/work-items/types';

import { ItemRichText } from '../item-text/ItemRichText';
import { ItemTextBox } from '../item-text/ItemTextBox';
import { LazyItemHereNow } from '../presence/lazy-here-now';
import { ProjectName } from '../projects/access/PrivateMark';
import { WhoCanSeeLink } from '../projects/access/WhoCanSeeLink';
import { PriorityBadge, StateBadge } from './badges';
import { useReviewWaitingOn } from './data/use-review';
import { memberLabel, OffersInProject, useMembers, useWorkConfig } from './data/use-work-config';
import { useWorkItem, useWorkItemCollab } from './data/use-work-item-collab';
import { toRow, useWorkItemMutations } from './data/use-work-item-mutations';
import { useProjectCustomFields } from './data/use-custom-fields';
import { useFieldSet } from './data/use-field-sets';
import { CustomFieldInput } from './fields/CustomFieldInput';
import { EstimateInput } from './fields/EstimateInput';
import { AncestryBreadcrumb } from './detail/AncestryBreadcrumb';
import { PinnedAnswer, useMarkAnswer } from './detail/AnswerControls';
import type { Arrival } from './detail/arrive';
import { ActivityPanel, CommentsPanel, LinksPanel, RelationsPanel, WatchersPanel } from './detail/collab-panels';
import { draftBasis, followDraft, type DraftBase } from './detail/draft-basis';
import { DelegateProperty } from './detail/DelegateProperty';
import { PropertyRow } from './detail/PropertyRow';
import { RepeatControl } from './detail/RepeatControl';
import { SubItemsPanel } from './detail/SubItemsPanel';
import { useWhoWrote } from './detail/who-wrote';
import { AssigneePicker, CyclePicker, GoalPicker, LabelsPicker, MilestonePicker, PriorityPicker, StatePicker, TypePicker, WaitingOnPicker } from './pickers';

/** The item's checklist records, and the record that opened it (A33c). */
const WorkItemChecklistRecords = dynamic(() => import('@/components/pm/checklists/record/WorkItemChecklistRecords').then((m) => m.WorkItemChecklistRecords), { ssr: false });
/** The review section, with its dialogs, loads apart from the page (A13d). */
const MentionedInPages = dynamic(() => import('./detail/page-panels').then((m) => m.MentionedInPages), { ssr: false });
/** What is near the item in meaning (6.5c); asked for only where the deployment opened that search. */
const RelatedToItem = dynamic(() => import('@/components/pm/search/RelatedByMeaning').then((m) => m.RelatedToItem), { ssr: false });
/** Read after the page, over the whole project's timeline, and shown only when there is something to say (7.5a). */
const WhyLatePanel = dynamic(() => import('@/components/pm/why-late/WhyLatePanel').then((m) => m.WhyLatePanel), { ssr: false });
const ImportedChanges = dynamic(() => import('./detail/imported-changes').then((m) => m.ImportedChanges), { ssr: false });
const AttachmentsPanel = dynamic(() => import('./attachments/AttachmentsPanel').then((m) => m.AttachmentsPanel), { ssr: false });
/** The agent's sessions on the item (6.3b); nothing where there never was one. */
const LazyDelegatePanel = dynamic(() => import('./detail/DelegatePanel').then((m) => m.DelegatePanel), { ssr: false });
const LazyReviewSteps = dynamic(() => import('./detail/ReviewSteps').then((m) => m.ReviewSteps), {
    ssr: false,
    loading: () => <Skeleton className="h-20 w-full" />,
});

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

export function WorkItemDetail({ workItemId, variant, onOpenItem, onDeleted, back }: WorkItemDetailProps) {
    const t = useTranslations('modules.pm.workItems');
    const push = useGuardedPush();
    const tenantHref = useTenantHref();
    const config = useWorkConfig();
    const guest = useIsGuest();
    const mutations = useWorkItemMutations();
    const collab = useWorkItemCollab(workItemId);
    const { data: item, error, isLoading } = useWorkItem(workItemId);
    const can = (item && config.projectById.get(item.projectId)?.offers) ?? config.affordances;
    const viewerId = useCurrentUserId();
    // While a review round is open the item waits on its open step's reviewers, read-only (A13d).
    const reviewWaitingOn = useReviewWaitingOn(item ? workItemId : null);
    const { byId: memberById } = useMembers();
    const whoWrote = useWhoWrote();
    // A5c: the item's project's live fields, read wherever the detail opens.
    const projectFields = useProjectCustomFields(item?.projectId);
    const liveFields = useMemo(() => projectFields.filter((f) => !f.archived && f.projectId === item?.projectId), [projectFields, item?.projectId]);
    // The type's field set (A10b), from the server's rules.
    const fieldSet = useFieldSet(item?.typeId, item?.projectId, liveFields.map((f) => f.id));
    // The estimate (A19b): shown and written in the item's team's current unit only.
    const estimateUnit = config.estimateUnitOfTeam(item?.teamId) ?? null;
    const [tab, setTab] = useState<DetailTab>('overview');
    // A comment that asked an agent and the agent's session lead to each other (6.3d).
    const [arrival, setArrival] = useState<Arrival | null>(null);
    const goTo = (kind: Arrival['kind'], id: string) => {
        setTab(kind === 'session' ? 'overview' : 'comments');
        setArrival({ kind, id });
    };
    const openTab = (key: DetailTab) => {
        setTab(key);
        setArrival(null);
    };
    const arriving = (kind: Arrival['kind']) => ({ arriveAt: arrival?.kind === kind ? arrival.id : null, onArrived: () => setArrival(null) });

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
    // The description being written (A12d), and the text and version it was opened on.
    const [description, setDescription] = useState<{ base: DraftBase<ItemTextDocument | null>; doc: ItemTextDocument | null; changed: boolean } | null>(null);

    // What "Here now" says this person is doing here (A28c); the description wins.
    const [writingComment, setWritingComment] = useState(false);
    const doing = description ? 'editingDescription' : writingComment ? 'writingComment' : 'viewing';

    const row = useMemo<WorkItemRow | null>(() => (item ? toRow(item) : null), [item]);
    const markAnswer = useMarkAnswer(row);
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
    // Its own page only, and only an item that can be late: open, and with a date, a milestone or sub-items to be dated by.
    const asksWhyLate = variant === 'page' && !guest && !!item && !isClosed && !archived && Boolean(item.startDate || item.dueDate || item.milestoneId || item.counts.subItems > 0);
    const project = item ? config.projectById.get(item.projectId) : undefined;
    const serverDescription = item?.description ? itemTextPlainText(item.description) : '';
    const fieldValues: FieldValues = item
        ? {
              description: serverDescription,
              assigneeId: item.assigneeId,
              waitingOnUserId: waitingOnKeyOf(item),
              priority: item.priority,
              labelIds: item.labelIds,
              startDate: item.startDate,
              dueDate: item.dueDate,
              cycleId: item.cycleId,
              milestoneId: item.milestoneId,
              goalId: item.goalId ?? null,
              answerCommentId: item.answerCommentId ?? null,
              estimate: countedEstimate(estimateUnit, item),
              customFields: item.customFields ?? {},
          }
        : {};
    const offers = (key: FieldKey) => requirementOf(fieldSet, key) !== 'HIDDEN' || !isFieldEmpty(key, fieldValues);
    const requiredMark = (key: FieldKey) => (requirementOf(fieldSet, key) === 'REQUIRED' ? t('fieldSet.required') : undefined);
    const gaps = item && !isClosedCategory(item.stateCategory) ? fieldSetGaps(fieldSet, fieldValues) : [];
    const fieldName = (key: FieldKey) => (key.startsWith('cf:') ? (liveFields.find((f) => f.id === key.slice(3))?.name ?? key) : t(`fieldSet.field.${key as BuiltInField}`));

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
        if (!row || !item || !description) return;
        const { base, doc, changed } = description;
        // Someone else's new description is a conflict, never overwritten; any other change is not.
        const version = JSON.stringify(item.description) === JSON.stringify(base.text) ? row.version : base.version;
        if (!changed || (await mutations.updateFields({ ...row, version }, { description: doc && itemTextHasContent(doc) ? doc : null }))) setDescription(null);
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
            {offers('assignee') && (
                <PropertyRow label={t('fields.assignee')} htmlFor={`pm-assignee-${item.id}`} required={requiredMark('assignee')}>
                    <AssigneePicker id={`pm-assignee-${item.id}`} projectId={item.projectId} value={item.assigneeId} disabled={!can.assign || archived} onChange={(assigneeId) => void mutations.assign(row, assigneeId)} />
                </PropertyRow>
            )}
            {!guest && <DelegateProperty item={item} />}
            {/* A10a: whom the open item waits on; a closed one waits on nobody. */}
            {offers('waitingOn') && (
                <PropertyRow label={t('fields.waitingOn')} htmlFor={isClosed || reviewWaitingOn || (guest && item.waitingOnFirm) ? undefined : `pm-waiting-on-${item.id}`} required={isClosed ? undefined : requiredMark('waitingOn')}>
                    {isClosed ? (
                        <span className="text-sm text-content-muted">{t('detail.waitingOnClosed')}</span>
                    ) : reviewWaitingOn ? (
                        <div className="space-y-tight">
                            <span className="text-sm">
                                {t('review.waitingOnReviewers', {
                                    step: reviewWaitingOn.stepName,
                                    names: reviewWaitingOn.userIds.map((id) => memberLabel(memberById.get(id)) ?? t('detail.formerMember')).join(', ') || t('detail.waitingOnNobody'),
                                })}
                            </span>
                            <p className="text-xs text-content-muted">{t('review.waitingOnHint')}</p>
                        </div>
                    ) : guest && item.waitingOnFirm ? (
                        // 8.4h: a wait on a firm is the workspace's to set and to end.
                        <div className="space-y-tight">
                            <span className="text-sm">{item.waitingOnFirm.name}</span>
                            <p className="text-xs text-content-muted">{t('detail.waitingOnFirmGuest')}</p>
                        </div>
                    ) : (
                        <WaitingOnPicker firms firm={item.waitingOnFirm} id={`pm-waiting-on-${item.id}`} projectId={item.projectId} value={waitingOnKeyOf(item)} disabled={!mayEdit} onChange={(key) => void mutations.setWaitingOn(row, key)} />
                    )}
                </PropertyRow>
            )}
            {offers('priority') && (
                <PropertyRow label={t('fields.priority')} htmlFor={`pm-priority-${item.id}`} required={requiredMark('priority')}>
                    <PriorityPicker id={`pm-priority-${item.id}`} value={item.priority} disabled={!mayEdit} onChange={(priority) => void mutations.updateFields(row, { priority })} />
                </PropertyRow>
            )}
            <PropertyRow label={t('fields.type')} htmlFor={`pm-type-${item.id}`}>
                <TypePicker id={`pm-type-${item.id}`} value={item.typeId} disabled={!mayEdit} onChange={(typeId) => void mutations.updateFields(row, { typeId })} />
            </PropertyRow>
            {offers('labels') && (
                <PropertyRow label={t('fields.labels')} htmlFor={`pm-labels-${item.id}`} required={requiredMark('labels')}>
                    <LabelsPicker id={`pm-labels-${item.id}`} teamId={item.teamId} value={item.labelIds} disabled={!mayEdit || guest} onChange={changeLabels} />
                </PropertyRow>
            )}
            {!guest && (config.openCyclesOfTeam(item.teamId).length > 0 || item.cycleId || requiredMark('cycle')) && offers('cycle') && (
                <PropertyRow label={t('fields.cycle')} htmlFor={`pm-cycle-${item.id}`} required={requiredMark('cycle')}>
                    <CyclePicker id={`pm-cycle-${item.id}`} label={t('fields.cycle')} teamId={item.teamId} value={item.cycleId} disabled={!mayEdit} onChange={(cycleId) => void mutations.setCycle(row, cycleId)} />
                </PropertyRow>
            )}
            {(config.milestonesOfProject(item.projectId).length > 0 || item.milestoneId || requiredMark('milestone')) && offers('milestone') && (
                <PropertyRow label={t('fields.milestone')} htmlFor={`pm-milestone-${item.id}`} required={requiredMark('milestone')}>
                    <MilestonePicker id={`pm-milestone-${item.id}`} label={t('fields.milestone')} projectId={item.projectId} value={item.milestoneId} disabled={!mayEdit} onChange={(milestoneId) => void mutations.setMilestone(row, milestoneId)} />
                </PropertyRow>
            )}
            {/* A16c: the item's own goal, once the workspace has one to name. */}
            {!guest && ((config.goals?.length ?? 0) > 0 || item.goalId || requiredMark('goal')) && offers('goal') && (
                <PropertyRow label={t('fields.goal')} htmlFor={`pm-goal-${item.id}`} required={requiredMark('goal')}>
                    <GoalPicker id={`pm-goal-${item.id}`} label={t('fields.goal')} value={item.goalId ?? null} disabled={!mayEdit || !can.nameGoals} onChange={(goalId) => void mutations.setGoal(row, goalId)} />
                </PropertyRow>
            )}
            {estimateUnit && offers('estimate') && (
                <PropertyRow label={t('fields.estimate')} htmlFor={`pm-estimate-${item.id}`} required={requiredMark('estimate')}>
                    <EstimateInput id={`pm-estimate-${item.id}`} unit={estimateUnit} value={countedEstimate(estimateUnit, item)} disabled={!mayEdit} onChange={(value) => void mutations.setEstimate(row, estimateUnit, value)} />
                </PropertyRow>
            )}
            {offers('dueDate') && (
                <PropertyRow label={t('fields.dueDate')} htmlFor={`pm-due-${item.id}`} required={requiredMark('dueDate')}>
                    <DatePicker id={`pm-due-${item.id}`} value={parseYMD(item.dueDate)} disabled={!mayEdit} clearable onChange={(d) => void mutations.updateFields(row, { dueDate: toYMD(d) })} />
                </PropertyRow>
            )}
            {offers('startDate') && (
                <PropertyRow label={t('fields.startDate')} htmlFor={`pm-start-${item.id}`} required={requiredMark('startDate')}>
                    <DatePicker id={`pm-start-${item.id}`} value={parseYMD(item.startDate)} disabled={!mayEdit} clearable onChange={(d) => void mutations.updateFields(row, { startDate: toYMD(d) })} />
                </PropertyRow>
            )}
            {!guest && (
                <PropertyRow label={t('fields.repeat')}>
                    <RepeatControl itemId={item.id} hasDueDate={item.dueDate !== null} />
                </PropertyRow>
            )}
            {liveFields
                .filter((f) => offers(`cf:${f.id}`))
                .map((field) => (
                    <PropertyRow key={field.id} label={field.name} htmlFor={`pm-cf-${field.id}-${item.id}`} required={requiredMark(`cf:${field.id}`)}>
                        <CustomFieldInput
                            id={`pm-cf-${field.id}-${item.id}`}
                            field={field}
                            value={item.customFields?.[field.id]}
                            disabled={!mayEdit}
                            onChange={(value) => void mutations.setCustomField(row, field.id, value)}
                        />
                    </PropertyRow>
                ))}
            {gaps.length > 0 && (
                <p className="text-xs text-content-warning" role="status">
                    {t('fieldSet.missing', { fields: gaps.map(fieldName).join(', ') })}
                </p>
            )}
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
                        {offers('description') && (
                            <section aria-labelledby={`pm-description-${item.id}`} className="space-y-tight">
                                <Heading level={3} as="h2" id={`pm-description-${item.id}`}>
                                    {t('fields.description')}
                                </Heading>
                                {mayEdit && description !== null ? (
                                    <>
                                        <ItemTextBox
                                            projectId={item.projectId}
                                            id={`pm-description-input-${item.id}`}
                                            initial={description.doc}
                                            onChange={(doc) => setDescription((d) => d && { ...d, doc, changed: true })}
                                            onSubmit={() => void saveDescription()}
                                            label={t('fields.description')}
                                            autoFocus
                                        />
                                        <div className="flex gap-tight">
                                            <Button variant="secondary" size="sm" text={t('detail.saveDescription')} disabled={!description.changed} onClick={() => void saveDescription()} />
                                            <Button variant="ghost" size="sm" text={t('detail.cancel')} onClick={() => setDescription(null)} />
                                        </div>
                                    </>
                                ) : (
                                    <>
                                        {item.description ? <ItemRichText document={item.description} mentions={item.descriptionMentions} /> : <p className="text-sm text-content-muted">{t('detail.noDescription')}</p>}
                                        {mayEdit && <Button id={`pm-edit-description-${item.id}`} variant="ghost" size="sm" text={t('detail.editDescription')} onClick={() => setDescription({ base: { text: item.description, version: item.version }, doc: item.description, changed: false })} />}
                                    </>
                                )}
                            </section>
                        )}
                        {asksWhyLate && <WhyLatePanel about={{ kind: 'ITEM', workItemId: item.id }} stamp={String(item.version)} />}
                        <PinnedAnswer item={item} row={row} canEdit={mayEdit && !guest} />
                        {!guest && <LazyDelegatePanel item={item} {...arriving('session')} onOpenComment={(id) => goTo('comment', id)} />}
                        {can.files && <AttachmentsPanel workItemId={item.id} />}
                        {!guest && <LazyReviewSteps workItemId={item.id} projectId={item.projectId} viewerId={viewerId} />}
                        <WorkItemChecklistRecords workItemId={item.id} project={archived ? null : (config.projectById.get(item.projectId) ?? null)} />
                        {(can.time?.view || can.time?.track) && <TimePanel itemId={item.id} itemKey={item.key} tracks={can.time.track} estimateMinutes={estimateUnit === 'HOURS' ? (item.estimateMinutes ?? null) : null} />}
                        {!guest && <WatchersPanel workItemId={item.id} projectId={item.projectId} canEdit={mayEdit} />}
                    </div>
                );
            case 'sub-items':
                return <SubItemsPanel parent={row} canCreate={can.create && !archived} canEdit={mayEdit} onOpen={openItem} />;
            case 'links':
                return (
                    <div className="space-y-section">
                        <RelationsPanel workItemId={item.id} canEdit={mayEdit} />
                        <LinksPanel workItemId={item.id} canEdit={mayEdit} />
                        <MentionedInPages workItemId={item.id} />
                        {can.related && <RelatedToItem workItemId={item.id} />}
                    </div>
                );
            case 'comments':
                return (
                    <CommentsPanel
                        item={item}
                        canComment={can.comment && !archived}
                        answer={{ commentId: item.answerCommentId ?? null, onMark: markAnswer.mark }}
                        onWriting={setWritingComment}
                        {...arriving('comment')}
                        onOpenSession={(id) => goTo('session', id)}
                    />
                );
            case 'activity':
                return (
                    <div className="space-y-section">
                        <ActivityPanel key={item.id} workItemId={item.id} />
                        {!guest && item.imported !== false && <ImportedChanges workItemId={item.id} />}
                    </div>
                );
        }
    };

    const tabs = TABS.map((key) => ({
        key,
        label: t(`detail.tabs.${key}`),
        ...(key === 'sub-items' && item ? { count: item.counts.subItems } : {}),
        ...(key === 'comments' && item ? { count: item.counts.comments } : {}),
    }));

    const meta = item && (
        <div className="space-y-tight">
            <AncestryBreadcrumb workItemId={item.id} onOpenItem={openItem} />
            <div className="flex flex-wrap items-center gap-tight text-xs text-content-muted">
                <span className="font-mono">{item.key}</span>
                <StateBadge name={item.state?.name ?? config.stateById.get(item.stateId)?.name} category={item.stateCategory} />
                <PriorityBadge priority={item.priority} />
                {item.type && <span>{item.type.name}</span>}
                {project && <ProjectName isPrivate={project.isPrivate}>{project.name}</ProjectName>}
                {project && !guest && <WhoCanSeeLink keyPrefix={project.keyPrefix} />}
                {archived && <span>{t('detail.archivedProject')}</span>}
                {item.parent && (
                    <span>
                        {t('detail.subItemOf')}{' '}
                        <button type="button" className="underline" onClick={() => openItem(item.parent!)}>
                            {item.parent.key}
                        </button>
                    </span>
                )}
                {!guest && <LazyItemHereNow key={item.id} workItemId={item.id} doing={doing} />}
            </div>
            {/* 6.3e: its creator is the person the agent worked for, who never said yes to it. */}
            {item.byAgent && <p className="text-xs text-content-muted">{t('detail.madeBy', { who: whoWrote(item.createdByUserId, item.byAgent) })}</p>}
        </div>
    );

    const actions = can.delete && item && <Button id={`pm-delete-${item.id}`} variant="secondary" text={t('detail.deleteItem')} onClick={remove} />;

    if (variant === 'sheet') {
        return (
            <OffersInProject projectId={item!.projectId}>
                <div className="space-y-section" data-testid="pm-work-item-sheet-body">
                    <div className="space-y-tight">
                        {meta}
                        <Heading level={2}>{item!.title}</Heading>
                        <div className="flex flex-wrap gap-tight">
                            <TextLink external href={tenantHref(workItemPagePath(item!.key))} tone="underline" className="text-sm">
                                {t('detail.openFullPage')}
                            </TextLink>
                            {actions}
                        </div>
                    </div>
                    <ToggleGroup ariaLabel={t('detail.sections')} options={tabs.map((x) => ({ value: x.key, label: x.label }))} selected={tab} selectAction={(v) => openTab(v as DetailTab)} />
                    {sectionFor(tab)}
                    {markAnswer.dialog}
                </div>
            </OffersInProject>
        );
    }

    return (
        <OffersInProject projectId={item?.projectId}>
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
                onTabChange={openTab}
                rail={properties || undefined}
            >
                {sectionFor(tab)}
                {markAnswer.dialog}
            </EntityDetailLayout>
        </OffersInProject>
    );
}
