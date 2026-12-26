'use client';

/**
 * Building an agent, or writing a new version of what it does (Inflect
 * Business P11.3c2b; U25). The person names the agent and answers the EU AI
 * Act questions (building only), writes or edits its instructions, picks the
 * tools of the modules the workspace holds, the skills it is taught with where
 * there are any, and the triggers it runs on, and saves. Saving registers the agent (building), grants each tool through the
 * register's own checks and submits the version for a second person's
 * approval; nothing runs until then.
 *
 * The form is checked as the server checks it before anything is sent; the
 * server's own sentence is shown for anything else it refuses.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Combobox } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { StatusBadge } from '@/components/ui/status-badge';
import { Textarea } from '@/components/ui/textarea';
import { Heading } from '@/components/ui/typography';
import { PROFILE_INSTRUCTIONS_MAX_CHARS } from '@/lib/agentic/agent-profile';
import { DELEGATION_ITEM_TOOL, lacksItemTool, offeredTriggers } from '@/lib/agentic/delegation-trigger';
import { ANNEX_III_AREAS, ART50_TRANSPARENCY_CASES, ART5_PROHIBITED_PRACTICES } from '@/lib/eu-ai-act/classification';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import {
    BUILDER_AGENTS_PATH,
    BUILDER_DESCRIPTION_MAX,
    BUILDER_NAME_MAX,
    BUILDER_TRIGGERS,
    behaviourBody,
    behaviourPath,
    buildBody,
    formErrors,
    sendBuilder,
    skillKey,
    toggled,
    type BuilderField,
    type BuilderForm,
    type BuilderSettingLeftOut,
    type BuilderToolWire,
    type ClassificationForm,
} from './agent-builder-ui';

type ClauseField = 'prohibitedPractice' | 'annexIIIArea' | 'transparencyCase';

export function BehaviourFormModal({
    mode,
    agentId,
    initialForm,
    tools,
    onClose,
    onSaved,
}: {
    mode: 'build' | 'revise';
    /** The agent a new version is for; null when building. */
    agentId: string | null;
    initialForm: BuilderForm;
    tools: readonly BuilderToolWire[];
    onClose: () => void;
    /** Saved: the agent built (building) or revised. */
    onSaved: (agentId: string | null) => void;
}) {
    const t = useTranslations('admin');
    const ta = useTranslations('agents');
    const tEu = useTranslations('euAiActOptions');
    const apiUrl = useTenantApiUrl();
    const [form, setForm] = useState<BuilderForm>(initialForm);
    const [tried, setTried] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const errors = formErrors(form, mode);
    // A held module offers its tools here, so the tools say whether work items can be handed over.
    const holdsWorkItems = tools.some((tool) => tool.module === 'PM');
    const triggerChoices = offeredTriggers(BUILDER_TRIGGERS, { holdsWorkItems, starting: initialForm.allowedTriggers });
    const shownError = (field: BuilderField) =>
        tried && errors[field] ? t(`agentBuilder.formError.${errors[field]}` as Parameters<typeof t>[0]) : undefined;

    /** In the words of the agent's own page, where the setting is made. */
    const settingName = (setting: BuilderSettingLeftOut) => {
        if (setting === 'flow') return t('agentBuilder.form.drawnFlow');
        if (setting === 'subagents') return ta('behaviour.subagents.heading');
        return ta((setting.startsWith('trigger.') ? `behaviour.${setting}` : `behaviour.field.${setting}`) as Parameters<typeof ta>[0]);
    };
    const clauseOptions = (opts: readonly { id: string }[]) => [
        { value: '', label: ta('register.new.noneApplicable') },
        ...opts.map((o) => ({ value: o.id, label: tEu(o.id as Parameters<typeof tEu>[0]) })),
    ];
    const setClassification = (patch: Partial<ClassificationForm>) =>
        setForm((f) => ({ ...f, classification: { ...f.classification, ...patch } }));
    const clauseSelect = (field: ClauseField, opts: readonly { id: string }[]) => {
        const options = clauseOptions(opts);
        return (
            <Combobox
                id={`agent-builder-${field}`}
                options={options}
                selected={options.find((o) => o.value === form.classification[field]) ?? options[0]}
                setSelected={(o) => setClassification({ [field]: o?.value ?? '' })}
                placeholder={ta('register.new.noneApplicable')}
                matchTriggerWidth
                forceDropdown
                buttonProps={{ className: 'w-full', disabled: busy }}
                caret
            />
        );
    };

    async function save() {
        setTried(true);
        setError(null);
        if (Object.keys(errors).length > 0) return;
        setBusy(true);
        if (mode === 'build') {
            const result = await sendBuilder<{ agentId: string }>(apiUrl(BUILDER_AGENTS_PATH), 'POST', buildBody(form), t('agentBuilder.saveFailed'));
            setBusy(false);
            if (result.ok) onSaved(result.body.agentId);
            else setError(result.message);
            return;
        }
        if (!agentId) return;
        const result = await sendBuilder(apiUrl(behaviourPath(agentId)), 'POST', behaviourBody(form), t('agentBuilder.saveFailed'));
        setBusy(false);
        if (result.ok) onSaved(agentId);
        else setError(result.message);
    }

    const title = mode === 'build' ? t('agentBuilder.form.buildTitle') : t('agentBuilder.form.reviseTitle');
    const description = mode === 'build' ? t('agentBuilder.form.buildBody') : t('agentBuilder.form.reviseBody');

    return (
        <Modal
            showModal
            setShowModal={(next) => {
                if (!next && !busy) onClose();
            }}
            title={title}
            description={description}
            size="xl"
        >
            <Modal.Header title={title} description={description} />
            <Modal.Body>
                <form
                    className="space-y-section"
                    onSubmit={(e) => {
                        e.preventDefault();
                        void save();
                    }}
                >
                    {mode === 'build' && (
                        <div className="space-y-default">
                            <FormField label={t('agentBuilder.form.name')} error={shownError('name')} required>
                                <Input
                                    id="agent-builder-name"
                                    value={form.name}
                                    maxLength={BUILDER_NAME_MAX}
                                    autoComplete="off"
                                    disabled={busy}
                                    onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                                />
                            </FormField>
                            <FormField label={t('agentBuilder.form.description')} description={t('agentBuilder.form.descriptionHint')}>
                                <Textarea
                                    id="agent-builder-description"
                                    rows={2}
                                    value={form.description}
                                    maxLength={BUILDER_DESCRIPTION_MAX}
                                    disabled={busy}
                                    onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
                                />
                            </FormField>
                        </div>
                    )}

                    <FormField
                        label={t('agentBuilder.form.instructions')}
                        description={t('agentBuilder.form.instructionsHint')}
                        error={shownError('instructions')}
                        required
                    >
                        <Textarea
                            id="agent-builder-instructions"
                            rows={10}
                            value={form.instructions}
                            maxLength={PROFILE_INSTRUCTIONS_MAX_CHARS}
                            disabled={busy}
                            onChange={(e) => setForm((f) => ({ ...f, instructions: e.target.value }))}
                        />
                    </FormField>

                    <section className="space-y-default" aria-labelledby="agent-builder-tools-heading">
                        <div className="space-y-tight">
                            <Heading level={3} id="agent-builder-tools-heading">
                                {t('agentBuilder.form.tools')}
                            </Heading>
                            <p className="text-sm text-content-muted">{t('agentBuilder.form.toolsHint')}</p>
                        </div>
                        {form.toolsLeftOut.length > 0 && (
                            <InlineNotice variant="warning" id="agent-builder-tools-left-out">
                                {t('agentBuilder.form.toolsLeftOut', { tools: form.toolsLeftOut.join(', ') })}
                            </InlineNotice>
                        )}
                        <ul className="space-y-tight" id="agent-builder-tool-list">
                            {tools.map((tool) => (
                                <li key={tool.name}>
                                    <label className="flex flex-wrap items-center gap-tight text-sm text-content-default pointer-coarse:min-h-11">
                                        <Checkbox
                                            id={`agent-builder-tool-${tool.name}`}
                                            checked={form.toolNames.includes(tool.name)}
                                            disabled={busy}
                                            onCheckedChange={(next) =>
                                                setForm((f) => ({ ...f, toolNames: toggled(f.toolNames, tool.name, next === true) }))
                                            }
                                        />
                                        <span className="font-mono text-xs">{tool.name}</span>
                                        <StatusBadge variant="neutral" size="sm">
                                            {tool.module}
                                        </StatusBadge>
                                        <StatusBadge variant={tool.capability === 'propose' ? 'info' : 'neutral'} size="sm">
                                            {tool.capability === 'propose'
                                                ? t('agentBuilder.form.capability.propose')
                                                : t('agentBuilder.form.capability.read')}
                                        </StatusBadge>
                                    </label>
                                </li>
                            ))}
                        </ul>
                        {shownError('toolNames') && (
                            <p className="text-sm text-content-error" role="alert" id="agent-builder-tools-error">
                                {shownError('toolNames')}
                            </p>
                        )}
                    </section>

                    {(form.skillChoices.length > 0 || form.skillsLeftOut.length > 0) && (
                        <section className="space-y-default" aria-labelledby="agent-builder-skills-heading">
                            <div className="space-y-tight">
                                <Heading level={3} id="agent-builder-skills-heading">
                                    {t('agentBuilder.form.skills')}
                                </Heading>
                                <p className="text-sm text-content-muted">{t('agentBuilder.form.skillsHint')}</p>
                            </div>
                            {form.skillsLeftOut.length > 0 && (
                                <InlineNotice variant="warning" id="agent-builder-skills-left-out">
                                    {t('agentBuilder.form.skillsLeftOut', { skills: form.skillsLeftOut.join(', ') })}
                                </InlineNotice>
                            )}
                            <ul className="space-y-tight" id="agent-builder-skill-list">
                                {form.skillChoices.map((skill) => (
                                    <li key={skillKey(skill)}>
                                        <label className="flex flex-wrap items-center gap-tight text-sm text-content-default pointer-coarse:min-h-11">
                                            <Checkbox
                                                id={`agent-builder-skill-${skill.origin}-${skill.name}`}
                                                checked={form.skillRefs.some((s) => skillKey(s) === skillKey(skill))}
                                                disabled={busy}
                                                onCheckedChange={(next) =>
                                                    setForm((f) => ({
                                                        ...f,
                                                        skillRefs: f.skillChoices.filter((s) =>
                                                            skillKey(s) === skillKey(skill) ? next === true : f.skillRefs.some((had) => skillKey(had) === skillKey(s)),
                                                        ),
                                                    }))
                                                }
                                            />
                                            <span className="font-mono text-xs">{skill.name}</span>
                                        </label>
                                    </li>
                                ))}
                            </ul>
                        </section>
                    )}

                    <section className="space-y-default" aria-labelledby="agent-builder-triggers-heading">
                        <div className="space-y-tight">
                            <Heading level={3} id="agent-builder-triggers-heading">
                                {t('agentBuilder.form.triggers')}
                            </Heading>
                            <p className="text-sm text-content-muted">{t('agentBuilder.form.triggersHint')}</p>
                        </div>
                        {form.settingsLeftOut.length > 0 && (
                            <InlineNotice variant="warning" id="agent-builder-settings-left-out">
                                {t('agentBuilder.form.settingsLeftOut', { settings: form.settingsLeftOut.map(settingName).join(', ') })}
                            </InlineNotice>
                        )}
                        <ul className="space-y-tight" id="agent-builder-trigger-list">
                            {triggerChoices.map((trigger) => (
                                <li key={trigger}>
                                    <label className="flex items-center gap-tight text-sm text-content-default pointer-coarse:min-h-11">
                                        <Checkbox
                                            id={`agent-builder-trigger-${trigger}`}
                                            aria-describedby={trigger === 'DELEGATION' ? 'agent-builder-trigger-DELEGATION-hint' : undefined}
                                            checked={form.allowedTriggers.includes(trigger)}
                                            disabled={busy}
                                            onCheckedChange={(next) =>
                                                setForm((f) => ({ ...f, allowedTriggers: toggled(f.allowedTriggers, trigger, next === true) }))
                                            }
                                        />
                                        {ta(`behaviour.trigger.${trigger}` as Parameters<typeof ta>[0])}
                                    </label>
                                    {trigger === 'DELEGATION' && (
                                        <p id="agent-builder-trigger-DELEGATION-hint" className="text-xs text-content-muted">
                                            {ta('behaviour.editor.delegationHint')}
                                        </p>
                                    )}
                                </li>
                            ))}
                        </ul>
                        {holdsWorkItems && lacksItemTool(form.allowedTriggers, form.toolNames) && (
                            <InlineNotice variant="warning" id="agent-builder-delegation-lacks-tool">
                                {ta('behaviour.editor.delegationLacksTool', { tool: DELEGATION_ITEM_TOOL })}
                            </InlineNotice>
                        )}
                        {shownError('allowedTriggers') && (
                            <p className="text-sm text-content-error" role="alert" id="agent-builder-triggers-error">
                                {shownError('allowedTriggers')}
                            </p>
                        )}
                    </section>

                    {mode === 'build' && (
                        <section className="space-y-default" aria-labelledby="agent-builder-classification-heading">
                            <div className="space-y-tight">
                                <Heading level={3} id="agent-builder-classification-heading">
                                    {ta('register.new.classificationHeading')}
                                </Heading>
                                <p className="text-sm text-content-muted">{ta('register.new.classificationHelp')}</p>
                            </div>
                            <FormField label={ta('register.new.art5Label')}>{clauseSelect('prohibitedPractice', ART5_PROHIBITED_PRACTICES)}</FormField>
                            <FormField label={ta('register.new.annexIIILabel')}>{clauseSelect('annexIIIArea', ANNEX_III_AREAS)}</FormField>
                            <label className="flex items-center gap-tight text-sm text-content-default pointer-coarse:min-h-11">
                                <Checkbox
                                    id="agent-builder-annex-i"
                                    checked={form.classification.isAnnexIProductSafetyComponent}
                                    disabled={busy}
                                    onCheckedChange={(next) => setClassification({ isAnnexIProductSafetyComponent: next === true })}
                                />
                                {ta('register.new.art6Checkbox')}
                            </label>
                            <FormField label={ta('register.new.art50Label')}>{clauseSelect('transparencyCase', ART50_TRANSPARENCY_CASES)}</FormField>
                        </section>
                    )}

                    {error && (
                        <p className="text-sm text-content-error" role="alert" id="agent-builder-form-error">
                            {error}
                        </p>
                    )}
                </form>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={busy}>
                        {t('agentBuilder.cancel')}
                    </Button>
                    <Button variant="primary" onClick={() => void save()} disabled={busy} loading={busy} id="agent-builder-save">
                        {mode === 'build' ? t('agentBuilder.form.buildSave') : t('agentBuilder.form.reviseSave')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
