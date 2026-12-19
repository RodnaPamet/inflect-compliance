'use client';

/**
 * The PM Intake page's triage dialogs (Islestone module A8; Islestone's
 * `IntakeDialogs.tsx`, same licensor, without the field set's extra fields,
 * which arrive with the field sets, and "Block this sender", which comes with
 * A9): accept (the item's project, type, state, priority and assignee, read
 * from the server's view configuration), decline (a reason, an explanation
 * and an internal remark), merge (into a work item by its key, or into
 * another open request), snooze (until a date after today) and move. Each
 * sends the version the person read; the server's refusal is shown in the
 * dialog.
 */
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';

import { Combobox } from '@/components/ui/combobox';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { SettingsFormModal } from '@/components/pm/settings/SettingsFormModal';
import { useWorkConfig } from '@/components/pm/work-items/data/use-work-config';
import { AssigneePicker, PriorityPicker, StatePicker, TypePicker } from '@/components/pm/work-items/pickers';
import { apiGet } from '@/lib/api-client';
import { INTAKE_DECLINE_REASONS, type IntakeDeclineReason, type IntakeRequestDetail, type IntakeRequestRow } from '@/lib/pm/intake/types';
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

function AcceptDialog({ request, open, onOpenChange, onDone }: DialogProps) {
    const tAccept = useTranslations('modules.pm.intake.accept');
    const config = useWorkConfig();
    const { send } = useIntakeApi();
    const liveProjects = useMemo(() => config.projects.filter((p) => !p.archived), [config]);
    const [projectId, setProjectId] = useState(request.projectId);
    const teamId = config.projectById.get(projectId)?.teamId ?? '';
    const openStates = config.statesOfTeam(teamId).filter((s) => s.category === 'BACKLOG' || s.category === 'UNSTARTED');
    const [typeId, setTypeId] = useState(config.types[0]?.id ?? '');
    const [stateId, setStateId] = useState('');
    const [priority, setPriority] = useState<WorkItemPriority>('NONE');
    const [assigneeId, setAssigneeId] = useState<string | null>(null);
    const projectOptions = liveProjects.map((p) => ({ value: p.id, label: `${p.name} (${p.keyPrefix})` }));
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
                            priority,
                            ...(projectId !== request.projectId ? { projectId } : {}),
                            ...(stateValue ? { stateId: stateValue } : {}),
                            ...(assigneeId ? { assigneeId } : {}),
                        },
                        request.version,
                    );
                    onDone(next);
                    return null;
                } catch (err) {
                    return intakeRefusal(err, tAccept('failed'));
                }
            }}
        >
            <FormField label={tAccept('project')}>
                <Combobox
                    id="pm-intake-accept-project"
                    selected={projectOptions.find((o) => o.value === projectId) ?? null}
                    setSelected={(o) => o && setProjectId(o.value)}
                    options={projectOptions}
                    caret
                    buttonProps={{ 'aria-label': tAccept('project') }}
                />
            </FormField>
            <FormField label={tAccept('type')}>
                <TypePicker id="pm-intake-accept-type" label={tAccept('type')} value={typeId} onChange={setTypeId} />
            </FormField>
            <FormField label={tAccept('state')} description={tAccept('stateHint')}>
                <StatePicker id="pm-intake-accept-state" label={tAccept('state')} teamId={teamId} value={stateValue} onChange={setStateId} />
            </FormField>
            <FormField label={tAccept('priority')}>
                <PriorityPicker id="pm-intake-accept-priority" label={tAccept('priority')} value={priority} onChange={setPriority} />
            </FormField>
            <FormField label={tAccept('assignee')}>
                <AssigneePicker id="pm-intake-accept-assignee" label={tAccept('assignee')} value={assigneeId} onChange={setAssigneeId} />
            </FormField>
        </SettingsFormModal>
    );
}

function DeclineDialog({ request, open, onOpenChange, onDone }: DialogProps) {
    const tDecline = useTranslations('modules.pm.intake.decline');
    const tReason = useTranslations('modules.pm.intake.reason');
    const { send } = useIntakeApi();
    const [reason, setReason] = useState<IntakeDeclineReason>('NOT_PLANNED');
    const [explanation, setExplanation] = useState('');
    const [remark, setRemark] = useState('');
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
                        { reason, explanation: reason === 'SPAM' ? null : explanation.trim() || null, remark: remark.trim() || null },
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
        </SettingsFormModal>
    );
}

function MergeDialog({ request, open, onOpenChange, onDone, openRequests }: DialogProps & { openRequests: IntakeRequestRow[] }) {
    const tMerge = useTranslations('modules.pm.intake.merge');
    const { send } = useIntakeApi();
    const apiUrl = useTenantApiUrl();
    const [key, setKey] = useState('');
    const [targetRequestId, setTargetRequestId] = useState<string | null>(null);
    const requestOptions = openRequests.filter((r) => r.id !== request.id).map((r) => ({ value: r.id, label: r.title }));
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
    const options = config.projects.filter((p) => !p.archived && p.id !== request.projectId).map((p) => ({ value: p.id, label: `${p.name} (${p.keyPrefix})` }));
    const [projectId, setProjectId] = useState<string | null>(null);
    return (
        <SettingsFormModal
            open={open}
            onOpenChange={onOpenChange}
            title={tMove('title')}
            description={tMove('description', { title: request.title })}
            submitLabel={tMove('submit')}
            submitDisabled={!projectId}
            onSubmit={async () => {
                try {
                    const next = await send<IntakeRequestDetail>('POST', `${INTAKE_PATHS.request(request.id)}/move`, { projectId }, request.version);
                    onDone(next);
                    return null;
                } catch (err) {
                    return intakeRefusal(err, tMove('failed'));
                }
            }}
        >
            <FormField label={tMove('project')}>
                <Combobox
                    id="pm-intake-move-project"
                    selected={options.find((o) => o.value === projectId) ?? null}
                    setSelected={(o) => setProjectId(o?.value ?? null)}
                    options={options}
                    caret
                    buttonProps={{ 'aria-label': tMove('project') }}
                />
            </FormField>
        </SettingsFormModal>
    );
}

export function IntakeDialog({ kind, openRequests, ...props }: DialogProps & { kind: IntakeDialogKind; openRequests: IntakeRequestRow[] }) {
    switch (kind) {
        case 'accept':
            return <AcceptDialog {...props} />;
        case 'decline':
            return <DeclineDialog {...props} />;
        case 'merge':
            return <MergeDialog {...props} openRequests={openRequests} />;
        case 'snooze':
            return <SnoozeDialog {...props} />;
        case 'move':
            return <MoveDialog {...props} />;
    }
}
