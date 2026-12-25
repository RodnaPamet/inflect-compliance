'use client';

/**
 * The builder's "Then" (Islestone modules A35e, A36b, A38e and 6.3d; Islestone's
 * `builder/ActionFields.tsx`, sub-phases 5.1b, 5.1d and 5.4b, same licensor): one
 * action and its form. An action that needs a key the saver lacks is still shown, so they see
 * what it would need; the builder names the key and does not save, and the
 * server refuses it again.
 */
import { useTranslations } from 'next-intl';
import { useMemo } from 'react';

import { REVIEW_LIMITS } from '@/app-layer/domain/pm/review-limits';
import { useChatChannels } from '@/components/pm/chat/use-chat';
import { useAllUsableRecipientLists } from '@/components/pm/recipient-lists/use-recipient-lists';
import { useWebhooks } from '@/components/pm/webhooks/use-webhooks';
import { useProjectCustomFields } from '@/components/pm/work-items/data/use-custom-fields';
import { useDelegateOptions } from '@/components/pm/work-items/data/use-delegate';
import { useItemTemplates } from '@/components/pm/work-items/data/use-item-templates';
import { CustomFieldInput } from '@/components/pm/work-items/fields/CustomFieldInput';
import { Checkbox } from '@/components/ui/checkbox';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import {
    AGENT_TEXT_MAX,
    AUTOMATION_ACTION_TYPES,
    COMMENT_BODY_MAX,
    CREATED_TITLE_MAX,
    NOTICE_WORDS_MAX,
    NOTIFY_CHAT_CHANNELS_MAX,
    NOTIFY_ROLES,
    REVIEW_STEP_MODES,
    type AutomationActionTypeName,
    type NotifyRole,
} from '@/lib/pm/automation/action-config';
import { SET_FIELD_NAMES, TEXT_PLACEHOLDERS, type DateDraft, type Priority, type RuleDraft, type SetFieldName } from '@/lib/pm/automation/rule-draft';
import type { AutomationRuleData } from '@/lib/pm/automation/types';
import type { CustomFieldValueData } from '@/lib/pm/work-items/custom-fields';
import { Heading } from '@inflect/ui/components/ui/typography';

import { Choose, ChooseMany, ChooseRadio, type BuilderOptions, type Option } from './pickers';

interface Props {
    draft: RuleDraft;
    setDraft: (next: RuleDraft) => void;
    opts: BuilderOptions;
}

interface ActionFieldsProps extends Props {
    itemTrigger: boolean;
    /** The viewer manages webhooks, so may read them and point a rule at one. */
    webhooks: boolean;
    /** The same for Slack channels, where the deployment opened Slack. */
    chatChannels: boolean;
    /** The viewer may hand work to agents, so may read which can take it. */
    agents: boolean;
    /** The agent the saved rule names, which may be none of those any more. */
    savedAgent: AutomationRuleData['agent'];
}

export function ActionFields({ itemTrigger, webhooks, chatChannels, agents, savedAgent, ...props }: ActionFieldsProps) {
    const t = useTranslations('modules.pm.automations');
    const { draft, setDraft } = props;
    const actions = useMemo<Option[]>(() => AUTOMATION_ACTION_TYPES.map((a) => ({ value: a, label: t(`actions.${a}`) })), [t]);
    return (
        <section aria-labelledby="pm-automation-then" className="space-y-default">
            <Heading level={3} as="h2" id="pm-automation-then">
                {t('builder.then')}
            </Heading>
            <FormField label={t('builder.action')} required description={itemTrigger || !draft.triggerEvent ? undefined : t('builder.actionsWithoutItem')}>
                <Choose id="pm-automation-action" value={draft.actionType} options={actions} placeholder={t('builder.pickAction')} onChange={(v) => v && setDraft({ ...draft, actionType: v as AutomationActionTypeName })} />
            </FormField>
            {draft.actionType === 'NOTIFY' && <NotifyForm {...props} chatChannels={chatChannels} />}
            {draft.actionType === 'CREATE_WORK_ITEM' && <CreateItemForm {...props} />}
            {draft.actionType === 'SET_FIELD' && <SetFieldForm {...props} />}
            {draft.actionType === 'ASSIGN' && <AssignForm {...props} />}
            {draft.actionType === 'ADD_COMMENT' && <CommentForm {...props} />}
            {draft.actionType === 'ADD_REVIEW_STEP' && <ReviewStepForm {...props} />}
            {draft.actionType === 'WEBHOOK' && (webhooks ? <WebhookForm {...props} /> : <p className="text-sm text-content-muted">{t('builder.webhookNeedsKey')}</p>)}
            {draft.actionType === 'HAND_TO_AGENT' && (agents ? <HandToAgentForm {...props} saved={savedAgent} /> : <p className="text-sm text-content-muted">{t('builder.agentNeedsKey')}</p>)}
        </section>
    );
}

/** The recipient lists the viewer may use. */
function useListOptions(): Option[] {
    const { data: lists } = useAllUsableRecipientLists(true);
    return useMemo<Option[]>(() => (lists ?? []).map((l) => ({ value: l.id, label: l.name })), [lists]);
}

/** The Slack channels the words are also posted to (A38e): those that take posts, and any the rule names already. */
function ChannelsField({ chosen, onChange }: { chosen: string[]; onChange: (ids: string[]) => void }) {
    const t = useTranslations('modules.pm.automations');
    const { data } = useChatChannels(true);
    const options = useMemo<Option[]>(
        () => (data?.channels ?? []).filter((c) => c.postable || chosen.includes(c.id)).map((c) => ({ value: c.id, label: c.postable ? `#${c.name}` : t('builder.channelStopped', { name: c.name }) })),
        [data, chosen, t],
    );
    return (
        <FormField label={t('builder.channels')} description={t('builder.channelsHint', { max: NOTIFY_CHAT_CHANNELS_MAX })}>
            <ChooseMany id="pm-automation-channels" values={chosen} options={options} placeholder={t('builder.pickChannels')} onChange={(ids) => onChange(ids.slice(0, NOTIFY_CHAT_CHANNELS_MAX))} />
        </FormField>
    );
}

function NotifyForm({ draft, setDraft, opts, chatChannels }: Props & { chatChannels: boolean }) {
    const t = useTranslations('modules.pm.automations');
    const listOptions = useListOptions();
    const roleOptions = useMemo<Option[]>(() => NOTIFY_ROLES.map((r) => ({ value: r, label: t(`roles.${r}`) })), [t]);
    const n = draft.notify;
    const set = (next: Partial<RuleDraft['notify']>) => setDraft({ ...draft, notify: { ...n, ...next } });
    return (
        <div className="space-y-default">
            <FormField label={t('builder.words')} required description={t('builder.placeholdersHint', TEXT_PLACEHOLDERS)}>
                <Textarea id="pm-automation-words" value={n.words} maxLength={NOTICE_WORDS_MAX} rows={3} onChange={(e) => set({ words: e.target.value })} />
            </FormField>
            <FormField label={t('builder.roles')}>
                <ChooseMany id="pm-automation-roles" values={n.roles} options={roleOptions} placeholder={t('builder.pickRoles')} onChange={(v) => set({ roles: v as NotifyRole[] })} />
            </FormField>
            <FormField label={t('builder.people')}>
                <ChooseMany id="pm-automation-people" values={n.userIds} options={opts.person} placeholder={t('builder.pickPeople')} onChange={(v) => set({ userIds: v })} />
            </FormField>
            <FormField label={t('builder.lists')}>
                <ChooseMany id="pm-automation-lists" values={n.recipientListIds} options={listOptions} placeholder={t('builder.pickLists')} onChange={(v) => set({ recipientListIds: v })} />
            </FormField>
            {chatChannels && <ChannelsField chosen={n.chatChannelIds} onChange={(v) => set({ chatChannelIds: v })} />}
            {!chatChannels && n.chatChannelIds.length > 0 && <p className="text-sm text-content-muted">{t('builder.channelsNeedKey')}</p>}
        </div>
    );
}

function CreateItemForm({ draft, setDraft, opts }: Props) {
    const t = useTranslations('modules.pm.automations');
    const c = draft.createItem;
    const set = (next: Partial<RuleDraft['createItem']>) => setDraft({ ...draft, createItem: { ...c, ...next } });
    // A project's rule makes items in its own project alone; one already named elsewhere stays shown, to be changed.
    const projects = draft.projectId ? opts.project.filter((p) => p.value === draft.projectId || p.value === c.projectId) : opts.project;
    const { data: templates } = useItemTemplates(c.projectId || null);
    const templateOptions = useMemo<Option[]>(() => (templates ?? []).map((x) => ({ value: x.id, label: x.name })), [templates]);
    return (
        <div className="space-y-default">
            <FormField label={t('builder.createProject')} required>
                <Choose id="pm-automation-create-project" value={c.projectId} options={projects} placeholder={t('builder.pickProject')} onChange={(v) => set({ projectId: v, templateId: '', stateId: '' })} />
            </FormField>
            {c.projectId && (
                <FormField label={t('builder.template')} description={t('builder.templateHint')}>
                    <Choose id="pm-automation-create-template" value={c.templateId} options={templateOptions} placeholder={t('builder.withoutTemplate')} onChange={(v) => set({ templateId: v })} />
                </FormField>
            )}
            <FormField label={t('builder.type')} required={!c.templateId}>
                <Choose id="pm-automation-create-type" value={c.typeId} options={opts.type} placeholder={t('builder.pickType')} onChange={(v) => set({ typeId: v })} />
            </FormField>
            <FormField label={t('builder.title')} required={!c.templateId} description={t('builder.placeholdersHint', TEXT_PLACEHOLDERS)}>
                <Input id="pm-automation-create-title" value={c.title} maxLength={CREATED_TITLE_MAX} onChange={(e) => set({ title: e.target.value })} />
            </FormField>
            {c.projectId && (
                <FormField label={t('builder.state')}>
                    <Choose id="pm-automation-create-state" value={c.stateId} options={opts.statesOf(c.projectId)} placeholder={t('builder.defaultState')} onChange={(v) => set({ stateId: v })} />
                </FormField>
            )}
            <FormField label={t('builder.priority')}>
                <Choose id="pm-automation-create-priority" value={c.priority} options={opts.priority} placeholder={t('builder.defaultPriority')} onChange={(v) => set({ priority: v as Priority | '' })} />
            </FormField>
            <FormField label={t('builder.assignee')}>
                <Choose id="pm-automation-create-assignee" value={c.assigneeId} options={opts.person} placeholder={t('builder.nobody')} onChange={(v) => set({ assigneeId: v })} />
            </FormField>
            <FormField label={t('builder.labels')}>
                <ChooseMany id="pm-automation-create-labels" values={c.labelIds} options={opts.label} placeholder={t('builder.pickLabels')} onChange={(v) => set({ labelIds: v })} />
            </FormField>
            <FormField label={t('builder.dueInDays')} description={t('builder.dueInDaysHint')}>
                <Input id="pm-automation-create-due" type="number" min={0} max={3650} value={c.dueInDays} onChange={(e) => set({ dueInDays: e.target.value })} />
            </FormField>
            <label className="flex items-center gap-tight text-sm" htmlFor="pm-automation-create-subitem">
                <Checkbox id="pm-automation-create-subitem" checked={c.asSubItem} onCheckedChange={(v) => set({ asSubItem: v === true })} />
                {t('builder.asSubItem')}
            </label>
        </div>
    );
}

function DateFields({ value, onChange }: { value: DateDraft; onChange: (d: DateDraft) => void }) {
    const t = useTranslations('modules.pm.automations');
    return (
        <div className="space-y-tight">
            <ChooseRadio
                idPrefix="pm-automation-set-date"
                label={t('builder.dateHow')}
                value={value.mode}
                options={(['offset', 'date', 'clear'] as const).map((mode) => ({ value: mode, label: t(`builder.dateMode.${mode}`) }))}
                onChange={(mode) => onChange({ ...value, mode })}
            />
            {value.mode === 'offset' && (
                <FormField label={t('builder.offsetDays')} description={t('builder.offsetDaysHint')}>
                    <Input id="pm-automation-set-date-days" type="number" min={-3650} max={3650} value={value.offsetDays} onChange={(e) => onChange({ ...value, offsetDays: e.target.value })} />
                </FormField>
            )}
            {value.mode === 'date' && (
                <FormField label={t('builder.date')}>
                    <DatePicker id="pm-automation-set-date-day" value={parseYMD(value.date || null)} onChange={(d) => onChange({ ...value, date: toYMD(d) ?? '' })} />
                </FormField>
            )}
        </div>
    );
}

/** The fields whose value is one record, which choosing nothing clears. */
const TARGET_LIST = { cycle: 'cycle', milestone: 'milestone', goal: 'goal', waitingOn: 'person' } as const;
const isTargetField = (field: SetFieldName): field is keyof typeof TARGET_LIST => field in TARGET_LIST;

function SetFieldForm(props: Props) {
    const { draft, setDraft, opts } = props;
    const t = useTranslations('modules.pm.automations');
    const s = draft.setField;
    const set = (next: Partial<RuleDraft['setField']>) => setDraft({ ...draft, setField: { ...s, ...next } });
    const offersFields = draft.projectId !== null || s.field === 'customField';
    const fieldOptions = useMemo<Option[]>(() => SET_FIELD_NAMES.filter((f) => f !== 'customField' || offersFields).map((f) => ({ value: f, label: t(`setFields.${f}`) })), [offersFields, t]);
    const { field } = s;
    return (
        <div className="space-y-default">
            <FormField label={t('builder.setWhich')} required>
                <Choose id="pm-automation-set-field" value={field} options={fieldOptions} placeholder={t('builder.pickField')} onChange={(v) => v && set({ field: v as SetFieldName, targetId: '', fieldId: '', fieldValue: null })} />
            </FormField>
            {field === 'state' && (
                <FormField label={t('builder.state')} required>
                    <Choose id="pm-automation-set-state" value={s.stateId} options={draft.projectId ? opts.statesOf(draft.projectId) : opts.state} placeholder={t('builder.pickState')} onChange={(v) => set({ stateId: v })} />
                </FormField>
            )}
            {field === 'priority' && (
                <FormField label={t('builder.priority')} required>
                    <Choose id="pm-automation-set-priority" value={s.priority} options={opts.priority} placeholder={t('builder.defaultPriority')} onChange={(v) => v && set({ priority: v as Priority })} />
                </FormField>
            )}
            {(field === 'startDate' || field === 'dueDate') && <DateFields value={s.date} onChange={(date) => set({ date })} />}
            {field === 'labels' && (
                <>
                    <FormField label={t('builder.addLabels')}>
                        <ChooseMany id="pm-automation-set-add" values={s.add} options={opts.label} placeholder={t('builder.pickLabels')} onChange={(v) => set({ add: v })} />
                    </FormField>
                    <FormField label={t('builder.removeLabels')}>
                        <ChooseMany id="pm-automation-set-remove" values={s.remove} options={opts.label} placeholder={t('builder.pickLabels')} onChange={(v) => set({ remove: v })} />
                    </FormField>
                </>
            )}
            {isTargetField(field) && (
                <FormField label={t(`fieldNames.${field}`)} description={t('builder.clearsWhenEmpty')}>
                    <Choose
                        id="pm-automation-set-target"
                        value={s.targetId}
                        options={field === 'milestone' ? opts.milestonesOf(draft.projectId) : opts[TARGET_LIST[field]]}
                        placeholder={field === 'waitingOn' ? t('builder.nobody') : t('builder.nothing')}
                        onChange={(v) => set({ targetId: v })}
                    />
                </FormField>
            )}
            {field === 'customField' && (draft.projectId ? <CustomFieldValue {...props} projectId={draft.projectId} /> : <p className="text-sm text-content-muted">{t('builder.customFieldNeedsProject')}</p>)}
        </div>
    );
}

/** An unticked box and an empty choice clear the field, as an empty text does. */
const clears = (v: CustomFieldValueData | null) => v === false || (Array.isArray(v) && v.length === 0);

/** A project rule's custom field, and the value it sets, in the control the item's own page has for it. */
function CustomFieldValue({ projectId, draft, setDraft }: Props & { projectId: string }) {
    const t = useTranslations('modules.pm.automations');
    const fields = useProjectCustomFields(projectId).filter((f) => !f.archived);
    const s = draft.setField;
    const set = (next: Partial<RuleDraft['setField']>) => setDraft({ ...draft, setField: { ...s, ...next } });
    const field = fields.find((f) => f.id === s.fieldId);
    return (
        <>
            <FormField label={t('builder.customField')} required>
                <Choose id="pm-automation-set-cf" value={s.fieldId} options={fields.map((f) => ({ value: f.id, label: f.name }))} placeholder={t('builder.pickField')} onChange={(v) => set({ fieldId: v, fieldValue: null })} />
            </FormField>
            {field && (
                <FormField label={t('builder.value')} description={t('builder.clearsWhenEmpty')}>
                    <CustomFieldInput id="pm-automation-set-cf-value" field={field} value={(s.fieldValue ?? undefined) as CustomFieldValueData | undefined} onChange={(v) => set({ fieldValue: clears(v) ? null : v })} />
                </FormField>
            )}
        </>
    );
}

function AssignForm({ draft, setDraft, opts }: Props) {
    const t = useTranslations('modules.pm.automations');
    const a = draft.assign;
    return (
        <div className="space-y-default">
            <ChooseRadio
                idPrefix="pm-automation-assign"
                label={t('builder.assignHow')}
                value={a.kind}
                options={(['member', 'creator', 'nobody'] as const).map((kind) => ({ value: kind, label: t(`builder.assignKind.${kind}`) }))}
                onChange={(kind) => setDraft({ ...draft, assign: { ...a, kind } })}
            />
            {a.kind === 'member' && (
                <FormField label={t('builder.assignee')} required>
                    <Choose id="pm-automation-assignee" value={a.userId} options={opts.person} placeholder={t('builder.pickPerson')} onChange={(v) => setDraft({ ...draft, assign: { ...a, userId: v } })} />
                </FormField>
            )}
        </div>
    );
}

function CommentForm({ draft, setDraft }: Props) {
    const t = useTranslations('modules.pm.automations');
    return (
        <FormField label={t('builder.commentBody')} required description={t('builder.commentHint', TEXT_PLACEHOLDERS)}>
            <Textarea id="pm-automation-comment" value={draft.comment.body} maxLength={COMMENT_BODY_MAX} rows={4} onChange={(e) => setDraft({ ...draft, comment: { body: e.target.value } })} />
        </FormField>
    );
}

/** One step after those the item's review has (its decision 627). Automation never responds to one. */
function ReviewStepForm({ draft, setDraft, opts }: Props) {
    const t = useTranslations('modules.pm.automations');
    const listOptions = useListOptions();
    const r = draft.reviewStep;
    const set = (next: Partial<RuleDraft['reviewStep']>) => setDraft({ ...draft, reviewStep: { ...r, ...next } });
    return (
        <div className="space-y-default">
            <p className="text-xs text-content-muted">{t('builder.reviewStepHint')}</p>
            <FormField label={t('builder.reviewStepName')} required>
                <Input id="pm-automation-review-name" value={r.name} maxLength={REVIEW_LIMITS.stepNameMax} onChange={(e) => set({ name: e.target.value })} />
            </FormField>
            <ChooseRadio idPrefix="pm-automation-review-mode" label={t('builder.reviewStepMode')} value={r.mode} options={REVIEW_STEP_MODES.map((mode) => ({ value: mode, label: t(`builder.reviewStepModes.${mode}`) }))} onChange={(mode) => set({ mode })} />
            <FormField label={t('builder.reviewStepDue')} description={t('builder.reviewStepDueHint', { min: REVIEW_LIMITS.minDueInWorkingDays, max: REVIEW_LIMITS.maxDueInWorkingDays })}>
                <Input id="pm-automation-review-due" type="number" min={REVIEW_LIMITS.minDueInWorkingDays} max={REVIEW_LIMITS.maxDueInWorkingDays} value={r.dueInWorkingDays} onChange={(e) => set({ dueInWorkingDays: e.target.value })} />
            </FormField>
            <FormField label={t('builder.reviewStepPeople')}>
                <ChooseMany id="pm-automation-review-people" values={r.memberIds} options={opts.person} placeholder={t('builder.pickPeople')} onChange={(v) => set({ memberIds: v })} />
            </FormField>
            <FormField label={t('builder.lists')}>
                <ChooseMany id="pm-automation-review-lists" values={r.recipientListIds} options={listOptions} placeholder={t('builder.pickLists')} onChange={(v) => set({ recipientListIds: v })} />
            </FormField>
        </div>
    );
}

/** A webhook of Settings, Webhooks (its decision 659): the workspace's, or the rule's own project's. */
function WebhookForm({ draft, setDraft }: Props) {
    const t = useTranslations('modules.pm.automations');
    const { data } = useWebhooks(true);
    const options = useMemo<Option[]>(
        () => (data?.webhooks ?? []).filter((w) => w.project === null || w.project.id === draft.projectId).map((w) => ({ value: w.id, label: w.project ? `${w.name} (${w.project.name})` : w.name })),
        [data, draft.projectId],
    );
    return (
        <FormField label={t('builder.webhook')} required description={t('builder.webhookHint')}>
            <Choose id="pm-automation-webhook" value={draft.webhook.webhookId} options={options} placeholder={t('builder.pickWebhook')} onChange={(v) => setDraft({ ...draft, webhook: { webhookId: v } })} />
        </FormField>
    );
}

/**
 * The agent the item is handed to and what it is asked (6.3d). The words are sent
 * as they stand: an item's title is what other people wrote, and filled in here it
 * would reach the agent as part of its task. The agents are those that can take
 * work now, and the one the saved rule names, which says so when it no longer can.
 */
function HandToAgentForm({ draft, setDraft, saved }: Props & { saved: AutomationRuleData['agent'] }) {
    const t = useTranslations('modules.pm.automations');
    const ready = useDelegateOptions(true);
    const options = useMemo<Option[]>(() => {
        const able = ready.map((a) => ({ value: a.id, label: a.name }));
        if (!saved || ready.some((a) => a.id === saved.id)) return able;
        return [{ value: saved.id, label: saved.name === null ? t('builder.agentGone') : saved.ready ? saved.name : t('builder.agentStopped', { name: saved.name }) }, ...able];
    }, [ready, saved, t]);
    const h = draft.handToAgent;
    const set = (next: Partial<RuleDraft['handToAgent']>) => setDraft({ ...draft, handToAgent: { ...h, ...next } });
    return (
        <div className="space-y-default">
            <FormField label={t('builder.agent')} required description={t('builder.agentHint')}>
                <Choose id="pm-automation-agent" value={h.agentId} options={options} placeholder={t('builder.pickAgent')} onChange={(v) => set({ agentId: v })} />
            </FormField>
            <FormField label={t('builder.agentText')} required description={t('builder.agentTextHint', { max: AGENT_TEXT_MAX })}>
                <Textarea id="pm-automation-agent-text" value={h.text} maxLength={AGENT_TEXT_MAX} rows={4} onChange={(e) => set({ text: e.target.value })} />
            </FormField>
            <p className="text-sm">{t('builder.agentRights')}</p>
            <p className="text-sm text-content-muted">{t('builder.agentSkips')}</p>
        </div>
    );
}
