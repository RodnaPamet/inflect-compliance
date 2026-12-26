/**
 * Pure helpers for the agent builder page (Inflect Business P11.3c2b; U25):
 * the wire shapes the builder routes answer, the form an agent is built and
 * revised in, the bodies the routes take, and one way to send a change and
 * read its refusal. The form is checked here as the server checks it (the
 * same limits, from the same modules), so a refusal names the field before
 * anything is sent; the server checks everything again. No React, so each
 * helper is unit-tested alone.
 *
 * Client-safe: type imports from the usecases, constants from client-safe
 * modules, and `fetch`.
 */
import type { StatusBadgeVariant } from '@/components/ui/status-badge';
import type { BuilderAgentSummary, BuilderNextStep, BuilderTool } from '@/app-layer/usecases/agent-builder';
import type { AgentProfileVersionView, AgentProfileView } from '@/app-layer/usecases/agent-profiles';
import { PROFILE_INSTRUCTIONS_MAX_CHARS, PROFILE_MAX_TOOLS, WRITABLE_PROFILE_TRIGGERS, profileNamesNoReadTool, type ProfileSkillRef } from '@/lib/agentic/agent-profile';
import { apiErrorMessage } from '@/lib/api-error';
import { AGENT_TEMPLATE_TRIGGERS, BUILDER_VERSION_DEFAULTS, type AgentTemplateTrigger } from '@/lib/modules/agent-template-types';

// ─── Wire shapes ────────────────────────────────────────────────────

export type BuilderToolWire = BuilderTool;
export type BuilderAgentWire = BuilderAgentSummary;
export type BuilderVersionWire = AgentProfileVersionView;
export type BuilderProfileWire = AgentProfileView;

export interface BuilderTemplateWire {
    key: string;
    module: string;
    name: string;
    instructions: string;
    toolNames: string[];
    allowedTriggers: AgentTemplateTrigger[];
    /** Absent from a server one release behind, as `skills` below. */
    skillNames?: string[];
}

export interface BuilderWire {
    tools: BuilderToolWire[];
    /** The held modules' skills that a run may mount. */
    skills?: ProfileSkillRef[];
    templates: BuilderTemplateWire[];
    agents: BuilderAgentWire[];
    truncated: boolean;
}

export interface BuilderAgentDetailWire {
    agent: BuilderAgentWire;
    profile: BuilderProfileWire;
}

export type RiskAnswer = 'YES' | 'PARTIALLY' | 'NO' | 'NA';
export const RISK_ANSWERS: readonly RiskAnswer[] = ['YES', 'PARTIALLY', 'NO', 'NA'];

export interface RiskStateWire {
    agent: { riskTier: string | null };
    status: string;
    domains: { id: string; name: string; description?: string | null }[];
    questions: {
        id: string;
        domainId: string;
        text: string;
        guidance: string | null;
        criticality: string;
        answer: RiskAnswer | null;
        note: string | null;
    }[];
    standing: { tier: string | null; tierInForce: string | null; completedAt: string | null } | null;
}

/** The fields of a run the sheet shows after a Test run starts. */
export interface RunWire {
    id: string;
    status: string;
    errorMessage: string | null;
}

// ─── Paths ──────────────────────────────────────────────────────────

export const BUILDER_PATH = '/admin/agent-builder';
export const BUILDER_AGENTS_PATH = `${BUILDER_PATH}/agents`;

export function builderAgentPath(agentId: string): string {
    return `${BUILDER_AGENTS_PATH}/${encodeURIComponent(agentId)}`;
}
export function behaviourPath(agentId: string): string {
    return `${builderAgentPath(agentId)}/behaviour`;
}
export function agentStatusPath(agentId: string): string {
    return `${builderAgentPath(agentId)}/status`;
}
export function riskPath(agentId: string): string {
    return `${builderAgentPath(agentId)}/risk-assessment`;
}
export function riskCompletePath(agentId: string): string {
    return `${riskPath(agentId)}/complete`;
}
export function versionActionPath(agentId: string, version: number, action: 'approve' | 'reject' | 'test-run'): string {
    return `${builderAgentPath(agentId)}/versions/${version}/${action}`;
}
/** A run, read by the Platform's runs API. */
export function runPath(runId: string): string {
    return `/agent-runs/${encodeURIComponent(runId)}`;
}

// ─── Display ────────────────────────────────────────────────────────

export const NEXT_STEP_VARIANT: Record<BuilderNextStep, StatusBadgeVariant> = {
    SET_UP_BEHAVIOUR: 'warning',
    SUBMIT: 'warning',
    AWAIT_APPROVAL: 'info',
    REVISE: 'error',
    ASSESS_RISK: 'warning',
    SWITCH_ON: 'info',
    ON: 'success',
    SUSPENDED: 'neutral',
};

/** How often the sheet reads a Test run until it settles. */
export const RUN_POLL_MS = 3000;

/** The run statuses after which nothing more happens to a run. */
const TERMINAL_RUN_STATUSES = new Set(['COMPLETED', 'FAILED', 'ABORTED', 'EMPTY_CATALOGUE']);

export function isRunSettled(status: string): boolean {
    return TERMINAL_RUN_STATUSES.has(status);
}

/** `CRM:pipelineReview` → `CRM.pipelineReview`, the template's message path. */
export function templateMessagePath(key: string): string | null {
    const match = /^([A-Z][A-Z0-9_]*):([a-zA-Z][a-zA-Z0-9]*)$/.exec(key);
    return match ? `${match[1]}.${match[2]}` : null;
}

/**
 * The versions the sheet shows: the one in force, and the newest when it is
 * another (waiting, rejected or a draft). Newest first, as the profile reads.
 */
export function shownVersions(profile: BuilderProfileWire): BuilderVersionWire[] {
    const current = profile.profile?.currentApprovedVersion ?? null;
    const inForce = current === null ? null : (profile.versions.find((v) => v.version === current) ?? null);
    const newest = profile.versions[0] ?? null;
    const out: BuilderVersionWire[] = [];
    if (newest && newest.version !== current && newest.status !== 'RETIRED') out.push(newest);
    if (inForce) out.push(inForce);
    return out;
}

export type TestRunOffer =
    | { offered: true }
    | { offered: false; reason: string; engine?: 'STATIC' | 'FLUE' }
    | { offered: false; reason: null };

/**
 * Whether the sheet offers a Test run of a version, as the start path would
 * decide it: the version waits for review or is in force, allows Test runs,
 * the workspace's state allows one (on Managed Agents only the version in
 * force), and it names a read tool. `reason: null` is a version the sheet offers nothing for at all.
 */
export function testRunOffer(profile: BuilderProfileWire, version: BuilderVersionWire): TestRunOffer {
    if (version.status !== 'SUBMITTED' && version.status !== 'APPROVED') return { offered: false, reason: null };
    if (!version.allowedTriggers.includes('TEST_RUN')) return { offered: false, reason: 'TRIGGER_NOT_ALLOWED' };
    const state = profile.testRun;
    if (!state.available) {
        return state.reason === 'ENGINE_DOES_NOT_RUN_PROFILES'
            ? { offered: false, reason: state.reason, engine: state.engine }
            : { offered: false, reason: state.reason };
    }
    if (state.approvedVersionOnly && version.status !== 'APPROVED') {
        return { offered: false, reason: 'NEEDS_APPROVED_VERSION' };
    }
    if (version.flow !== null && version.flowStepsNotRun.length > 0) return { offered: false, reason: 'FLOW_NOT_RUNNABLE' };
    // A Test run is read-only: a version naming only propose tools is offered
    // nothing, and the start refuses it (TEST_RUN_NO_READ_TOOL).
    if (profileNamesNoReadTool(version.toolNames)) return { offered: false, reason: 'NO_READ_TOOL' };
    return { offered: true };
}

// ─── The form ───────────────────────────────────────────────────────

export interface ClassificationForm {
    /** '' is "does not apply". */
    prohibitedPractice: string;
    annexIIIArea: string;
    transparencyCase: string;
    isAnnexIProductSafetyComponent: boolean;
}

export interface BuilderForm {
    name: string;
    description: string;
    instructions: string;
    toolNames: string[];
    allowedTriggers: AgentTemplateTrigger[];
    templateKey: string | null;
    classification: ClassificationForm;
    /** Tools of the revised version that the builder offers no more: the form says so, and the new version is without them. */
    toolsLeftOut: string[];
    skillRefs: ProfileSkillRef[];
    /** What the form has a box for: the modules' skills, and those the revised version has. */
    skillChoices: ProfileSkillRef[];
    /** Skills of the revised version that no run may mount any more, as `toolsLeftOut`. */
    skillsLeftOut: string[];
    /** What else the revised version has and this form does not show (#6823), as `toolsLeftOut`. */
    settingsLeftOut: BuilderSettingLeftOut[];
}

/**
 * A setting of a version written in the full register that the builder's save does
 * not carry over: it writes every version afresh, with its own defaults.
 */
export type BuilderSettingLeftOut = 'flow' | 'subagents' | 'modelTier' | 'effort' | 'maxTurns' | 'compaction' | 'deferral' | 'memory' | `trigger.${string}`;

export type BuilderField = 'name' | 'instructions' | 'toolNames' | 'allowedTriggers';
export type BuilderFieldError = 'NAME_LENGTH' | 'INSTRUCTIONS_REQUIRED' | 'INSTRUCTIONS_TOO_LONG' | 'TOOLS_REQUIRED' | 'TOOLS_TOO_MANY' | 'TRIGGERS_REQUIRED';

export const BUILDER_NAME_MIN = 2;
export const BUILDER_NAME_MAX = 200;
export const BUILDER_DESCRIPTION_MAX = 4000;

const NO_CLASSIFICATION: ClassificationForm = {
    prohibitedPractice: '',
    annexIIIArea: '',
    transparencyCase: '',
    isAnnexIProductSafetyComponent: false,
};

/** The triggers a builder agent may name, in the order the form shows them. */
export const BUILDER_TRIGGERS: readonly AgentTemplateTrigger[] = AGENT_TEMPLATE_TRIGGERS;

function knownTriggers(triggers: readonly string[]): AgentTemplateTrigger[] {
    return BUILDER_TRIGGERS.filter((t) => triggers.includes(t));
}

export const skillKey = (skill: ProfileSkillRef) => `${skill.origin}:${skill.name}`;

/** "Describe the job": nothing chosen, every tool and skill offered unticked, asked and tested. */
export function emptyForm(skills: readonly ProfileSkillRef[] = []): BuilderForm {
    return {
        name: '',
        description: '',
        instructions: '',
        toolNames: [],
        allowedTriggers: ['ASK', 'TEST_RUN'],
        templateKey: null,
        classification: { ...NO_CLASSIFICATION },
        toolsLeftOut: [],
        skillRefs: [],
        skillChoices: [...skills],
        skillsLeftOut: [],
        settingsLeftOut: [],
    };
}

/** A template copied into the form, for the person to edit. Its tools and skills only where offered. */
export function formFromTemplate(template: BuilderTemplateWire, offered: readonly BuilderToolWire[], name: string, skills: readonly ProfileSkillRef[] = []): BuilderForm {
    const offeredNames = new Set(offered.map((t) => t.name));
    return {
        ...emptyForm(skills),
        name,
        instructions: template.instructions,
        toolNames: template.toolNames.filter((n) => offeredNames.has(n)),
        allowedTriggers: knownTriggers(template.allowedTriggers),
        templateKey: template.key,
        skillRefs: skills.filter((s) => template.skillNames?.includes(s.name)),
    };
}

/**
 * A new version starts from the version the person revises, with the tools still
 * offered: one that is not has no box to untick, and the save would refuse it.
 * So with its skills, and `mountable` is every one the save would take: a version
 * written in the full register may have one that the builder does not offer.
 */
export function formFromVersion(
    version: BuilderVersionWire,
    offered: readonly BuilderToolWire[],
    skills: { offered: readonly ProfileSkillRef[]; mountable: readonly ProfileSkillRef[] } = { offered: [], mountable: [] },
): BuilderForm {
    const offeredNames = new Set(offered.map((t) => t.name));
    const mountable = new Set(skills.mountable.map(skillKey));
    const has = version.skillRefs.filter((s) => mountable.has(skillKey(s)));
    const offeredSkills = new Set(skills.offered.map(skillKey));
    return {
        ...emptyForm([...skills.offered, ...has.filter((s) => !offeredSkills.has(skillKey(s)))]),
        skillRefs: has,
        skillsLeftOut: version.skillRefs.filter((s) => !mountable.has(skillKey(s))).map((s) => s.name),
        instructions: version.instructions,
        toolNames: version.toolNames.filter((n) => offeredNames.has(n)),
        toolsLeftOut: version.toolNames.filter((n) => !offeredNames.has(n)),
        allowedTriggers: knownTriggers(version.allowedTriggers),
        settingsLeftOut: settingsLeftOut(version),
    };
}

/** What the version has that a version written here is without, in the order the agent's page shows it. */
function settingsLeftOut(v: BuilderVersionWire): BuilderSettingLeftOut[] {
    const has: ReadonlyArray<readonly [BuilderSettingLeftOut, boolean]> = [
        ['flow', v.flow !== null],
        ['subagents', v.subagents.length > 0],
        ['modelTier', v.modelTier !== BUILDER_VERSION_DEFAULTS.modelTier],
        ['effort', v.effort !== BUILDER_VERSION_DEFAULTS.effort],
        ['maxTurns', v.maxTurns !== BUILDER_VERSION_DEFAULTS.maxTurns],
        ['compaction', v.compactionThresholdTokens !== null],
        ['deferral', v.deferredToolNames.length > 0],
        ['memory', v.memory.mode !== 'OFF'],
    ];
    const triggers = WRITABLE_PROFILE_TRIGGERS.filter((t) => v.allowedTriggers.includes(t) && !BUILDER_TRIGGERS.some((b) => b === t));
    return [...has.filter(([, there]) => there).map(([setting]) => setting), ...triggers.map((t) => `trigger.${t}` as const)];
}

/**
 * What the server would refuse in the form, by field. A revision checks only
 * the behaviour; building also checks the name. The classification has no
 * error: an empty answer is "does not apply", which the server accepts.
 */
export function formErrors(form: BuilderForm, mode: 'build' | 'revise'): Partial<Record<BuilderField, BuilderFieldError>> {
    const errors: Partial<Record<BuilderField, BuilderFieldError>> = {};
    if (mode === 'build') {
        const name = form.name.trim();
        if (name.length < BUILDER_NAME_MIN || name.length > BUILDER_NAME_MAX) errors.name = 'NAME_LENGTH';
    }
    if (form.instructions.trim().length === 0) errors.instructions = 'INSTRUCTIONS_REQUIRED';
    else if (form.instructions.length > PROFILE_INSTRUCTIONS_MAX_CHARS) errors.instructions = 'INSTRUCTIONS_TOO_LONG';
    if (form.toolNames.length === 0) errors.toolNames = 'TOOLS_REQUIRED';
    else if (form.toolNames.length > PROFILE_MAX_TOOLS) errors.toolNames = 'TOOLS_TOO_MANY';
    if (form.allowedTriggers.length === 0) errors.allowedTriggers = 'TRIGGERS_REQUIRED';
    return errors;
}

function behaviourOf(form: BuilderForm) {
    return {
        instructions: form.instructions,
        toolNames: [...form.toolNames].sort(),
        allowedTriggers: knownTriggers(form.allowedTriggers),
        // Named only when there are some, so a server one release behind takes the body of an agent without.
        ...(form.skillRefs.length > 0 ? { skillRefs: form.skillRefs.map(({ origin, name }) => ({ origin, name })) } : {}),
    };
}

/** `POST /admin/agent-builder/agents`. Every classification question answered: '' and false are "does not apply". */
export function buildBody(form: BuilderForm) {
    const c = form.classification;
    const description = form.description.trim();
    return {
        name: form.name.trim(),
        description: description.length > 0 ? description : null,
        templateKey: form.templateKey,
        classification: {
            prohibitedPractice: c.prohibitedPractice || null,
            isAnnexIProductSafetyComponent: c.isAnnexIProductSafetyComponent,
            annexIIIArea: c.annexIIIArea || null,
            transparencyCase: c.transparencyCase || null,
        },
        behaviour: behaviourOf(form),
    };
}

/** `POST /admin/agent-builder/agents/:id/behaviour`. */
export function behaviourBody(form: BuilderForm) {
    return behaviourOf(form);
}

/** Tick or untick one name in a list, keeping the list's order stable. */
export function toggled<T extends string>(list: readonly T[], value: T, on: boolean): T[] {
    const without = list.filter((v) => v !== value);
    return on ? [...without, value] : without;
}

// ─── Sending ────────────────────────────────────────────────────────

export type SendResult<T> =
    | { ok: true; body: T }
    | { ok: false; message: string; status: number; reason: string | null };

/** The reason code a refusal carries (`error.details.reason`), if any. */
export function refusalReasonOf(body: unknown): string | null {
    if (!body || typeof body !== 'object') return null;
    const error = (body as { error?: unknown }).error;
    if (!error || typeof error !== 'object') return null;
    const details = (error as { details?: unknown }).details;
    if (!details || typeof details !== 'object' || Array.isArray(details)) return null;
    const reason = (details as { reason?: unknown }).reason;
    return typeof reason === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/.test(reason) ? reason : null;
}

/** Send a change to the builder API. A refusal comes back with the server's own sentence, never as a throw. */
export async function sendBuilder<T = unknown>(
    url: string,
    method: 'POST' | 'PUT',
    body: unknown,
    fallback: string,
): Promise<SendResult<T>> {
    try {
        const res = await fetch(url, {
            method,
            headers: { 'Content-Type': 'application/json' },
            body: body === undefined ? undefined : JSON.stringify(body),
        });
        const parsed = await res.json().catch(() => null);
        if (!res.ok) {
            return { ok: false, message: apiErrorMessage(parsed, fallback), status: res.status, reason: refusalReasonOf(parsed) };
        }
        return { ok: true, body: parsed as T };
    } catch {
        return { ok: false, message: fallback, status: 0, reason: null };
    }
}
