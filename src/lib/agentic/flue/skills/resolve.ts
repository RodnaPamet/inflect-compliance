/**
 * Resolve a workflow definition's declared skill names into the documents the
 * run binding carries (#3470).
 *
 * SEPARATE FROM THE LOADER so the agent module never reaches it. `index.ts`
 * touches `node:fs`; this file is what the driver calls, on the ordinary-Node
 * side of the boundary described in `agent.ts`. The agent receives the result.
 *
 * FAIL-CLOSED ON AN UNKNOWN NAME. A definition that asks for a skill the
 * corpus does not ship is a configuration error, and the alternative — drop it
 * and carry on — would give a run quietly less expertise than its definition
 * claims, which is the shape of defect that shows up as a bad answer rather
 * than as a failure.
 *
 * FAIL-CLOSED ON A REFUSED NAME, TOO (#3667), and with its own refusal. A skill
 * the text scan refused is on disk and is not mountable; a run that declares it
 * stops with `SkillTextRefusedError` naming the rule ids, so the operator reads
 * "refused" rather than the "not shipped" an unknown name gets.
 *
 * FAIL-CLOSED ON AN UNEVALUATED SKILL (#3666). A skill with no passing
 * evaluation record stops the run with `SkillNotMountableError` naming the
 * reason (`mount-gate.ts`). The gate runs once per skill per process: the files
 * it reads are part of the deployed build, like the corpus.
 *
 * FAIL-CLOSED ON ANOTHER MODEL, for a module's documents. A record says that ONE
 * model does what the text asks. A module's question is asked of the model the
 * deployment names (`agentFlueModel`), its tools are called by the assistant on
 * that model, and both stand open on nothing but the record, so a deployment
 * that names another model closes them until it has one of its own. The product's
 * own skills mount as before: `mount-gate.ts` says why.
 *
 * TENANT-AUTHORED SKILLS (#3680) are resolved by `resolveRunSkills`, which takes
 * the tenant's approved versions as an argument — the read is `tenant-mount.ts`,
 * scoped to the run's own tenant, so this module still touches no database. A
 * run mounts its workflow's declared repository skills, then every approved
 * version of the tenant's own that names the workflow, each through
 * `checkTenantSkillMountable` (the same text scan and evaluation recomputation),
 * with no cache. The catalogue budget is applied ONCE, over both together: the
 * per-turn cost is paid for every skill a run mounts, whoever wrote it. A
 * tenant skill that takes a repository skill's name is refused rather than
 * mounted beside it, because the runtime mounts a name once and a specialist
 * narrows the parent's skills by name.
 *
 * A MODULE'S SKILLS (Islestone module 6.6e, `src/lib/modules/agent-skills.ts`)
 * are repository skills that a workspace has only while it holds the module.
 * Whoever asks says which modules are held (`RequestContext.heldModules`), and
 * whoever does not say holds none: a workflow of the product, which runs in
 * every workspace, can therefore declare no module's skill. Each module's
 * directory is read when one of its skills is first asked for, so a fault there
 * stops nothing else.
 *
 * A MODULE'S QUESTION (7.9) is read, scanned and gated here as a skill is, and
 * handed to the modules' door alone (`evaluatedQuestion`): it is on no list, in
 * no picker, and a run that names it is refused.
 */
import {
    loadSkillCorpus,
    assertCatalogWithinBudget,
    catalogBytes,
    isQuestion,
    MAX_CATALOG_BYTES,
    SkillLoadError,
    SkillTextRefusedError,
    type LoadedSkill,
    type SkillCorpus,
} from './index';
import { agentFlueModel } from '@/lib/agentic/flue/model-selection';
import { canonicalJson } from '@/lib/canonical-json';
import { MODULE_SKILL_DIRECTORIES, moduleOfSkill } from '@/lib/modules/agent-skills';
import { GRANTED_MODULES, type GrantedModuleId } from '@/lib/modules/gate';

import {
    checkSkillMountable,
    pinForRow,
    SkillNotMountableError,
    type MountedSkillPin,
    type MountVerdict,
} from './mount-gate';
import { checkTenantSkillMountable, type TenantSkillVersionForMount } from './tenant-skill';

/**
 * The document a run binding carries — `FlueSkillDocument` in `run-binding.ts`,
 * by shape rather than by import. `workflow-runs.ts` reaches this module to pin
 * a run's skills before its row exists, and `run-binding.ts`'s own type imports
 * lead to `@flue/runtime`, which the node project cannot load
 * (`tests/guards/flue-esm-modules-stay-off-the-static-graph.test.ts`). The two
 * cannot drift: `execute.ts` hands this module's result to `bindRun`, so `tsc`
 * checks the shapes agree.
 */
export interface ResolvedSkillDocument {
    readonly name: string;
    readonly description: string;
    readonly instructions: string;
}

/** The modules a workspace holds, as a request's or a run's context names them. */
export type HeldModules = readonly GrantedModuleId[] | null | undefined;

/** Cached: a corpus is read-only files, and re-reading per run buys nothing. The product's own is under `null`. */
const corpora = new Map<GrantedModuleId | null, SkillCorpus>();
/** Cached per skill name, for the same reason. */
const verdicts = new Map<string, MountVerdict>();

function corpusOf(owner: GrantedModuleId | null): SkillCorpus {
    let c = corpora.get(owner);
    if (!c) corpora.set(owner, (c = owner === null ? loadSkillCorpus() : loadSkillCorpus(MODULE_SKILL_DIRECTORIES[owner])));
    return c;
}

/** What a workspace could be taught: the product's skills, then those of each module it holds. No question is one. */
export function shippedCorpus(held?: HeldModules): SkillCorpus {
    const { skills, refused } = shippedDocuments(held);
    return { skills: skills.filter((s) => !isQuestion(s)), refused };
}

/** The same with the modules' questions: every document that has an evaluation (`scripts/skills-evaluate.ts`) and a name nobody else may take. */
export function shippedDocuments(held?: HeldModules): SkillCorpus {
    const parts = [corpusOf(null), ...GRANTED_MODULES.filter((m) => held?.includes(m)).map(corpusOf)];
    return { skills: parts.flatMap((c) => c.skills), refused: parts.flatMap((c) => c.refused) };
}

/** The loaded skill of this name, or a refusal naming why it cannot be had. */
function lookup(held: HeldModules, name: string, unknownReason: string): LoadedSkill {
    const owner = moduleOfSkill(name);
    if (owner !== null && !held?.includes(owner)) {
        throw new SkillLoadError(name, `belongs to the ${owner} module, which this workspace, or whoever started the run, does not hold`);
    }
    const c = corpusOf(owner);
    const skill = c.skills.find((s) => s.name === name);
    if (skill && isQuestion(skill)) throw new SkillLoadError(name, `is a question of the ${owner} module, which no agent may be taught`);
    if (skill) return skill;
    const refused = c.refused.find((r) => r.name === name);
    if (refused) throw new SkillTextRefusedError(name, refused.rules, refused.guardRules);
    throw new SkillLoadError(name, unknownReason);
}

/** The gate's verdict on one loaded skill, cached: a module's for the model this deployment names. */
function verdictFor(skill: LoadedSkill): MountVerdict {
    let v = verdicts.get(skill.name);
    if (!v) {
        v = checkSkillMountable(skill, undefined, moduleOfSkill(skill.name) === null ? undefined : agentFlueModel());
        verdicts.set(skill.name, v);
    }
    return v;
}

/**
 * Has a real model passed this shipped skill's evaluation, by the gate's own
 * verdict? What opens a module's proposing tool that stands behind the skill
 * (`src/lib/mcp/mount-gated-tools.ts`). A skill that cannot be read is no
 * evidence: it answers no rather than take every catalogue of tools down.
 */
export function shippedSkillPasses(name: string): boolean {
    try {
        const skill = corpusOf(moduleOfSkill(name)).skills.find((s) => s.name === name);
        return skill !== undefined && verdictFor(skill).ok;
    } catch {
        return false;
    }
}

/**
 * The shipped documents a model has passed, but not the one this deployment names
 * (`AGENT_FLUE_MODEL`): a module's are closed by that, the product's own go on
 * working on a model nobody tested them with. For the notice at the start
 * (`records-of-another-model.ts`).
 */
export function documentsOfAnotherModel(): { readonly model: string; readonly closed: readonly string[]; readonly stillUsed: readonly string[] } {
    const model = agentFlueModel();
    const others = shippedDocuments(GRANTED_MODULES).skills.flatMap((skill) => {
        const v = checkSkillMountable(skill, undefined, model);
        return !v.ok && v.reason === 'OTHER_MODEL' ? [skill.name] : [];
    });
    return { model, closed: others.filter((name) => moduleOfSkill(name) !== null), stillUsed: others.filter((name) => moduleOfSkill(name) === null) };
}

/**
 * A module's question as it is asked, or null while no real model has passed
 * its evaluation for this exact text, or where there is no such question. The
 * same verdict as a skill's, and closed for the same reasons: a text that
 * cannot be read is no evidence.
 */
export function evaluatedQuestion(name: string): LoadedSkill | null {
    if (!shippedSkillPasses(name)) return null;
    const skill = corpusOf(moduleOfSkill(name)).skills.find((s) => s.name === name);
    return skill && isQuestion(skill) ? skill : null;
}

/** A skill a run may mount, with its pin — or a refusal naming why not. */
function mountable(held: HeldModules, name: string, unknownReason: string): { skill: LoadedSkill; pin: MountedSkillPin } {
    const skill = lookup(held, name, unknownReason);
    const v = verdictFor(skill);
    if (!v.ok) throw new SkillNotMountableError(name, v.reason, v.detail);
    return { skill, pin: v.pin };
}

export function resolveSkillsFor(declared: readonly string[] | undefined): ResolvedSkillDocument[] {
    if (!declared || declared.length === 0) return [];
    const resolved: ResolvedSkillDocument[] = [];
    for (const name of declared) {
        const { skill } = mountable(null, name, 'declared by a workflow definition but not in the shipped corpus');
        resolved.push({ name: skill.name, description: skill.description, instructions: skill.instructions });
    }
    // The per-turn cost of THIS run's catalog, not the whole corpus's. A
    // definition mounting every skill pays for every one on every turn.
    assertCatalogWithinBudget(resolved.map((r) => ({ ...r, license: '', metadata: {} })));
    return resolved;
}

/**
 * What a run declaring these skills will be taught, as the pin its row records
 * (#3666): name, version and content hash per skill, in declaration order. It
 * applies every refusal `resolveSkillsFor` applies, so a run that could not
 * mount its skills is refused before its row is written, not after.
 */
export function resolveSkillPins(declared: readonly string[] | undefined): MountedSkillPin[] {
    resolveSkillsFor(declared);
    return (declared ?? []).map((name) => mountable(null, name, 'declared by a workflow definition but not in the shipped corpus').pin);
}

/** What a run mounts and what its row pins, in the same order. */
export interface RunSkillMount {
    readonly documents: ResolvedSkillDocument[];
    readonly pins: MountedSkillPin[];
}

/**
 * Order tenant versions by name, by code unit rather than by locale, so a run
 * that resumes resolves the same order its row pinned on every host.
 */
function byName<T extends { readonly name: string }>(a: T, b: T): number {
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

/**
 * Everything a run of this workflow mounts IN THIS TENANT, with the pin its row
 * records: the declared repository skills in declaration order, then the
 * tenant's own approved versions in name order. `tenantVersions` must already
 * be narrowed to the run's tenant and to versions naming this workflow;
 * `tenant-mount.ts` is the read that does both.
 *
 * Fails closed on every refusal `resolveSkillsFor` applies, on a skill of a
 * module that is not `held`, on a tenant version the gate refuses, on a tenant
 * skill named like one of the product's own, and on a combined catalogue over
 * budget.
 */
export function resolveRunSkills(
    declared: readonly string[] | undefined,
    tenantVersions: readonly TenantSkillVersionForMount[],
    held?: HeldModules,
): RunSkillMount {
    const documents: ResolvedSkillDocument[] = [];
    const pins: MountedSkillPin[] = [];
    for (const name of declared ?? []) {
        const { skill, pin } = mountable(held, name, 'declared by a workflow definition but not in the shipped corpus');
        documents.push({ name: skill.name, description: skill.description, instructions: skill.instructions });
        pins.push(pin);
    }
    const seen = new Set(documents.map((d) => d.name));
    for (const v of [...tenantVersions].sort(byName)) {
        const taken = tenantNameRefusal(v.name);
        if (taken) throw taken;
        if (seen.has(v.name)) throw new SkillLoadError(v.name, 'duplicate skill name');
        const mounted = tenantGateMount(v);
        if (!mounted.ok) throw mounted.error;
        seen.add(v.name);
        documents.push(mounted.document);
        pins.push(mounted.pin);
    }
    // ONE budget over BOTH: the per-turn cost of this run's catalogue is every
    // mounted skill's line, repository and tenant alike.
    assertCatalogWithinBudget(documents);
    return { documents, pins };
}

/** One tenant version as a run mounts it, or the refusal a run is given for it. */
export type TenantVersionMount =
    | { readonly ok: true; readonly document: ResolvedSkillDocument; readonly pin: MountedSkillPin }
    | { readonly ok: false; readonly error: SkillLoadError };

/**
 * A tenant skill named like one of the product's own: the runtime mounts a name
 * once. A MODULE's name is not refused here. No new skill can take it
 * (`repositorySkillNames`), and one a workspace had before the module shipped its
 * own goes on working: what the two share is a run that mounts both, and
 * `resolveRunSkills` refuses that one.
 */
function tenantNameRefusal(name: string): SkillLoadError | null {
    return namesIn(corpusOf(null)).has(name)
        ? new SkillLoadError(name, 'a tenant skill may not take the name of a repository skill')
        : null;
}

/** The tenant mount gate's verdict on one version, as a run is given it. */
function tenantGateMount(v: TenantSkillVersionForMount): TenantVersionMount {
    const verdict = checkTenantSkillMountable(v);
    if (!verdict.ok) {
        return {
            ok: false,
            error: verdict.kind === 'refused'
                ? new SkillTextRefusedError(v.name, verdict.rules, verdict.guardRules)
                : new SkillNotMountableError(v.name, verdict.reason, verdict.detail),
        };
    }
    return {
        ok: true,
        document: { name: v.name, description: verdict.skill.description, instructions: verdict.skill.instructions },
        pin: verdict.pin,
    };
}

/**
 * WHAT A RUN ASKS OF ONE TENANT VERSION before it mounts it, the per-version
 * half of `resolveRunSkills`, which asks the same two things in the same
 * order: no shipped skill holds its name, and the tenant mount gate
 * (`checkTenantSkillMountable`: approved, by a second person, its text still
 * hashing to the approval's pin, the text scan, and the evaluation record
 * recomputed from its raw answers) passes it. Nothing is cached: a tenant
 * version is a database row, read fresh by every caller.
 */
export function tenantVersionMount(v: TenantSkillVersionForMount): TenantVersionMount {
    const taken = tenantNameRefusal(v.name);
    return taken ? { ok: false, error: taken } : tenantGateMount(v);
}

/**
 * The catalogue lines of the tenant versions a run could mount, each asked by
 * `tenantVersionMount`; a version a run would refuse is left out. An agent
 * profile's picker offers these, and its save and approval accept these and
 * refuse any other tenant name as unknown (owner decision, 2026-10-30). The
 * caller reads the versions with the columns the gate reads
 * (`TENANT_SKILL_MOUNT_SELECT` in `tenant-mount.ts`).
 */
export function mountableTenantSkillLines(versions: readonly TenantSkillVersionForMount[]): { name: string; description: string }[] {
    return versions.flatMap((v) => {
        const mounted = tenantVersionMount(v);
        return mounted.ok ? [{ name: mounted.document.name, description: mounted.document.description }] : [];
    });
}

function namesIn(c: SkillCorpus): ReadonlySet<string> {
    return new Set([...c.skills.map((s) => s.name), ...c.refused.map((r) => r.name)]);
}

/**
 * Every name the product and its modules ship, refused skills included: a new
 * tenant skill may take none of them, whichever modules the workspace holds
 * (the usecase refuses at creation; for the product's own names the resolver
 * refuses again, because a later deploy may add a repository skill of that name).
 */
export function repositorySkillNames(): ReadonlySet<string> {
    return namesIn(shippedDocuments(GRANTED_MODULES));
}

/**
 * The catalogue-line fields of every repository skill MOUNTABLE where these
 * modules are held, by name.
 *
 * Mountable is what `mountable` asks of a run, from the same cache: the text
 * scan did not refuse the skill (it is in the corpus's `skills`, not its
 * `refused`), AND the mount gate passes it (`verdictFor`, the cached
 * `checkSkillMountable` verdict: a passing evaluation record for this exact
 * text). A skill that fails either never mounts, so it is absent here, and the
 * agent profile surface, the only caller, neither offers it nor accepts it
 * (#4590; the gate, owner decision 2026-10-30).
 *
 * Deliberately NOT the same population as `repositorySkillNames` above, which
 * includes the refused. A skill absent here has no catalogue line to price, and
 * a caller pricing a catalogue must not read that absence as "costs nothing to
 * mount". It costs a refusal.
 */
export function repositorySkillCatalogue(held?: HeldModules): ReadonlyMap<string, { readonly name: string; readonly description: string }> {
    const c = shippedCorpus(held);
    return new Map(
        c.skills.filter((s) => verdictFor(s).ok).map((s) => [s.name, { name: s.name, description: s.description }]),
    );
}

/** Test seam: drop the cache so a suite can vary the corpus. */
export function resetSkillCache(): void {
    corpora.clear();
    verdicts.clear();
}

/** The fields of a workflow definition this module reads. */
export interface DeclaresSkills {
    readonly key: string;
    readonly skills?: readonly string[];
}

export interface WorkflowCatalog {
    readonly key: string;
    /** What every turn of a run of this workflow pays for its mountable skills. */
    readonly bytes: number;
    /** Declared skills the text scan refused. A run of this workflow fails closed. */
    readonly refused: readonly string[];
}

/**
 * The always-present catalogue cost of each workflow: what every turn of a run
 * of that workflow pays for its declared skills. Fails closed on a skill the
 * corpus does not ship, exactly as a run would. A REFUSED skill is reported
 * rather than thrown, so the surface that shows refusals can still be drawn; it
 * costs nothing, because no run of that workflow gets far enough to mount it.
 */
export function workflowCatalogs(
    defs: readonly DeclaresSkills[],
    tenantSkills: readonly TenantCatalogueEntry[] = [],
): WorkflowCatalog[] {
    const c = shippedCorpus();
    return defs.map((d) => {
        const declared: { name: string; description: string }[] = [];
        const refused: string[] = [];
        for (const name of d.skills ?? []) {
            if (c.refused.some((r) => r.name === name)) {
                refused.push(name);
                continue;
            }
            declared.push(lookup(null, name, `declared by workflow "${d.key}" but not in the shipped corpus`));
        }
        // The tenant's approved skills that name this workflow pay the same
        // per-turn price as the repository's (#3680).
        for (const t of tenantSkills) if (t.workflowKeys.includes(d.key)) declared.push(t);
        return { key: d.key, bytes: catalogBytes(declared), refused };
    });
}

/** The catalogue line of a tenant skill and the workflows it mounts on. */
export interface TenantCatalogueEntry {
    readonly name: string;
    readonly description: string;
    readonly workflowKeys: readonly string[];
}

/**
 * The workflows whose catalogue these tenant skills, together with each
 * workflow's declared repository skills, would put over budget. Empty when
 * every one fits. The approval of a tenant skill refuses on a non-empty answer,
 * so a reviewer learns before a run does; the run applies the same budget again
 * (`resolveRunSkills`), because two approvals can race.
 */
export function workflowsOverBudget(
    defs: readonly DeclaresSkills[],
    tenantSkills: readonly TenantCatalogueEntry[],
): { key: string; bytes: number }[] {
    return workflowCatalogs(defs, tenantSkills)
        .filter((w) => w.bytes > MAX_CATALOG_BYTES)
        .map((w) => ({ key: w.key, bytes: w.bytes }));
}

/**
 * Every workflow's declared skills must be mountable and fit the per-turn
 * budget. The budget binds here and at run time (`resolveSkillsFor`), never on
 * the corpus as a whole: the corpus may hold more than any one prompt pays for.
 */
export function assertWorkflowCatalogsWithinBudget(defs: readonly DeclaresSkills[]): void {
    for (const d of defs) {
        const declared: LoadedSkill[] = (d.skills ?? []).map((name) =>
            lookup(null, name, `declared by workflow "${d.key}" but not in the shipped corpus`),
        );
        assertCatalogWithinBudget(declared);
    }
}

/**
 * Every skill any of these workflows declares must pass the mount gate. CI runs
 * this over the registered definitions, so a workflow cannot ship declaring a
 * skill no model has passed — the refusal would otherwise first appear as a
 * failed run.
 */
export function assertWorkflowSkillsMountable(defs: readonly DeclaresSkills[]): void {
    for (const d of defs) {
        for (const name of d.skills ?? []) mountable(null, name, `declared by workflow "${d.key}" but not in the shipped corpus`);
    }
}

/**
 * Would a run that resumes now be taught what its row pinned (#3666)?
 *
 * A run re-resolves its skills on every segment, and a deploy between two
 * segments can change a skill's text. The pin would then describe a run that
 * no longer exists, so a mismatch is reported here and the caller fails the
 * run rather than continue under different instructions. Returns null when the
 * two agree, and when the row predates the pin (NULL): there is nothing to
 * compare against, and refusing every run that started before the deploy would
 * be a migration-day outage, not a control.
 *
 * The message names skills and never their text.
 */
export function skillPinDrift(pinned: unknown, current: readonly MountedSkillPin[]): string | null {
    if (pinned === null || pinned === undefined) return null;
    // `pinForRow`, the shape the row stores: a repository pin's three keys, and a
    // tenant pin's two more. A repository pin is unchanged from #3666, so a run
    // pinned before tenant skills existed does not drift on resume.
    const now = current.map(pinForRow);
    if (canonicalJson(pinned) === canonicalJson(now)) return null;
    const was = Array.isArray(pinned) ? pinned : [];
    const key = (p: unknown) => canonicalJson(p);
    const before = new Set(was.map(key));
    const after = new Set(now.map(key));
    const name = (p: unknown) => (p && typeof p === 'object' && typeof (p as { name?: unknown }).name === 'string' ? (p as { name: string }).name : '?');
    const changed = [...new Set([
        ...was.filter((p) => !after.has(key(p))).map(name),
        ...now.filter((p) => !before.has(key(p))).map(name),
    ])].sort();
    return `the run was pinned to different skills than it would mount now (${changed.join(', ') || 'order changed'})`;
}
