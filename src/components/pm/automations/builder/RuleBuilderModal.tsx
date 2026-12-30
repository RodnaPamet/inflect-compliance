'use client';

/**
 * The rule builder (Islestone module A35e; Islestone's
 * `builder/RuleBuilderModal.tsx`, sub-phase 5.1b, same licensor): the name, the
 * workspace or one project, the trigger and its filter, the conditions on the
 * item, the action and its form, the Next and Otherwise rules, "Runs as
 * Automation" with what it acts with, and whether it is a draft, on or off. A
 * person who lacks a key the rule needs cannot save it here and is told which,
 * and the server refuses it again. The server's own refusal is shown in the
 * dialog, with what the person wrote kept. Loaded when it is opened.
 */
import { useTranslations } from 'next-intl';
import { useCallback, useMemo, useState, type FormEvent } from 'react';

import { Button } from '@/components/ui/button';
import { FieldGroup } from '@/components/ui/field-group';
import { FormField } from '@/components/ui/form-field';
import { useToast } from '@/components/ui/hooks';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { Textarea } from '@/components/ui/textarea';
import { draftFromRule, draftKeys, draftProblems, draftToBody, emptyDraft, type RuleDraft } from '@/lib/pm/automation/rule-draft';
import { triggerHasItem } from '@/lib/pm/automation/trigger-item';
import { SAVABLE_RULE_STATUSES, type AutomationRuleData } from '@/lib/pm/automation/types';
import { Heading } from '@inflect/ui/components/ui/typography';

import type { BuilderTarget } from '../RulesView';
import { keyWords } from '../rule-words';
import { automationRefusal, useAutomationWrites } from '../use-automations';
import { HANDS_TO_AGENTS, MANAGES_WEBHOOKS } from '../use-rule-names';
import { ActionFields } from './ActionFields';
import { closing } from './closing';
import { ConditionsFields } from './ConditionsFields';
import { Choose, ChooseRadio, peopleNamedIn, useBuilderOptions, type Option } from './pickers';
import { TriggerFields } from './TriggerFields';

export interface RuleBuilderModalProps {
    target: BuilderTarget;
    rules: readonly AutomationRuleData[];
    /** The keys the viewer holds, of those a rule may need. */
    heldKeys: readonly string[];
    /** The viewer may point a rule at a Slack channel (A38e). */
    chatChannels: boolean;
    onClose: () => void;
    onSaved: (rule: AutomationRuleData) => void;
}

/** The rules one may name as Next or Otherwise: not itself, and the workspace's or its own project's. */
export function chainOptions(rules: readonly AutomationRuleData[], self: string | null, projectId: string | null): Option[] {
    return rules.filter((r) => r.id !== self && (r.projectId === null || r.projectId === projectId)).map((r) => ({ value: r.id, label: r.name }));
}

export function RuleBuilderModal({ target, rules, heldKeys, chatChannels, onClose, onSaved }: RuleBuilderModalProps) {
    const t = useTranslations('modules.pm.automations.builder');
    const tTop = useTranslations('modules.pm.automations');
    const toast = useToast();
    const writes = useAutomationWrites();
    const editing = target.mode === 'edit' ? target.rule : null;
    const [initial] = useState<RuleDraft>(() => (target.mode === 'edit' ? draftFromRule(target.rule) : (target.draft ?? emptyDraft())));
    const [draft, setDraft] = useState(initial);
    // Whom it names must see the project it is for, and the one it makes items in.
    const opts = useBuilderOptions([draft.projectId, draft.actionType === 'CREATE_WORK_ITEM' ? draft.createItem.projectId : null].filter((id) => id !== null), [...peopleNamedIn(initial), ...peopleNamedIn(draft)]);
    const [refusal, setRefusal] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);
    const itemTrigger = triggerHasItem(draft.triggerEvent);
    const problems = draftProblems(draft);
    const keys = draftKeys(draft, heldKeys);
    const blocked = problems.length > 0 || keys.missing.length > 0;
    const scopes = useMemo<Option[]>(() => [{ value: '', label: tTop('scopeWorkspace') }, ...opts.project], [opts.project, tTop]);
    const chain = useMemo(() => chainOptions(rules, editing?.id ?? null, draft.projectId), [rules, editing, draft.projectId]);
    const setConditions = useCallback((conditions: Record<string, string[]>) => setDraft((d) => ({ ...d, conditions })), []);
    const set = (next: Partial<RuleDraft>) => setDraft((d) => ({ ...d, ...next }));
    const title = editing ? t('editTitle') : t('createTitle');

    const save = async (e: FormEvent) => {
        e.preventDefault();
        if (blocked || saving) return;
        setSaving(true);
        setRefusal(null);
        try {
            const body = draftToBody(draft, { includeProject: !editing });
            const saved = editing ? await writes.update(editing, body) : await writes.create(body);
            toast.success(editing ? t('saved') : t('created'));
            onSaved(saved);
        } catch (err) {
            setRefusal(automationRefusal(err, t('failed')));
            setSaving(false);
        }
    };

    return (
        <Modal showModal setShowModal={closing(onClose)} title={title} size="xl">
            <Modal.Header title={title} description={t('description')} />
            <Modal.Form onSubmit={(e) => void save(e)}>
                <Modal.Body>
                    <div className="space-y-section" data-testid="pm-automation-rule-builder">
                        <section aria-labelledby="pm-automation-about" className="space-y-default">
                            <Heading level={3} as="h2" id="pm-automation-about">
                                {t('about')}
                            </Heading>
                            <FormField label={t('name')} required>
                                <Input id="pm-automation-name" value={draft.name} maxLength={120} onChange={(e) => set({ name: e.target.value })} autoFocus />
                            </FormField>
                            <FormField label={t('ruleDescription')}>
                                <Textarea id="pm-automation-description" value={draft.description} maxLength={1000} rows={2} onChange={(e) => set({ description: e.target.value })} />
                            </FormField>
                            <FormField label={t('scope')} description={editing ? t('scopeFixed') : t('scopeHint')}>
                                <Choose
                                    id="pm-automation-scope"
                                    value={draft.projectId ?? ''}
                                    options={scopes}
                                    placeholder={tTop('scopeWorkspace')}
                                    disabled={editing !== null}
                                    onChange={(v) => set({ projectId: v || null, nextRuleId: '', elseRuleId: '' })}
                                />
                            </FormField>
                        </section>
                        <TriggerFields draft={draft} setDraft={setDraft} opts={opts} />
                        {itemTrigger && <ConditionsFields key={draft.triggerEvent} initial={draft.conditions} onChange={setConditions} />}
                        <ActionFields draft={draft} setDraft={setDraft} opts={opts} itemTrigger={itemTrigger} webhooks={heldKeys.includes(MANAGES_WEBHOOKS)} chatChannels={chatChannels} agents={heldKeys.includes(HANDS_TO_AGENTS)} savedAgent={editing?.agent ?? null} />
                        <section aria-labelledby="pm-automation-after" className="space-y-default">
                            <Heading level={3} as="h2" id="pm-automation-after">
                                {t('after')}
                            </Heading>
                            <p className="text-xs text-content-muted">{t('afterHint')}</p>
                            <FieldGroup columns={2}>
                                <FormField label={t('nextRule')}>
                                    <Choose id="pm-automation-next" value={draft.nextRuleId} options={chain} placeholder={t('nothing')} onChange={(v) => set({ nextRuleId: v })} />
                                </FormField>
                                <FormField label={t('elseRule')}>
                                    <Choose id="pm-automation-else" value={draft.elseRuleId} options={chain} placeholder={t('nothing')} onChange={(v) => set({ elseRuleId: v })} />
                                </FormField>
                                <FormField label={t('delay')} description={t('delayHint')}>
                                    <Input id="pm-automation-delay" type="number" min={0} max={10080} value={draft.nextRuleDelayMinutes} onChange={(e) => set({ nextRuleDelayMinutes: e.target.value })} />
                                </FormField>
                                <FormField label={t('timeout')} description={t('timeoutHint')}>
                                    <Input id="pm-automation-timeout" type="number" min={1} max={1440} value={draft.timeoutMinutes} onChange={(e) => set({ timeoutMinutes: e.target.value })} />
                                </FormField>
                                <FormField label={t('rulePriority')} description={t('rulePriorityHint')}>
                                    <Input id="pm-automation-priority" type="number" min={-1000} max={1000} value={draft.priority} onChange={(e) => set({ priority: e.target.value })} />
                                </FormField>
                            </FieldGroup>
                        </section>
                        <section aria-labelledby="pm-automation-runs-as" className="space-y-tight" data-testid="pm-automation-runs-as">
                            <Heading level={3} as="h2" id="pm-automation-runs-as">
                                {t('runsAs')}
                            </Heading>
                            <p className="text-sm">{t('runsAsAutomation')}</p>
                            <p className="text-sm text-content-muted">{keys.needs.length > 0 ? t('keys', { keys: keyWords(tTop, keys.needs) }) : t('keysReadOnly')}</p>
                            {keys.missing.length > 0 && (
                                <p role="alert" className="text-sm text-content-error">
                                    {t('missingKeys', { keys: keyWords(tTop, keys.missing) })}
                                </p>
                            )}
                        </section>
                        <section aria-labelledby="pm-automation-status" className="space-y-default">
                            <Heading level={3} as="h2" id="pm-automation-status">
                                {t('status')}
                            </Heading>
                            <ChooseRadio
                                idPrefix="pm-automation-status"
                                label={t('status')}
                                value={draft.status}
                                options={SAVABLE_RULE_STATUSES.filter((s) => editing || s !== 'DISABLED').map((s) => ({ value: s, label: tTop(`status.${s}`) }))}
                                onChange={(status) => set({ status })}
                            />
                        </section>
                        {problems.length > 0 && (
                            <ul className="list-disc pl-5 text-sm text-content-muted" aria-label={t('stillNeeded')}>
                                {problems.map((p) => (
                                    <li key={p}>{t(`problems.${p}`)}</li>
                                ))}
                            </ul>
                        )}
                        {refusal && (
                            <p role="alert" className="text-sm text-content-error">
                                {refusal}
                            </p>
                        )}
                    </div>
                </Modal.Body>
                <Modal.Footer>
                    <Modal.Actions>
                        <Button type="button" variant="secondary" onClick={onClose} text={t('cancel')} />
                        <Button type="submit" variant="primary" loading={saving} disabled={blocked} text={editing ? t('save') : t('create')} />
                    </Modal.Actions>
                </Modal.Footer>
            </Modal.Form>
        </Modal>
    );
}
