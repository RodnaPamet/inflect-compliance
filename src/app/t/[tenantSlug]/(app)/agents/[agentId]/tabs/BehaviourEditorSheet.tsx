'use client';

/**
 * Write an agent's instructions as a new DRAFT version (Step 1b of
 * `docs/claude-agent-sdk-design.md`, #4144).
 *
 * A version is immutable, so an edit is the whole next version: the sheet
 * opens on the version it starts from (the open one, else the one in force)
 * and posts every field. The first version creates the profile; any later one
 * is `POST …/profile/versions`, which retires a version still open. Submitting
 * for review is a separate act on the tab.
 *
 * The pickers offer exactly what the save accepts: the tools the agent is
 * granted NOW and the skills it may mount, both from the server's read. A tool
 * the starting version named and the agent has since lost is left out and
 * named in a notice rather than dropped silently. The server still decides
 * everything (sanitising, the size cap, the text scan, every tool against the
 * current grants, the skills against the per-run catalogue budget) and its
 * refusal is shown beside the field it concerns. An over-budget refusal is
 * worded here, in the reader's language, from the figures it carries: the
 * running total keeps Save shut over the budget, so it arrives only when the
 * skills cost more than the view said.
 *
 * A DRAWN FLOW IS CARRIED THROUGH (#5374). A version with a flow takes its
 * tools from the flow, and the save refuses a tool list beside one, so the
 * editor cannot redraw it: it posts the starting version's flow unchanged, in
 * place of the tool list, and shows the flow's tools read-only. Leaving `flow`
 * out of the body, as the sheet used to, wrote a version with no flow and
 * retired the open one that had it, which nobody had asked for.
 *
 * COMPACTION (Step 2g, #5531): "Summarise long conversations" is the engine's
 * default, off, or a lower threshold in a stepper bounded by the tier's engine
 * threshold. The server refuses a value below the minimum or above the tier,
 * by name, and the refusal is shown beside the control.
 *
 * SUB-AGENTS (Step 2e, #4594) are written in their own section
 * (`BehaviourSubagentsSection`), whose pickers offer only the tools and skills
 * this version has selected. Beside a drawn flow they are kept and sent too
 * (Phase 5.6): every sub-agent must be named by one of the flow's sub-agent
 * steps and every such step must name one of them, a rule the save refuses by
 * name (`SUBAGENT_NOT_IN_FLOW`, `FLOW_SUBAGENT_UNKNOWN`) and the flow editor
 * draws. Their tools are picked from the flow's tools.
 *
 * FROM A PERSONA (agent personas, Step 4): the first version may start from one
 * of Inflect's personas. The sheet then posts to the adoption route, with the
 * persona version the person was shown and the version as they edited it. A tool
 * the agent is not granted is left out and named; the persona's text still names
 * it, and the save refuses that until the person takes its name out.
 *
 * MEMORY (agent memory, Step 2): whether the agent recalls and keeps memories,
 * for how long, and of which kinds. Sent only when not Off. The workspace's
 * switch can still keep a version that asks for memory from using it; the tab
 * says so beside the version.
 *
 * HANDED A WORK ITEM (`DELEGATION`, Islestone module 6.3c2) is offered where the
 * workspace holds that module, and to a version that names it already. Without
 * the tool that reads the item the form says that nobody can hand it one; the
 * save still takes it.
 *
 * The actions sit at the end of the body, not in a `Sheet.Footer`: a footer's
 * last action must be a primary (`modal-action-order`) and the product-wide
 * primary ceiling has no slot to spend on it (`primary-secondary-ratio`), the
 * tenant-skill sheet's precedent.
 */
import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { useToast } from '@/components/ui/hooks';
import { InlineNotice } from '@/components/ui/inline-notice';
import { NumberStepper } from '@/components/ui/number-stepper';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Sheet } from '@/components/ui/sheet';
import { Textarea } from '@/components/ui/textarea';
import { apiErrorMessage } from '@/lib/api-error';
import { useModules, useTenantApiUrl } from '@/lib/tenant-context-provider';
import {
    PROFILE_EFFORTS,
    PROFILE_MODEL_TIERS,
    PROFILE_OUTPUT_KINDS,
    WRITABLE_PROFILE_TRIGGERS,
    isProfileProposeTool,
    type ProfileEffort,
    type ProfileModelTier,
    type ProfileOutputKind,
    type ProfileSkillRef,
    type ProfileTrigger,
} from '@/lib/agentic/agent-profile';
import { DELEGATION_ITEM_TOOL, lacksItemTool, offeredTriggers } from '@/lib/agentic/delegation-trigger';
import { AGENT_MEMORY_CATEGORIES, type AgentMemoryCategory } from '@/lib/agentic/memory/categories';
import {
    PROFILE_MEMORY_MODES,
    PROFILE_MEMORY_RETENTION_DAYS,
    type ProfileMemoryMode,
} from '@/lib/agentic/memory/profile-memory';

import { catalogueOverBudget, refusalReason, type ProfileDraftSource, type ProfileView } from './behaviour-types';
import {
    BehaviourSubagentsSection,
    newSubagentKey,
    subagentDraftReady,
    type SubagentDraft,
} from './BehaviourSubagentsSection';

type Field = 'instructions' | 'tools' | 'skills' | 'subagents' | 'compaction' | 'deferral' | 'memory';

/** The retention a version that starts remembering is offered first. */
const DEFAULT_MEMORY_RETENTION_DAYS = 90;

/** The three answers to "Summarise long conversations" (Step 2g). */
type CompactionMode = 'default' | 'off' | 'lower';
const COMPACTION_MODES: readonly CompactionMode[] = ['default', 'off', 'lower'];

/** Which field a refusal from the save concerns. Any other reason is shown above the form. */
const FIELD_OF_REFUSAL: Readonly<Record<string, Field>> = {
    INSTRUCTIONS_EMPTY: 'instructions',
    INSTRUCTIONS_TOO_LONG: 'instructions',
    INSTRUCTIONS_REFUSED: 'instructions',
    TOOL_NOT_GRANTED: 'tools',
    CODE_EXECUTION_OFF: 'tools',
    PROFILE_CODE_NOT_RUNNABLE: 'tools',
    SKILL_UNKNOWN: 'skills',
    SKILL_CATALOGUE_OVER_BUDGET: 'skills',
    SUBAGENTS_TOO_MANY: 'subagents',
    SUBAGENT_NOT_IN_FLOW: 'subagents',
    FLOW_SUBAGENT_UNKNOWN: 'subagents',
    SUBAGENT_NAME_INVALID: 'subagents',
    SUBAGENT_NAME_DUPLICATE: 'subagents',
    SUBAGENT_INSTRUCTIONS_EMPTY: 'subagents',
    SUBAGENT_INSTRUCTIONS_TOO_LONG: 'subagents',
    SUBAGENT_INSTRUCTIONS_REFUSED: 'subagents',
    SUBAGENT_NAMES_NO_TOOL: 'subagents',
    SUBAGENT_TOOL_NOT_IN_VERSION: 'subagents',
    SUBAGENT_SKILL_NOT_IN_VERSION: 'subagents',
    SUBAGENT_MAX_TURNS_ABOVE_VERSION: 'subagents',
    COMPACTION_THRESHOLD_BELOW_MINIMUM: 'compaction',
    COMPACTION_THRESHOLD_ABOVE_TIER: 'compaction',
    DEFERRED_TOOL_NOT_IN_VERSION: 'deferral',
    DEFERRED_TOOL_NOT_A_PROPOSE_TOOL: 'deferral',
    DEFERRED_TOOLS_WITH_FLOW: 'deferral',
    SUBAGENT_TOOL_DEFERRED: 'deferral',
    MEMORY_MODE_UNKNOWN: 'memory',
    MEMORY_RETENTION_REQUIRED: 'memory',
    MEMORY_RETENTION_NOT_ON_LADDER: 'memory',
    MEMORY_RETENTION_WITHOUT_REMEMBER: 'memory',
    MEMORY_CATEGORIES_REQUIRED: 'memory',
    MEMORY_CATEGORY_UNKNOWN: 'memory',
    MEMORY_CATEGORIES_WITHOUT_MEMORY: 'memory',
    MEMORY_RECALL_TOOL_REQUIRED: 'memory',
    MEMORY_RECALL_TOOL_WITHOUT_RECALL: 'memory',
};

const skillKey = (s: ProfileSkillRef) => `${s.origin}:${s.name}`;

export function BehaviourEditorSheet({
    agentId,
    view,
    from,
    persona = null,
    supersedes,
    onClose,
    onSaved,
}: {
    agentId: string;
    view: ProfileView;
    /** The version the edit starts from; absent for the first version. */
    from: ProfileDraftSource | null;
    /** The persona `from` is, when the first version starts from one, as the person was shown it. */
    persona?: { key: string; version: number } | null;
    /**
     * The version open now (DRAFT or SUBMITTED), which saving retires: one
     * version is open at a time. Said before the save, because a submitted
     * version leaves its reviewer's queue.
     */
    supersedes: number | null;
    onClose: () => void;
    onSaved: () => void;
}) {
    const t = useTranslations('agents.behaviour');
    const apiUrl = useTenantApiUrl();
    const toast = useToast();

    const granted = view.options.tools;
    // The starting version's flow, kept as drawn. Its tools are derived from it.
    const flow = from?.flow ?? null;
    const mountable = useMemo(() => new Set(view.options.skills.map(skillKey)), [view.options.skills]);
    // Fixed when the form opens, as its selections are: a tool granted meanwhile
    // is still not selected here, so the notice must not go away.
    const [lostTools] = useState(() => (from?.toolNames ?? []).filter((n) => !granted.includes(n)));
    const [lostSkills] = useState(() => (from?.skillRefs ?? []).filter((s) => !mountable.has(skillKey(s))).map(skillKey));

    const [instructions, setInstructions] = useState(from?.instructions ?? '');
    const [toolNames, setToolNames] = useState<string[]>((from?.toolNames ?? []).filter((n) => granted.includes(n)));
    const [skillKeys, setSkillKeys] = useState<string[]>(
        (from?.skillRefs ?? []).map(skillKey).filter((k) => mountable.has(k)),
    );
    const [modelTier, setModelTier] = useState<ProfileModelTier>(from?.modelTier ?? 'balanced');
    const [effort, setEffort] = useState<ProfileEffort>(from?.effort ?? 'medium');
    const [maxTurns, setMaxTurns] = useState(from?.maxTurns ?? 10);
    const startingThreshold = from?.compactionThresholdTokens ?? null;
    const [compactionMode, setCompactionMode] = useState<CompactionMode>(
        startingThreshold === null ? 'default' : startingThreshold === 0 ? 'off' : 'lower',
    );
    const [compactionThreshold, setCompactionThreshold] = useState<number>(
        startingThreshold !== null && startingThreshold > 0
            ? startingThreshold
            : view.limits.compactionThreshold.engineDefaultByTier[from?.modelTier ?? 'balanced'],
    );
    const [outputKind, setOutputKind] = useState<ProfileOutputKind>(from?.outputKind ?? 'ANSWER_ONLY');
    // The propose tools whose calls wait for a person (Step 2f), from the
    // starting version. Only a tool still selected and still a propose tool is
    // offered or sent: the picker is over the version's own propose tools.
    const [deferredTools, setDeferredTools] = useState<string[]>(from?.deferredToolNames ?? []);
    const [triggers, setTriggers] = useState<ProfileTrigger[]>(from?.allowedTriggers ?? ['TEST_RUN']);
    const holdsWorkItems = useModules().pm === true;
    const triggerChoices = offeredTriggers(WRITABLE_PROFILE_TRIGGERS, { holdsWorkItems, starting: from?.allowedTriggers ?? [] });
    // With a flow the tools are the flow's, which are the starting version's.
    const cannotReadItem = holdsWorkItems && lacksItemTool(triggers, flow !== null ? (from?.toolNames ?? []) : toolNames);
    // The starting version's memory settings (agent memory, Step 2). A view
    // built before the field existed reads as Off.
    const [memoryMode, setMemoryMode] = useState<ProfileMemoryMode>(from?.memory?.mode ?? 'OFF');
    const [memoryRetention, setMemoryRetention] = useState<number>(
        from?.memory?.retentionDays ?? DEFAULT_MEMORY_RETENTION_DAYS,
    );
    const [memoryCategories, setMemoryCategories] = useState<AgentMemoryCategory[]>(
        from?.memory && from.memory.categories.length > 0 ? [...from.memory.categories] : [...AGENT_MEMORY_CATEGORIES],
    );
    // The starting version's sub-agents, kept as written: a sub-agent naming
    // something the version has since lost is marked in place, never trimmed.
    const [subagents, setSubagents] = useState<SubagentDraft[]>(
        (from?.subagents ?? []).map((s) => ({
            key: newSubagentKey(),
            name: s.name,
            instructions: s.instructions,
            toolNames: [...s.toolNames],
            skillKeys: s.skillRefs.map(skillKey),
            maxTurns: s.maxTurns,
        })),
    );
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<{ field: Field | null; message: string } | null>(null);

    const toolOptions: ComboboxOption[] = useMemo(() => granted.map((n) => ({ value: n, label: n })), [granted]);
    const skillOptions: ComboboxOption[] = useMemo(
        () =>
            view.options.skills.map((s) => ({
                value: skillKey(s),
                label: t(`editor.skillOption.${s.origin}`, { name: s.name }),
            })),
        [view.options.skills, t],
    );

    const max = view.limits.instructionsMaxChars;
    // The chosen skills' catalogue, priced by the server per option (#4590).
    // Lines add, so this is the figure the save checks against the budget.
    const budget = view.limits.skillCatalogueBudgetBytes;
    const catalogueBytes = view.options.skills
        .filter((s) => skillKeys.includes(skillKey(s)))
        .reduce((n, s) => n + s.catalogueBytes, 0);
    const overBudget = catalogueBytes > budget;
    // What a sub-agent's pickers may offer: this version's own selections.
    const versionSkillChoices = view.options.skills
        .filter((s) => skillKeys.includes(skillKey(s)))
        .map((s) => ({ key: skillKey(s), label: t(`editor.skillOption.${s.origin}`, { name: s.name }) }));
    const subagentsReady = subagents.every((s) =>
        subagentDraftReady(s, { toolNames, skillKeys, maxTurns }, max),
    );
    // The stepper's bounds: never below the minimum, never above the tier's
    // engine threshold. A version may lower the threshold, never raise it.
    const compactionMin = view.limits.compactionThreshold.min;
    const compactionMax = view.limits.compactionThreshold.maxByTier[modelTier];
    const compactionReady =
        compactionMode !== 'lower' || (compactionThreshold >= compactionMin && compactionThreshold <= compactionMax);
    const memoryReady = memoryMode === 'OFF' || memoryCategories.length > 0;
    const canSave =
        !busy &&
        memoryReady &&
        instructions.trim().length > 0 &&
        instructions.length <= max &&
        (flow !== null || toolNames.length > 0) &&
        triggers.length > 0 &&
        !overBudget &&
        subagentsReady &&
        compactionReady;

    const fieldError = (field: Field) => (error?.field === field ? error.message : undefined);
    // "Wait for a person" is over the version's selected propose tools, and a
    // version that only answers, or carries a flow, proposes nothing to wait on.
    const deferrable = flow === null && outputKind !== 'ANSWER_ONLY' ? toolNames.filter(isProfileProposeTool) : [];
    const deferredToSend = deferrable.filter((n) => deferredTools.includes(n));

    const save = async () => {
        if (!canSave) return;
        setBusy(true);
        setError(null);
        const body = {
            instructions,
            // With a flow the tools are the flow's, and naming them beside it
            // is refused (`FLOW_TOOLS_ARE_DERIVED`): the flow travels instead.
            ...(flow !== null ? { flow } : { toolNames }),
            // The ref only: the save's schema is strict, and the cost is the server's own figure.
            skillRefs: view.options.skills
                .filter((s) => skillKeys.includes(skillKey(s)))
                .map((s) => ({ origin: s.origin, name: s.name })),
            modelTier,
            effort,
            maxTurns,
            compactionThresholdTokens:
                compactionMode === 'default' ? null : compactionMode === 'off' ? 0 : compactionThreshold,
            outputKind,
            allowedTriggers: WRITABLE_PROFILE_TRIGGERS.filter((x) => triggers.includes(x)),
            // The calls that wait for a person (Step 2f): sent only when there are any.
            ...(deferredToSend.length > 0 ? { deferredToolNames: deferredToSend } : {}),
            // The memory settings (agent memory, Step 2): sent only when not Off.
            ...(memoryMode !== 'OFF'
                ? {
                      memory: {
                          mode: memoryMode,
                          retentionDays: memoryMode === 'RECALL_AND_REMEMBER' ? memoryRetention : null,
                          categories: AGENT_MEMORY_CATEGORIES.filter((c) => memoryCategories.includes(c)),
                      },
                  }
                : {}),
            // Sent only when there are any; beside a flow too since Phase 5.6.
            ...(subagents.length > 0
                ? {
                      subagents: subagents.map((s) => ({
                          name: s.name.trim(),
                          instructions: s.instructions,
                          toolNames: s.toolNames,
                          skillRefs: view.options.skills
                              .filter((o) => s.skillKeys.includes(skillKey(o)))
                              .map((o) => ({ origin: o.origin, name: o.name })),
                          maxTurns: s.maxTurns,
                      })),
                  }
                : {}),
        };
        try {
            const path = persona
                ? `/admin/agents/${agentId}/profile/personas`
                : view.profile
                  ? `/admin/agents/${agentId}/profile/versions`
                  : `/admin/agents/${agentId}/profile`;
            const res = await fetch(apiUrl(path), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(persona ? { personaKey: persona.key, personaVersion: persona.version, edited: body } : body),
            });
            if (!res.ok) {
                const payload = await res.json().catch(() => null);
                const reason = refusalReason(payload);
                const over = catalogueOverBudget(payload);
                const message = over
                    ? t('refusal.SKILL_CATALOGUE_OVER_BUDGET', { used: over.bytes, budget: over.budget })
                    : apiErrorMessage(payload, t('editor.failed'));
                setError({ field: (reason !== null ? FIELD_OF_REFUSAL[reason] : undefined) ?? null, message });
                toast.error(message);
                return;
            }
            const saved = (await res.json().catch(() => null)) as { purposeFilled?: unknown } | null;
            toast.success(saved?.purposeFilled === true ? t('persona.savedWithPurpose') : t('editor.saved'));
            onSaved();
        } catch {
            setError({ field: null, message: t('editor.failed') });
            toast.error(t('editor.failed'));
        } finally {
            setBusy(false);
        }
    };

    const title = persona
        ? t('persona.editorTitle', { name: t(`persona.name.${persona.key}`) })
        : from
          ? t('editor.editTitle')
          : t('editor.createTitle');

    return (
        <Sheet open onOpenChange={(open) => { if (!open && !busy) onClose(); }} title={title}>
            <Sheet.Header>
                <Sheet.Title>{title}</Sheet.Title>
                <Sheet.Description>{t('editor.description')}</Sheet.Description>
            </Sheet.Header>
            <Sheet.Body>
                <form
                    className="space-y-default"
                    data-testid="behaviour-editor"
                    onSubmit={(e) => {
                        e.preventDefault();
                        void save();
                    }}
                >
                    {error && error.field === null ? (
                        <InlineNotice variant="error" data-testid="behaviour-editor-error">{error.message}</InlineNotice>
                    ) : null}
                    {supersedes !== null ? (
                        <InlineNotice variant="warning" data-testid="behaviour-editor-supersedes">
                            {t('editor.supersedes', { version: supersedes })}
                        </InlineNotice>
                    ) : null}
                    {lostTools.length > 0 || lostSkills.length > 0 ? (
                        <InlineNotice variant="warning" data-testid="behaviour-editor-lost">
                            {t(persona ? 'persona.lost' : 'editor.lost', { items: [...lostTools, ...lostSkills].join(', ') })}
                        </InlineNotice>
                    ) : null}

                    <FormField
                        label={t('field.instructions')}
                        description={t('editor.instructionsHint')}
                        hint={t('editor.counter', { count: instructions.length, max })}
                        error={fieldError('instructions')}
                        required
                    >
                        <Textarea
                            id="behaviour-instructions"
                            rows={14}
                            maxLength={max}
                            value={instructions}
                            onChange={(e) => setInstructions(e.target.value)}
                            disabled={busy}
                        />
                    </FormField>

                    {flow !== null ? (
                        // Read-only, so plain text rather than a FormField: there
                        // is no control to label, and the flow is not editable here.
                        <div className="space-y-tight" data-testid="behaviour-editor-flow">
                            <p className="text-sm font-medium text-content-emphasis">{t('field.tools')}</p>
                            <InlineNotice variant="info" data-testid="behaviour-editor-flow-kept">
                                {t('editor.flowKept', { nodes: flow.nodes.length })}
                            </InlineNotice>
                            <p className="text-sm text-content-default" data-testid="behaviour-editor-flow-tools">
                                {(from?.toolNames ?? []).length > 0 ? (from?.toolNames ?? []).join(', ') : t('none')}
                            </p>
                            {fieldError('tools') ? (
                                <p className="text-xs text-content-error" role="alert">{fieldError('tools')}</p>
                            ) : null}
                        </div>
                    ) : (
                        <FormField
                            label={t('field.tools')}
                            description={t('editor.toolsHint')}
                            error={fieldError('tools')}
                            required
                        >
                            <Combobox<true, unknown>
                                multiple
                                id="behaviour-tools"
                                options={toolOptions}
                                selected={toolOptions.filter((o) => toolNames.includes(o.value))}
                                setSelected={(opts) => setToolNames(opts.map((o) => o.value))}
                                placeholder={t('editor.toolsPlaceholder')}
                                emptyState={t('editor.toolsEmpty')}
                                matchTriggerWidth
                            />
                        </FormField>
                    )}
                    {/* `run_code` is granted but not offered here (agent code
                        execution, Step 4): the server says why, so the editor
                        never offers what the save would refuse. */}
                    {view.options.codeExecution && !view.options.codeExecution.offered ? (
                        <InlineNotice variant="info" data-testid="behaviour-editor-code-not-offered">
                            {t(
                                view.options.codeExecution.reason === 'CODE_EXECUTION_OFF'
                                    ? 'editor.codeExecutionOff'
                                    : 'editor.codeExecutionEngine',
                            )}
                        </InlineNotice>
                    ) : null}

                    <FormField
                        label={t('field.skills')}
                        description={t('editor.skillsHint')}
                        error={
                            fieldError('skills') ??
                            (overBudget ? t('editor.skillsOverBudget', { used: catalogueBytes, budget }) : undefined)
                        }
                    >
                        <Combobox<true, unknown>
                            multiple
                            id="behaviour-skills"
                            options={skillOptions}
                            selected={skillOptions.filter((o) => skillKeys.includes(o.value))}
                            setSelected={(opts) => setSkillKeys(opts.map((o) => o.value))}
                            placeholder={t('editor.skillsPlaceholder')}
                            matchTriggerWidth
                        />
                    </FormField>
                    <p className="text-xs text-content-muted" data-testid="behaviour-skills-budget">
                        {t('editor.skillsBudget', { used: catalogueBytes, budget })}
                    </p>

                    <BehaviourSubagentsSection
                        subagents={subagents}
                        onChange={setSubagents}
                        versionTools={toolNames}
                        versionSkills={versionSkillChoices}
                        versionMaxTurns={maxTurns}
                        instructionsMaxChars={max}
                        disabled={busy}
                        error={fieldError('subagents')}
                    />

                    <FormField label={t('field.modelTier')} description={t('editor.modelTierHint')}>
                        <RadioGroup
                            value={modelTier}
                            onValueChange={(v) => setModelTier(v as ProfileModelTier)}
                            aria-label={t('field.modelTier')}
                        >
                            {PROFILE_MODEL_TIERS.map((tier) => (
                                <label key={tier} htmlFor={`behaviour-tier-${tier}`} className="flex items-center gap-compact text-sm">
                                    <RadioGroupItem id={`behaviour-tier-${tier}`} value={tier} size="sm" disabled={busy} />
                                    <span>{t(`tier.${tier}`)}</span>
                                </label>
                            ))}
                        </RadioGroup>
                    </FormField>

                    <FormField label={t('field.effort')} description={t('editor.effortHint')}>
                        <RadioGroup
                            value={effort}
                            onValueChange={(v) => setEffort(v as ProfileEffort)}
                            aria-label={t('field.effort')}
                        >
                            {PROFILE_EFFORTS.map((level) => (
                                <label key={level} htmlFor={`behaviour-effort-${level}`} className="flex items-center gap-compact text-sm">
                                    <RadioGroupItem id={`behaviour-effort-${level}`} value={level} size="sm" disabled={busy} />
                                    <span>{t(`effort.${level}`)}</span>
                                </label>
                            ))}
                        </RadioGroup>
                    </FormField>

                    <FormField label={t('field.maxTurns')} description={t('editor.maxTurnsHint', { max: view.limits.maxTurns })}>
                        <NumberStepper
                            id="behaviour-max-turns"
                            value={maxTurns}
                            onChange={setMaxTurns}
                            min={1}
                            max={view.limits.maxTurns}
                            disabled={busy}
                            ariaLabel={t('field.maxTurns')}
                        />
                    </FormField>

                    <div className="space-y-tight" data-testid="behaviour-editor-compaction">
                        <FormField
                            label={t('field.compaction')}
                            description={t('editor.compactionHint', {
                                tokens: view.limits.compactionThreshold.engineDefaultByTier[modelTier],
                            })}
                        >
                            <RadioGroup
                                value={compactionMode}
                                onValueChange={(v) => setCompactionMode(v as CompactionMode)}
                                aria-label={t('field.compaction')}
                            >
                                {COMPACTION_MODES.map((mode) => (
                                    <label key={mode} htmlFor={`behaviour-compaction-${mode}`} className="flex items-center gap-compact text-sm">
                                        <RadioGroupItem id={`behaviour-compaction-${mode}`} value={mode} size="sm" disabled={busy} />
                                        <span>{t(`compaction.${mode}`)}</span>
                                    </label>
                                ))}
                            </RadioGroup>
                        </FormField>
                        {compactionMode === 'lower' ? (
                            <FormField
                                label={t('editor.compactionThresholdLabel')}
                                description={t('editor.compactionThresholdHint', { min: compactionMin, max: compactionMax })}
                            >
                                <NumberStepper
                                    id="behaviour-compaction-threshold"
                                    value={compactionThreshold}
                                    onChange={setCompactionThreshold}
                                    min={compactionMin}
                                    max={compactionMax}
                                    step={1_000}
                                    disabled={busy}
                                    ariaLabel={t('editor.compactionThresholdLabel')}
                                />
                            </FormField>
                        ) : null}
                        {/* The refusal beside the control, as plain text: a
                            FormField error would set `invalid` on the radio
                            group's root, which renders it onto a div. */}
                        {fieldError('compaction') ? (
                            <p className="text-xs text-content-error" role="alert" data-testid="behaviour-editor-compaction-error">
                                {fieldError('compaction')}
                            </p>
                        ) : null}
                    </div>

                    <FormField label={t('field.outputKind')} description={t('editor.outputKindHint')}>
                        <RadioGroup
                            value={outputKind}
                            onValueChange={(v) => setOutputKind(v as ProfileOutputKind)}
                            aria-label={t('field.outputKind')}
                        >
                            {PROFILE_OUTPUT_KINDS.map((kind) => (
                                <label key={kind} htmlFor={`behaviour-output-${kind}`} className="flex items-center gap-compact text-sm">
                                    <RadioGroupItem id={`behaviour-output-${kind}`} value={kind} size="sm" disabled={busy} />
                                    <span>{t(`outputKind.${kind}`)}</span>
                                </label>
                            ))}
                        </RadioGroup>
                    </FormField>

                    {deferrable.length > 0 ? (
                        <div className="space-y-tight" data-testid="behaviour-editor-deferral">
                            <FormField label={t('field.deferral')} description={t('editor.deferralHint')}>
                                <div className="space-y-tight" role="group" aria-label={t('field.deferral')}>
                                    {deferrable.map((tool) => (
                                        <label key={tool} htmlFor={`behaviour-deferral-${tool}`} className="flex items-center gap-compact text-sm">
                                            <Checkbox
                                                id={`behaviour-deferral-${tool}`}
                                                checked={deferredTools.includes(tool)}
                                                disabled={busy}
                                                onCheckedChange={(checked) =>
                                                    setDeferredTools((prev) =>
                                                        checked === true ? [...prev.filter((x) => x !== tool), tool] : prev.filter((x) => x !== tool),
                                                    )
                                                }
                                            />
                                            <span>{tool}</span>
                                        </label>
                                    ))}
                                </div>
                            </FormField>
                            {fieldError('deferral') ? (
                                <p className="text-xs text-content-error" role="alert" data-testid="behaviour-editor-deferral-error">
                                    {fieldError('deferral')}
                                </p>
                            ) : null}
                        </div>
                    ) : null}

                    <div className="space-y-tight" data-testid="behaviour-editor-memory">
                        <FormField label={t('field.memory')} description={t('editor.memoryHint')}>
                            <RadioGroup
                                value={memoryMode}
                                onValueChange={(v) => setMemoryMode(v as ProfileMemoryMode)}
                                aria-label={t('field.memory')}
                            >
                                {PROFILE_MEMORY_MODES.map((mode) => (
                                    <label key={mode} htmlFor={`behaviour-memory-${mode}`} className="flex items-center gap-compact text-sm">
                                        <RadioGroupItem id={`behaviour-memory-${mode}`} value={mode} size="sm" disabled={busy} />
                                        <span>{t(`memory.mode.${mode}`)}</span>
                                    </label>
                                ))}
                            </RadioGroup>
                        </FormField>
                        {memoryMode === 'RECALL_AND_REMEMBER' ? (
                            <FormField label={t('editor.memoryRetentionLabel')} description={t('editor.memoryRetentionHint')}>
                                <RadioGroup
                                    value={String(memoryRetention)}
                                    onValueChange={(v) => setMemoryRetention(Number(v))}
                                    aria-label={t('editor.memoryRetentionLabel')}
                                >
                                    {PROFILE_MEMORY_RETENTION_DAYS.map((days) => (
                                        <label key={days} htmlFor={`behaviour-memory-retention-${days}`} className="flex items-center gap-compact text-sm">
                                            <RadioGroupItem
                                                id={`behaviour-memory-retention-${days}`}
                                                value={String(days)}
                                                size="sm"
                                                disabled={busy}
                                            />
                                            <span>{t('memory.days', { count: days })}</span>
                                        </label>
                                    ))}
                                </RadioGroup>
                            </FormField>
                        ) : null}
                        {memoryMode !== 'OFF' ? (
                            <FormField label={t('editor.memoryCategoriesLabel')} description={t('editor.memoryCategoriesHint')} required>
                                <div className="space-y-tight" role="group" aria-label={t('editor.memoryCategoriesLabel')}>
                                    {AGENT_MEMORY_CATEGORIES.map((category) => (
                                        <label
                                            key={category}
                                            htmlFor={`behaviour-memory-category-${category}`}
                                            className="flex items-center gap-compact text-sm"
                                        >
                                            <Checkbox
                                                id={`behaviour-memory-category-${category}`}
                                                checked={memoryCategories.includes(category)}
                                                disabled={busy}
                                                onCheckedChange={(checked) =>
                                                    setMemoryCategories((prev) =>
                                                        checked === true
                                                            ? [...prev.filter((x) => x !== category), category]
                                                            : prev.filter((x) => x !== category),
                                                    )
                                                }
                                            />
                                            <span>{t(`memory.category.${category}`)}</span>
                                        </label>
                                    ))}
                                </div>
                            </FormField>
                        ) : null}
                        {view.workspaceMemoryEnabled === false && memoryMode !== 'OFF' ? (
                            <InlineNotice variant="info" data-testid="behaviour-editor-memory-workspace-off">
                                {t('memory.workspaceOff')}
                            </InlineNotice>
                        ) : null}
                        {fieldError('memory') ? (
                            <p className="text-xs text-content-error" role="alert" data-testid="behaviour-editor-memory-error">
                                {fieldError('memory')}
                            </p>
                        ) : null}
                    </div>

                    <FormField label={t('field.triggers')} description={t('editor.triggersHint')} required>
                        <div className="space-y-tight" role="group" aria-label={t('field.triggers')}>
                            {triggerChoices.map((trigger) => (
                                <div key={trigger}>
                                    <label className="flex items-center gap-compact text-sm">
                                        <Checkbox
                                            id={`behaviour-trigger-${trigger}`}
                                            aria-describedby={trigger === 'DELEGATION' ? 'behaviour-trigger-DELEGATION-hint' : undefined}
                                            checked={triggers.includes(trigger)}
                                            disabled={busy}
                                            onCheckedChange={(checked) =>
                                                setTriggers((prev) =>
                                                    checked === true ? [...prev.filter((x) => x !== trigger), trigger] : prev.filter((x) => x !== trigger),
                                                )
                                            }
                                        />
                                        <span>{t(`trigger.${trigger}`)}</span>
                                    </label>
                                    {trigger === 'DELEGATION' ? (
                                        <p id="behaviour-trigger-DELEGATION-hint" className="text-xs text-content-muted">
                                            {t('editor.delegationHint')}
                                        </p>
                                    ) : null}
                                </div>
                            ))}
                            {cannotReadItem ? (
                                <InlineNotice variant="warning" data-testid="behaviour-editor-delegation-lacks-tool">
                                    {t('editor.delegationLacksTool', { tool: DELEGATION_ITEM_TOOL })}
                                </InlineNotice>
                            ) : null}
                        </div>
                    </FormField>

                    <div className="flex flex-wrap justify-end gap-tight">
                        <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={onClose}>
                            {t('editor.cancel')}
                        </Button>
                        <Button type="submit" variant="secondary" size="sm" disabled={!canSave} data-testid="behaviour-editor-save">
                            {busy ? t('editor.saving') : t('editor.save')}
                        </Button>
                    </div>
                </form>
            </Sheet.Body>
        </Sheet>
    );
}
