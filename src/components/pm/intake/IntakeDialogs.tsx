'use client';

/**
 * The PM Intake page's triage dialogs (Islestone module A8; Islestone's
 * `IntakeDialogs.tsx`, same licensor): accept (the item's project, type, state, priority and
 * assignee, read from the server's view configuration, and what the chosen
 * type requires beyond them, A10b; filled in by an AI model where the person
 * asked for that, with why beside each field, 7.2b), decline (a reason, an explanation
 * and an internal remark; as spam, "Block this sender" for a person who may
 * manage intake, when the request has an address, A9c), merge (into a work item by its key, or into
 * another open request), snooze (until a date after today) and move. Each
 * sends the version the person read; the server's refusal is shown in the
 * dialog.
 */
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';

import { Checkbox } from '@/components/ui/checkbox';
import { Combobox } from '@/components/ui/combobox';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { sightOfRefusedMove } from '@/components/pm/projects/access/access-data';
import { MoveSightNotice } from '@/components/pm/projects/access/AccessEnds';
import { useProjectLabel } from '@/components/pm/projects/access/PrivateMark';
import { SettingsFormModal } from '@/components/pm/settings/SettingsFormModal';
import { useProjectCustomFields } from '@/components/pm/work-items/data/use-custom-fields';
import { useFieldSet, useRefusalText } from '@/components/pm/work-items/data/use-field-sets';
import { useWorkConfig } from '@/components/pm/work-items/data/use-work-config';
import { EstimateInput } from '@/components/pm/work-items/fields/EstimateInput';
import { AssigneePicker, CyclePicker, GoalPicker, LabelsPicker, MilestonePicker, PriorityPicker, StatePicker, TypePicker, WaitingOnPicker } from '@/components/pm/work-items/pickers';
import { apiGet } from '@/lib/api-client';
import { shownInDialog } from '@/lib/pm/intake/suggestion';
import { INTAKE_DECLINE_REASONS, type IntakeDeclineReason, type IntakeRequestDetail, type IntakeRequestRow, type IntakeSuggestion, type SimilarToRequest } from '@/lib/pm/intake/types';
import type { MoveChangesSight } from '@/lib/pm/projects/access';
import { estimateColumnOf } from '@/lib/pm/work-items/estimate';
import { requirementOf, type FieldKey } from '@/lib/pm/work-items/field-sets';
import type { WorkItemPriority } from '@/lib/pm/work-items/types';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

import { INTAKE_PATHS, intakeRefusal, useIntakeApi } from './data/intake-data';

export type IntakeDialogKind = 'accept' | 'decline' | 'merge' | 'snooze' | 'move';

interface DialogProps {
    request: IntakeRequestDetail;
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onDone: (next: IntakeRequestDetail) => void;
}

interface AcceptProps {
    /** What an AI model would accept it with (7.2b): the fields open with it, and the person has the last word on each. */
    suggestion?: IntakeSuggestion | null;
}

function AcceptDialog({ request, open, onOpenChange, onDone, suggestion }: DialogProps & AcceptProps) {
    const tAccept = useTranslations('modules.pm.intake.accept');
    const tSuggest = useTranslations('modules.pm.intake.suggest');
    const config = useWorkConfig();
    const { send } = useIntakeApi();
    const liveProjects = useMemo(() => config.projects.filter((p) => !p.archived), [config]);
    // As the dialog opens: what the page's lists still hold of it.
    const [suggested] = useState(() => (suggestion ? shownInDialog(suggestion, request.projectId, config) : null));
    const shown = suggested?.shown;
    const [projectId, setProjectId] = useState(shown?.projectId ?? request.projectId);
    const teamId = config.projectById.get(projectId)?.teamId ?? '';
    const openStates = config.statesOfTeam(teamId).filter((s) => s.category === 'BACKLOG' || s.category === 'UNSTARTED');
    const [typeId, setTypeId] = useState(shown?.typeId ?? config.types[0]?.id ?? '');
    const [stateId, setStateId] = useState('');
    const [priority, setPriority] = useState<WorkItemPriority>(shown?.priority ?? 'NONE');
    const [assigneeId, setAssigneeId] = useState<string | null>(null);
    // The type's field set (A10b): a hidden field is not offered, a required
    // one is marked, and the fields a type may require beyond these are
    // offered when it does. A custom field the answers leave empty is named
    // by the server's refusal.
    const [waitingOnUserId, setWaitingOnUserId] = useState<string | null>(null);
    const [labelIds, setLabelIds] = useState<string[]>(shown?.labelIds ?? []);
    const [cycleId, setCycleId] = useState<string | null>(null);
    const [milestoneId, setMilestoneId] = useState<string | null>(null);
    const [goalId, setGoalId] = useState<string | null>(null);
    const [dueDate, setDueDate] = useState<string | null>(null);
    const [startDate, setStartDate] = useState<string | null>(null);
    // The estimate (A19b), in the target project's team's unit.
    const [estimate, setEstimate] = useState<number | null>(null);
    const estimateUnit = config.estimateUnitOfProject(projectId) ?? null;
    const refusalText = useRefusalText();
    const projectFields = useProjectCustomFields(projectId);
    const fieldSet = useFieldSet(typeId || undefined, projectId, projectFields.filter((f) => !f.archived).map((f) => f.id));
    const offered = (key: FieldKey) => requirementOf(fieldSet, key) !== 'HIDDEN';
    const isRequired = (key: FieldKey) => requirementOf(fieldSet, key) === 'REQUIRED';
    const withLabels = isRequired('labels') || (offered('labels') && (shown?.labelIds.length ?? 0) > 0);
    /** Why a field holds what it does, for as long as it does. */
    const why = (kept: boolean, sentence: string | undefined) => (kept && sentence ? tSuggest('why', { why: sentence }) : undefined);
    const changeProject = (next: string) => {
        setProjectId(next);
        // An estimate is in the team's unit.
        if (config.estimateUnitOfProject(next) !== estimateUnit) setEstimate(null);
        // Labels and a cycle are the team's, a milestone the project's.
        setLabelIds([]);
        setCycleId(null);
        setMilestoneId(null);
    };
    const whyLabels = (suggestion?.labels ?? [])
        .filter((l) => labelIds.includes(l.id))
        .map((l) => (
            <span key={l.id} className="block">
                {tSuggest('whyLabel', { label: config.labelById.get(l.id)?.name ?? '', why: l.why })}
            </span>
        ));
    const labelOf = useProjectLabel();
    const projectOptions = liveProjects.map((p) => ({ value: p.id, label: labelOf(p) }));
    const stateValue = openStates.some((s) => s.id === stateId) ? stateId : ((openStates.find((s) => s.isDefault) ?? openStates[0])?.id ?? '');

    return (
        <SettingsFormModal
            open={open}
            onOpenChange={onOpenChange}
            title={tAccept('title')}
            description={tAccept('description', { title: request.title })}
            submitLabel={tAccept('submit')}
            submitDisabled={!typeId}
            onSubmit={async () => {
                try {
                    const next = await send<IntakeRequestDetail>(
                        'POST',
                        `${INTAKE_PATHS.request(request.id)}/accept`,
                        {
                            typeId,
                            ...(offered('priority') ? { priority } : {}),
                            ...(projectId !== request.projectId ? { projectId } : {}),
                            ...(stateValue ? { stateId: stateValue } : {}),
                            ...(assigneeId && offered('assignee') ? { assigneeId } : {}),
                            ...(waitingOnUserId && isRequired('waitingOn') ? { waitingOnUserId } : {}),
                            // An empty list says that the suggested ones were taken off.
                            ...(withLabels && (labelIds.length > 0 || shown) ? { labelIds } : {}),
                            ...(cycleId && isRequired('cycle') ? { cycleId } : {}),
                            ...(milestoneId && isRequired('milestone') ? { milestoneId } : {}),
                            ...(goalId && isRequired('goal') ? { goalId } : {}),
                            ...(dueDate && isRequired('dueDate') ? { dueDate } : {}),
                            ...(startDate && isRequired('startDate') ? { startDate } : {}),
                            ...(estimate !== null && estimateUnit && isRequired('estimate') ? { [estimateColumnOf(estimateUnit)]: estimate } : {}),
                            ...(suggestion && shown ? { suggestion: { answerId: suggestion.answerId, ...shown } } : {}),
                        },
                        request.version,
                    );
                    onDone(next);
                    return null;
                } catch (err) {
                    return refusalText(err, tAccept('failed'));
                }
            }}
        >
            {suggestion && suggested && (
                <InlineNotice variant="info">
                    <p>{tSuggest('note', { model: suggestion.model })}</p>
                    {suggested.gone.length > 0 && <p>{tSuggest('gone', { fields: suggested.gone.map((field) => tAccept(field)).join(', ') })}</p>}
                </InlineNotice>
            )}
            <FormField label={tAccept('project')} description={why(projectId === shown?.projectId, suggestion?.project?.why)}>
                <Combobox
                    id="pm-intake-accept-project"
                    selected={projectOptions.find((o) => o.value === projectId) ?? null}
                    setSelected={(o) => o && changeProject(o.value)}
                    options={projectOptions}
                    caret
                    buttonProps={{ 'aria-label': tAccept('project') }}
                />
            </FormField>
            <FormField label={tAccept('type')} description={why(typeId === shown?.typeId, suggestion?.type?.why)}>
                <TypePicker id="pm-intake-accept-type" label={tAccept('type')} value={typeId} onChange={setTypeId} />
            </FormField>
            <FormField label={tAccept('state')} description={tAccept('stateHint')}>
                <StatePicker id="pm-intake-accept-state" label={tAccept('state')} teamId={teamId} value={stateValue} onChange={setStateId} />
            </FormField>
            {offered('priority') && (
                <FormField label={tAccept('priority')} required={isRequired('priority')} description={why(priority === shown?.priority, suggestion?.priority?.why)}>
                    <PriorityPicker id="pm-intake-accept-priority" label={tAccept('priority')} value={priority} onChange={setPriority} />
                </FormField>
            )}
            {offered('assignee') && (
                <FormField label={tAccept('assignee')} required={isRequired('assignee')}>
                    <AssigneePicker id="pm-intake-accept-assignee" projectId={projectId} label={tAccept('assignee')} value={assigneeId} onChange={setAssigneeId} />
                </FormField>
            )}
            {isRequired('waitingOn') && (
                <FormField label={tAccept('waitingOn')} required>
                    <WaitingOnPicker id="pm-intake-accept-waiting-on" projectId={projectId} value={waitingOnUserId} onChange={setWaitingOnUserId} />
                </FormField>
            )}
            {withLabels && (
                <FormField label={tAccept('labels')} required={isRequired('labels')} description={whyLabels.length > 0 ? whyLabels : undefined}>
                    <LabelsPicker id="pm-intake-accept-labels" label={tAccept('labels')} teamId={teamId} value={labelIds} onChange={setLabelIds} />
                </FormField>
            )}
            {isRequired('cycle') && (
                <FormField label={tAccept('cycle')} required>
                    <CyclePicker id="pm-intake-accept-cycle" teamId={teamId} value={cycleId} onChange={setCycleId} />
                </FormField>
            )}
            {isRequired('milestone') && (
                <FormField label={tAccept('milestone')} required>
                    <MilestonePicker id="pm-intake-accept-milestone" projectId={projectId} value={milestoneId} onChange={setMilestoneId} />
                </FormField>
            )}
            {isRequired('goal') && (
                <FormField label={tAccept('goal')} required>
                    <GoalPicker id="pm-intake-accept-goal" value={goalId} onChange={setGoalId} />
                </FormField>
            )}
            {estimateUnit && isRequired('estimate') && (
                <FormField label={tAccept('estimate')} required>
                    <EstimateInput id="pm-intake-accept-estimate" unit={estimateUnit} value={estimate} live onChange={setEstimate} />
                </FormField>
            )}
            {isRequired('dueDate') && (
                <FormField label={tAccept('dueDate')} required>
                    <DatePicker id="pm-intake-accept-due" value={parseYMD(dueDate)} onChange={(d) => setDueDate(toYMD(d))} clearable />
                </FormField>
            )}
            {isRequired('startDate') && (
                <FormField label={tAccept('startDate')} required>
                    <DatePicker id="pm-intake-accept-start" value={parseYMD(startDate)} onChange={(d) => setStartDate(toYMD(d))} clearable />
                </FormField>
            )}
        </SettingsFormModal>
    );
}

function DeclineDialog({ request, open, onOpenChange, onDone, mayBlockSender }: DialogProps & { mayBlockSender: boolean }) {
    const tDecline = useTranslations('modules.pm.intake.decline');
    const tReason = useTranslations('modules.pm.intake.reason');
    const { send } = useIntakeApi();
    const [reason, setReason] = useState<IntakeDeclineReason>('NOT_PLANNED');
    const [explanation, setExplanation] = useState('');
    const [remark, setRemark] = useState('');
    const [blockSender, setBlockSender] = useState(false);
    // "Block this sender" (A9c): a spam decline of a request with an address, offered under `pm_intake.manage`.
    const offerBlock = reason === 'SPAM' && mayBlockSender && request.senderBlockable;
    const options = INTAKE_DECLINE_REASONS.map((r) => ({ value: r, label: tReason(r) }));
    return (
        <SettingsFormModal
            open={open}
            onOpenChange={onOpenChange}
            title={tDecline('title')}
            description={tDecline('description', { title: request.title })}
            submitLabel={tDecline('submit')}
            onSubmit={async () => {
                try {
                    const next = await send<IntakeRequestDetail>(
                        'POST',
                        `${INTAKE_PATHS.request(request.id)}/decline`,
                        {
                            reason,
                            explanation: reason === 'SPAM' ? null : explanation.trim() || null,
                            remark: remark.trim() || null,
                            ...(offerBlock && blockSender ? { blockSender: true } : {}),
                        },
                        request.version,
                    );
                    onDone(next);
                    return null;
                } catch (err) {
                    return intakeRefusal(err, tDecline('failed'));
                }
            }}
        >
            <FormField label={tDecline('reason')}>
                <Combobox
                    id="pm-intake-decline-reason"
                    selected={options.find((o) => o.value === reason) ?? null}
                    setSelected={(o) => o && setReason(o.value as IntakeDeclineReason)}
                    options={options}
                    caret
                    buttonProps={{ 'aria-label': tDecline('reason') }}
                />
            </FormField>
            {reason !== 'SPAM' && (
                <FormField label={tDecline('explanation')} description={tDecline('explanationHint')}>
                    <Textarea id="pm-intake-decline-explanation" rows={3} maxLength={2000} value={explanation} onChange={(e) => setExplanation(e.target.value)} />
                </FormField>
            )}
            <FormField label={tDecline('remark')} description={tDecline('remarkHint')}>
                <Textarea id="pm-intake-decline-remark" rows={2} maxLength={2000} value={remark} onChange={(e) => setRemark(e.target.value)} />
            </FormField>
            {offerBlock && (
                <div className="flex items-start gap-tight">
                    <Checkbox id="pm-intake-decline-block" checked={blockSender} onCheckedChange={(v) => setBlockSender(v === true)} aria-describedby="pm-intake-decline-block-hint" />
                    <div className="space-y-tight">
                        <label htmlFor="pm-intake-decline-block" className="text-sm text-content-emphasis">
                            {tDecline('blockSender')}
                        </label>
                        <p id="pm-intake-decline-block-hint" className="text-xs text-content-muted">
                            {tDecline('blockSenderHint')}
                        </p>
                    </div>
                </div>
            )}
        </SettingsFormModal>
    );
}

interface MergeProps {
    openRequests: IntakeRequestRow[];
    /** Chosen already, from what looks like the request (7.2a); the person can still choose another. */
    mergeInto?: SimilarToRequest | null;
}

function MergeDialog({ request, open, onOpenChange, onDone, openRequests, mergeInto }: DialogProps & MergeProps) {
    const tMerge = useTranslations('modules.pm.intake.merge');
    const { send } = useIntakeApi();
    const apiUrl = useTenantApiUrl();
    const chosen = mergeInto?.type === 'request' ? mergeInto : null;
    const [key, setKey] = useState(mergeInto?.type === 'workItem' ? mergeInto.key : '');
    const [targetRequestId, setTargetRequestId] = useState<string | null>(chosen?.id ?? null);
    // The list holds the page's requests; the chosen one may be snoozed, of another project or further down.
    const listed = chosen && !openRequests.some((r) => r.id === chosen.id) ? [chosen, ...openRequests] : openRequests;
    const requestOptions = listed.filter((r) => r.id !== request.id).map((r) => ({ value: r.id, label: r.title }));
    return (
        <SettingsFormModal
            open={open}
            onOpenChange={onOpenChange}
            title={tMerge('title')}
            description={tMerge('description', { title: request.title })}
            submitLabel={tMerge('submit')}
            submitDisabled={!key.trim() && !targetRequestId}
            onSubmit={async () => {
                try {
                    let body: { workItemId: string } | { requestId: string };
                    if (key.trim()) {
                        const found = await apiGet<{ item?: { id: string } }>(apiUrl(`/pm/work-items/by-key/${encodeURIComponent(key.trim())}`));
                        if (!found.item?.id) return tMerge('notFound');
                        body = { workItemId: found.item.id };
                    } else {
                        body = { requestId: targetRequestId! };
                    }
                    const next = await send<IntakeRequestDetail>('POST', `${INTAKE_PATHS.request(request.id)}/merge`, body, request.version);
                    onDone(next);
                    return null;
                } catch (err) {
                    return intakeRefusal(err, tMerge('failed'));
                }
            }}
        >
            <FormField label={tMerge('key')} description={tMerge('keyHint')}>
                <Input id="pm-intake-merge-key" value={key} onChange={(e) => setKey(e.target.value)} placeholder={tMerge('keyPlaceholder')} />
            </FormField>
            {requestOptions.length > 0 && (
                <FormField label={tMerge('request')}>
                    <Combobox
                        id="pm-intake-merge-request"
                        selected={requestOptions.find((o) => o.value === targetRequestId) ?? null}
                        setSelected={(o) => setTargetRequestId(o?.value ?? null)}
                        options={requestOptions}
                        caret
                        buttonProps={{ 'aria-label': tMerge('request') }}
                    />
                </FormField>
            )}
        </SettingsFormModal>
    );
}

function SnoozeDialog({ request, open, onOpenChange, onDone }: DialogProps) {
    const tSnooze = useTranslations('modules.pm.intake.snooze');
    const { send } = useIntakeApi();
    const tomorrow = useMemo(() => {
        const d = new Date();
        d.setDate(d.getDate() + 1);
        return toYMD(d) ?? '';
    }, []);
    const [until, setUntil] = useState<string>(tomorrow);
    return (
        <SettingsFormModal
            open={open}
            onOpenChange={onOpenChange}
            title={tSnooze('title')}
            description={tSnooze('description', { title: request.title })}
            submitLabel={tSnooze('submit')}
            submitDisabled={!until}
            onSubmit={async () => {
                try {
                    const next = await send<IntakeRequestDetail>('POST', `${INTAKE_PATHS.request(request.id)}/snooze`, { until }, request.version);
                    onDone(next);
                    return null;
                } catch (err) {
                    return intakeRefusal(err, tSnooze('failed'));
                }
            }}
        >
            <FormField label={tSnooze('until')}>
                <DatePicker id="pm-intake-snooze-until" value={parseYMD(until)} onChange={(d) => setUntil(toYMD(d) ?? '')} />
            </FormField>
        </SettingsFormModal>
    );
}

function MoveDialog({ request, open, onOpenChange, onDone }: DialogProps) {
    const tMove = useTranslations('modules.pm.intake.move');
    const config = useWorkConfig();
    const { send } = useIntakeApi();
    const labelOf = useProjectLabel();
    const options = config.projects.filter((p) => !p.archived && p.id !== request.projectId).map((p) => ({ value: p.id, label: labelOf(p) }));
    const [projectId, setProjectId] = useState<string | null>(null);
    /** The server's question: the move changes who sees the request (8.4d). Another project asks anew. */
    const [sight, setSight] = useState<MoveChangesSight | null>(null);
    return (
        <SettingsFormModal
            open={open}
            onOpenChange={onOpenChange}
            title={tMove('title')}
            description={tMove('description', { title: request.title })}
            submitLabel={sight ? tMove('submitAnyway') : tMove('submit')}
            submitDisabled={!projectId}
            onSubmit={async () => {
                try {
                    const next = await send<IntakeRequestDetail>('POST', `${INTAKE_PATHS.request(request.id)}/move`, { projectId, ...(sight ? { confirmWhoSees: true } : {}) }, request.version);
                    onDone(next);
                    return null;
                } catch (err) {
                    const asked = sightOfRefusedMove(err);
                    if (asked) setSight(asked);
                    return asked ? '' : intakeRefusal(err, tMove('failed'));
                }
            }}
        >
            <FormField label={tMove('project')}>
                <Combobox
                    id="pm-intake-move-project"
                    selected={options.find((o) => o.value === projectId) ?? null}
                    setSelected={(o) => {
                        setProjectId(o?.value ?? null);
                        setSight(null);
                    }}
                    options={options}
                    caret
                    buttonProps={{ 'aria-label': tMove('project') }}
                />
            </FormField>
            {sight && <MoveSightNotice sight={sight} />}
        </SettingsFormModal>
    );
}

export function IntakeDialog({
    kind,
    openRequests,
    mergeInto,
    mayBlockSender,
    suggestion,
    ...props
}: DialogProps & MergeProps & AcceptProps & { kind: IntakeDialogKind; mayBlockSender: boolean }) {
    switch (kind) {
        case 'accept':
            return <AcceptDialog {...props} suggestion={suggestion} />;
        case 'decline':
            return <DeclineDialog {...props} mayBlockSender={mayBlockSender} />;
        case 'merge':
            return <MergeDialog {...props} openRequests={openRequests} mergeInto={mergeInto} />;
        case 'snooze':
            return <SnoozeDialog {...props} />;
        case 'move':
            return <MoveDialog {...props} />;
    }
}
