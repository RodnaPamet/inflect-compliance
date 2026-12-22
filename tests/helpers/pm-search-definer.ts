/**
 * The PM module's search functions (Islestone module A11; Islestone's owner
 * decision 245, same licensor; migrations `20270116100100_pm_search_vectors`
 * `20270116100200_pm_page_search_vectors` and `20270131110000_pm_attachment_search`;
 * docs/rls-tenant-isolation.md, "The PM search functions: a named exception"),
 * and the pure checks every test of them shares.
 *
 * A search function is SECURITY DEFINER and owned by a role that is not
 * subject to row-level security, so its body IS the isolation: these checks
 * read a definition (from a migration, or `pg_proc.prosrc`) and name every way
 * it could stop isolating: the workspace taken from anything but
 * `app.tenant_id`, the module's grant (`app.held_modules`, which the
 * `module_visibility` policy asks of every other read) not asked, a table
 * joined across workspaces, a missing `deletedAt` or visibility predicate, an
 * unbounded result, a text column returned, a shadowable name.
 * `tests/guards/pm-search-definer-functions.test.ts` runs them over the
 * migrations and pins each body's hash;
 * `tests/integration/pm-search-definer.test.ts` runs them over the catalogue.
 */
import { createHash } from 'node:crypto';

import { sqlCodeOf } from './source-blocks';

/** Escapes every regular-expression metacharacter, backslash included. */
function escapeRegExp(text: string): string {
    return text.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
}

/** The role that owns every search function: NOLOGIN, BYPASSRLS, column SELECT only. */
export const SEARCH_DEFINER_ROLE = 'app_search_definer';

/** The fixed search path every search function sets. */
export const SEARCH_DEFINER_SEARCH_PATH = 'pg_catalog, public, pg_temp';

export interface SearchDefinerSpec {
    name: string;
    /** The argument types, as `pg_get_function_identity_arguments` would list them without names. */
    argTypes: string;
    /** The one module under `src/` that calls it. */
    caller: string;
    /** The tables its body reads, by alias. */
    tables: Readonly<Record<string, 'WorkItem' | 'Project' | 'PmComment' | 'SearchVector' | 'Page' | 'PageSearchVector' | 'AttachmentSearchVector' | 'Attachment'>>;
    /** Its hard cap on rows. */
    cap: number;
    /** The columns it returns: ids and ranks only. */
    returns: readonly string[];
    /** sha256 of the body between `$fn$` delimiters, as written in the migration. A change is a reviewed diff. */
    bodySha256: string;
    /**
     * Owner decision 250: it ranks only a bounded candidate set, the newest
     * `candidates` matches read one past the bound, reached by a walk of the
     * newest `walkWindow` vectors (in a workspace of at least
     * `largeWorkspace` vectors, for a query matching at least `denseMatches`
     * of the newest `denseSample`) or else by every match; `bounded` says the
     * bound cut them. Absent: no candidate bound.
     */
    candidates?: { bound: number; walkWindow: number; largeWorkspace: number; denseSample: number; denseMatches: number };
    /**
     * Decision 250: every call planned with its arguments folded to constants
     * (`SET plan_cache_mode = force_custom_plan`) and never compiled
     * (`SET jit = off`). Absent: no setting but `search_path`.
     */
    planSettings?: boolean;
}

export const SEARCH_DEFINER_FUNCTIONS: readonly SearchDefinerSpec[] = [
    {
        name: 'search_work_item_titles',
        argTypes: 'text, text, text, text, boolean, text[], integer',
        caller: 'src/app-layer/repositories/pm/WorkItemRepository.ts',
        tables: { w: 'WorkItem', p: 'Project' },
        cap: 100,
        returns: ['id', 'ordinal'],
        bodySha256: '0e1fbef8fe69345deb4dc533d0f4c8753f95269b9b6f5082f25df00b8a478f18',
    },
    {
        name: 'search_work_item_title_words',
        argTypes: 'text, boolean, text[], integer',
        caller: 'src/app-layer/repositories/pm/WorkItemRepository.ts',
        tables: { w: 'WorkItem', p: 'Project' },
        cap: 1000,
        returns: ['id'],
        bodySha256: '00dc1ea1de31ce9ca372bcb1582cc0316151e11301e647b71580676cad079cf2',
    },
    {
        name: 'search_work_item_title_substring',
        argTypes: 'text, boolean, text[], integer',
        caller: 'src/app-layer/repositories/pm/WorkItemRepository.ts',
        tables: { w: 'WorkItem', p: 'Project' },
        cap: 1000,
        returns: ['id'],
        bodySha256: 'fa001eb8d941c4996b931d05009b135a720d6632cdf2bc3ba7554249edc652af',
    },
    {
        name: 'search_project_names',
        argTypes: 'text, text, text, boolean, text[], integer',
        caller: 'src/app-layer/repositories/pm/ProjectRepository.ts',
        tables: { p: 'Project' },
        cap: 100,
        returns: ['id', 'ordinal'],
        bodySha256: 'ba6bfe282c15eb0cf5c8363158c30f11b1ce96188aca6f466b09564d70d8fb49',
    },
    {
        name: 'search_item_contents',
        argTypes: 'text, boolean, text[], integer',
        caller: 'src/app-layer/repositories/pm/SearchVectorRepository.ts',
        tables: { s: 'SearchVector', w: 'WorkItem', p: 'Project', c: 'PmComment' },
        cap: 1000,
        returns: ['workItemId', 'commentId', 'rank', 'bounded'],
        bodySha256: '7768944f6a39635a0d391b08d80240e2e0a2a885af3032a3ee68c21753c89c1d',
        candidates: { bound: 2000, walkWindow: 50000, largeWorkspace: 100000, denseSample: 2000, denseMatches: 100 },
        planSettings: true,
    },
    // A11d (migration `20270116100200_pm_page_search_vectors`): a page's tree is the workspace's or a live, unarchived,
    // visible project's.
    {
        name: 'search_page_titles',
        argTypes: 'text, text, text, boolean, text[], integer',
        caller: 'src/app-layer/repositories/pm/PageRepository.ts',
        tables: { g: 'Page', p: 'Project' },
        cap: 100,
        returns: ['id', 'ordinal'],
        bodySha256: '444f605fb91806501e45133b4424437ad887e53eb2e37d5d9d853777ea22db2d',
    },
    {
        name: 'search_page_contents',
        argTypes: 'text, boolean, text[], integer',
        caller: 'src/app-layer/repositories/pm/PageSearchVectorRepository.ts',
        tables: { s: 'PageSearchVector', g: 'Page', p: 'Project', c: 'PmComment' },
        cap: 1000,
        returns: ['pageId', 'commentId', 'rank', 'bounded'],
        bodySha256: 'd3fe867596d0ab59fab5c64c8e47a6ccba1512b352c895808cdb463bd9f5849c',
        candidates: { bound: 2000, walkWindow: 50000, largeWorkspace: 100000, denseSample: 2000, denseMatches: 100 },
        planSettings: true,
    },
    // A32g (migration `20270131110000_pm_attachment_search`): the names of live, listed attachments of items, of pages and
    // of the comments on either, one row an item or a page with its best attachment.
    {
        name: 'search_attachment_names',
        argTypes: 'text, boolean, text[], integer',
        caller: 'src/app-layer/repositories/pm/AttachmentSearchVectorRepository.ts',
        tables: { s: 'AttachmentSearchVector', a: 'Attachment', w: 'WorkItem', p: 'Project', c: 'PmComment' },
        cap: 1000,
        returns: ['attachmentId', 'workItemId', 'pageId', 'commentId', 'rank', 'bounded'],
        bodySha256: '10ea644e516fc3cdc92575d99f2df26666e1c26ad9c0f98c2d39322f0c90ba89',
        candidates: { bound: 2000, walkWindow: 50000, largeWorkspace: 100000, denseSample: 2000, denseMatches: 100 },
        planSettings: true,
    },
    {
        name: 'search_page_attachment_names',
        argTypes: 'text, boolean, text[], integer',
        caller: 'src/app-layer/repositories/pm/AttachmentSearchVectorRepository.ts',
        tables: { s: 'AttachmentSearchVector', a: 'Attachment', g: 'Page', p: 'Project', c: 'PmComment' },
        cap: 1000,
        returns: ['attachmentId', 'pageId', 'commentId', 'rank', 'bounded'],
        bodySha256: '5b78de3f4523b7fbd2f5ed9f791d2c23307c8a1b2bd79c4d74f4d65dd53d038c',
        candidates: { bound: 2000, walkWindow: 50000, largeWorkspace: 100000, denseSample: 2000, denseMatches: 100 },
        planSettings: true,
    },
];

/** One `CREATE FUNCTION search_…` as written in a migration. */
export interface SearchDefinerDefinition {
    name: string;
    /** The parameter list, as written. */
    params: string;
    /** The `RETURNS TABLE (…)` column list, as written. */
    returns: string;
    /** Everything between the closing `)` of RETURNS TABLE and `AS $fn$`: language, volatility, SECURITY DEFINER, SET. */
    attributes: string;
    /** The body between the `$fn$` delimiters, exactly. */
    body: string;
}

const DEFINITION = /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+"pm"\."(search_\w+)"\s*\(([\s\S]*?)\)\s*RETURNS\s+TABLE\s*\(([^)]*)\)([\s\S]*?)\bAS\s+\$fn\$([\s\S]*?)\$fn\$\s*;/g;

/** Every search function a migration's SQL defines, in order. */
export function definitionsIn(sql: string): SearchDefinerDefinition[] {
    return [...sql.matchAll(DEFINITION)].map((m) => ({ name: m[1]!, params: m[2]!, returns: m[3]!, attributes: m[4]!, body: m[5]! }));
}

/** Any `CREATE FUNCTION search_…` header, matched or not by {@link DEFINITION} (so an unparsable one is not missed). */
export function definitionHeadersIn(sql: string): string[] {
    return [...sql.matchAll(/CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:"?\w+"?\.)?"?(search_\w+)/g)].map((m) => m[1]!);
}

export function bodySha256(body: string): string {
    return createHash('sha256').update(body).digest('hex');
}

/**
 * Every way the body of `spec`'s function could stop isolating, as sentences;
 * empty when it holds. `params`, `returns` and `attributes` come from the
 * header (a migration's, or the catalogue's equivalents).
 */
export function definerProblems(spec: SearchDefinerSpec, def: Pick<SearchDefinerDefinition, 'params' | 'returns' | 'attributes' | 'body'>): string[] {
    const problems: string[] = [];
    const body = sqlCodeOf(def.body);
    const attributes = sqlCodeOf(def.attributes);

    // ── The header ───────────────────────────────────────────────────
    if (!/\bSECURITY\s+DEFINER\b/i.test(attributes)) problems.push('not SECURITY DEFINER');
    if (!new RegExp(`\\bSET\\s+search_path\\s*=\\s*${SEARCH_DEFINER_SEARCH_PATH.replace(/ /g, '\\s*')}\\s*(\\n|$)`, 'i').test(attributes)) {
        problems.push(`search_path is not fixed to ${SEARCH_DEFINER_SEARCH_PATH}`);
    }
    if (/\bLEAKPROOF\b/i.test(attributes) && !/\bNOT\s+LEAKPROOF\b/i.test(attributes)) problems.push('marked LEAKPROOF');
    const configured = [...attributes.matchAll(/\bSET\s+(\w+)\s*(?:=|\bTO\b)\s*([^\n]*)/gi)].map((m) => ({ name: m[1]!.toLowerCase(), value: m[2]!.trim() }));
    for (const s of configured) {
        if (s.name === 'search_path') continue;
        if (s.name === 'plan_cache_mode' && spec.planSettings && s.value === 'force_custom_plan') continue;
        if (s.name === 'jit' && spec.planSettings && s.value === 'off') continue;
        problems.push(`sets ${s.name} = ${s.value}`);
    }
    if (spec.planSettings && !configured.some((s) => s.name === 'plan_cache_mode')) problems.push('does not set plan_cache_mode = force_custom_plan');
    if (spec.planSettings && !configured.some((s) => s.name === 'jit')) problems.push('does not set jit = off');
    const paramNames = def.params.split(',').map((p) => p.trim().split(/\s+/)[0]!).filter(Boolean);
    for (const name of paramNames) if (/tenant/i.test(name)) problems.push(`takes the workspace as an argument (${name})`);
    if (!paramNames.includes('p_limit')) problems.push('has no p_limit parameter');
    if (!paramNames.includes('p_all_projects') || !paramNames.includes('p_project_ids')) problems.push('does not take the visibility input (p_all_projects, p_project_ids)');
    const returned = def.returns.split(',').map((c) => c.trim().split(/\s+/)[0]!.replace(/"/g, ''));
    if (returned.join(',') !== spec.returns.join(',')) problems.push(`returns ${returned.join(', ')}, not ${spec.returns.join(', ')}`);

    // ── The workspace, from app.tenant_id and nowhere else ───────────
    const settings = [...body.matchAll(/current_setting\s*\(([^)]*)\)/g)].map((m) => m[1]!.replace(/\s+/g, ' ').trim());
    if (settings.filter((x) => x === "'app.tenant_id', true").length !== 1) problems.push('does not read app.tenant_id exactly once (current_setting)');
    for (const x of settings) if (x !== "'app.tenant_id', true" && x !== "'app.held_modules', true") problems.push(`reads the setting ${x}`);
    // ── The module's grant, which the module_visibility policy would ask ─
    if (!/\bv_held\s+boolean\s*:=\s*'PM'\s*=\s*ANY\s*\(\s*string_to_array\s*\(\s*current_setting\s*\(\s*'app\.held_modules'\s*,\s*true\s*\)\s*,\s*','\s*\)\s*\)\s*;/.test(body)) {
        problems.push('does not bind v_held from app.held_modules');
    }
    if (!/\bv_tenant\s+text\s*:=\s*NULLIF\s*\(\s*current_setting\s*\(\s*'app\.tenant_id'\s*,\s*true\s*\)\s*,\s*''\s*\)\s*;/.test(body)) {
        problems.push("does not bind v_tenant := NULLIF(current_setting('app.tenant_id', true), '')");
    }
    const guard = body.search(/\bIF\s+v_tenant\s+IS\s+NULL\s+OR\s+v_held\s+IS\s+NOT\s+TRUE\s+THEN\s+RETURN\s*;\s*END\s+IF\s*;/);
    const query = body.search(/\bRETURN\s+QUERY\b/);
    if (guard < 0 || query < 0 || guard > query) problems.push('does not return nothing before its query when app.tenant_id is unset or the module is not held');
    if ((body.match(/\bRETURN\s+QUERY\b/g) ?? []).length !== 1) problems.push('has not exactly one RETURN QUERY');
    if (/:=/.test(body.replace(/\bv_tenant\s+text\s*:=/, '').replace(/\bv_held\s+boolean\s*:=/, ''))) problems.push('assigns a variable other than v_tenant and v_held');
    for (const m of body.matchAll(/"tenantId"\s*=\s*([^\s)]+)/g)) {
        const rhs = m[1]!;
        if (rhs !== 'v_tenant' && !/^[a-z]\."tenantId"$/.test(rhs)) problems.push(`compares a workspace with ${rhs}`);
    }
    if (/\$\d/.test(body)) problems.push('reads a positional argument ($n)');

    // ── The tables: schema-qualified, each tied to the workspace ─────
    const read = [...body.matchAll(/\b(FROM|JOIN)\s+("pm"\.)?"(\w+)"\s+([a-z])\b/g)].map((m) => ({ kw: m[1]!, schema: m[2], table: m[3]!, alias: m[4]! }));
    for (const r of read) if (!r.schema) problems.push(`reads "${r.table}" without its schema`);
    const aliases = Object.fromEntries(read.map((r) => [r.alias, r.table]));
    if (JSON.stringify(Object.entries(aliases).sort()) !== JSON.stringify(Object.entries(spec.tables).sort())) {
        problems.push(`reads ${JSON.stringify(aliases)}, not ${JSON.stringify(spec.tables)}`);
    }
    const anchor = read[0];
    if (!anchor || anchor.kw !== 'FROM') problems.push('reads no table first with FROM');
    else if (!new RegExp(`\\b${anchor.alias}\\."tenantId"\\s*=\\s*v_tenant\\b`).test(body)) problems.push(`does not filter ${anchor.alias}."tenantId" = v_tenant`);
    for (const r of read.slice(1)) {
        if (!new RegExp(`\\b${r.alias}\\."tenantId"\\s*=\\s*(v_tenant\\b|[a-z]\\."tenantId")`).test(body)) problems.push(`reads ${r.table} without tying its workspace`);
    }

    // ── Liveness and visibility ──────────────────────────────────────
    const flat = body.replace(/\s+/g, ' ');
    for (const [alias, table] of Object.entries(spec.tables)) {
        if (table === 'WorkItem' && !flat.includes(`${alias}."deletedAt" IS NULL`)) problems.push(`does not filter ${alias}."deletedAt" (the item)`);
        if (table === 'Page' && !flat.includes(`${alias}."deletedAt" IS NULL`)) problems.push(`does not filter ${alias}."deletedAt" (the page)`);
        if (table === 'Project' && !flat.includes(`${alias}."deletedAt" IS NULL AND ${alias}."archivedAt" IS NULL`)) problems.push(`does not filter ${alias}."deletedAt" and "archivedAt" (the project)`);
        if (
            table === 'PmComment' &&
            !flat.includes(`(s."commentId" IS NULL OR EXISTS (SELECT 1 FROM "pm"."PmComment" ${alias} WHERE ${alias}."id" = s."commentId" AND ${alias}."tenantId" = v_tenant AND ${alias}."deletedAt" IS NULL))`)
        ) {
            problems.push(`does not filter ${alias}."deletedAt" (the comment)`);
        }
    }
    const projectAlias = Object.entries(spec.tables).find(([, t]) => t === 'Project')?.[0];
    const itemAlias = Object.entries(spec.tables).find(([, t]) => t === 'WorkItem')?.[0];
    const pageAlias = Object.entries(spec.tables).find(([, t]) => t === 'Page')?.[0];
    const visibleColumn = itemAlias ? `${itemAlias}."projectId"` : pageAlias ? `${pageAlias}."projectId"` : `${projectAlias}."id"`;
    if (!flat.includes(`(p_all_projects IS TRUE OR ${visibleColumn} = ANY (COALESCE(p_project_ids, '{}'::text[])))`)) problems.push('does not apply project visibility');
    // A page: a workspace page, or one of a live, unarchived project in the visibility input; nothing else.
    if (
        pageAlias &&
        !flat.includes(
            `(${pageAlias}."projectId" IS NULL OR (${projectAlias}."deletedAt" IS NULL AND ${projectAlias}."archivedAt" IS NULL AND (p_all_projects IS TRUE OR ${pageAlias}."projectId" = ANY (COALESCE(p_project_ids, '{}'::text[])))))`,
        )
    ) {
        problems.push('does not keep a page to the workspace\'s tree or a live, visible project\'s');
    }
    if (spec.tables.s !== undefined && !flat.includes(`s."configName" = 'pm.pm_bg_en'`)) {
        problems.push('does not name the configuration');
    }
    // An attachment's name (A32g): only a live, listed attachment, in the walk and in the full match.
    if (spec.tables.a === 'Attachment') {
        if (flat.split(`a."deletedAt" IS NULL AND a."placement" = 'LISTED'`).length - 1 !== 2) problems.push('does not keep both the walk and the full match to live, listed attachments');
        if (flat.split('JOIN "pm"."Attachment" a ON a."id" = s."attachmentId" AND a."tenantId" = s."tenantId"').length - 1 !== 2) problems.push("does not join each vector's attachment in its workspace");
    }
    // ── The bound ────────────────────────────────────────────────────
    // Every LIMIT is either the cap on what is returned (once, the last
    // clause of the query) or, for a function with a candidate bound
    // (decision 250), the walk's literal one-past-the-bound.
    const limits = [...flat.matchAll(/\bLIMIT\s+(LEAST\(GREATEST\(COALESCE\(p_limit, 0\), 0\), \d+\)|\d+|\S+)/g)].map((m) => m[1]!);
    const caps = limits.filter((l) => l.startsWith('LEAST('));
    const capped = caps.length === 1 && new RegExp(`LIMIT ${escapeRegExp(caps[0]!)}\\s*;`).test(flat) ? /(\d+)\)$/.exec(caps[0]!) : null;
    if (!capped) problems.push('is not bounded by LIMIT LEAST(GREATEST(COALESCE(p_limit, 0), 0), <cap>)');
    else if (Number(capped[1]) !== spec.cap) problems.push(`caps at ${capped[1]}, not ${spec.cap}`);
    const others = limits.filter((l) => !l.startsWith('LEAST('));
    if (spec.candidates === undefined) {
        for (const l of others) problems.push(`has another LIMIT ${l}`);
    } else {
        const { bound: c, walkWindow, largeWorkspace, denseSample, denseMatches } = spec.candidates;
        const expected = [largeWorkspace, denseSample, walkWindow, c + 1, c + 1].map(String);
        if (JSON.stringify(others) !== JSON.stringify(expected)) problems.push(`does not walk as pinned (LIMIT ${others.join(', ') || 'none'}, not ${expected.join(', ')})`);
        const count = (needle: string) => flat.split(needle).length - 1;
        // The vectors' parent: a work item (`search_item_contents`, `search_attachment_names`) or a page (the two others).
        const page = pageAlias !== undefined && itemAlias === undefined;
        const vectors = spec.tables.s ?? 'SearchVector';
        const parent = page ? 'g' : 'w';
        const parentKey = page ? 'pageId' : 'workItemId';
        const projectJoin = page
            ? 'LEFT JOIN "pm"."Project" p ON p."id" = g."projectId" AND p."tenantId" = g."tenantId"'
            : 'JOIN "pm"."Project" p ON p."id" = w."projectId" AND p."tenantId" = w."tenantId"';
        // Every read of the vectors names the workspace and the configuration before the next read.
        const reads = flat.split(`FROM "pm"."${vectors}" s`).slice(1);
        if (reads.some((after) => !after.includes(`s."tenantId" = v_tenant AND s."configName" = 'pm.pm_bg_en'`))) {
            problems.push(`reads "${vectors}" without the workspace and the configuration`);
        }
        // The walk and the full match each carry every predicate (the full match's parent predicates in `live`).
        for (const [needle, what] of [
            [`s."lexemes" @@ websearch_to_tsquery('pm.pm_bg_en', p_query)`, 'the match'],
            [projectJoin, 'the project, joined in its workspace,'],
            [`${parent}."deletedAt" IS NULL`, page ? "the page's deletedAt" : "the item's deletedAt"],
            ['(s."commentId" IS NULL OR EXISTS (SELECT 1 FROM "pm"."PmComment" c WHERE c."id" = s."commentId" AND c."tenantId" = v_tenant AND c."deletedAt" IS NULL))', 'the comment\'s deletedAt'],
            ['p."deletedAt" IS NULL AND p."archivedAt" IS NULL', 'the project\'s liveness'],
            [`(p_all_projects IS TRUE OR ${parent}."projectId" = ANY (COALESCE(p_project_ids, '{}'::text[])))`, 'project visibility'],
            ['ORDER BY s."updatedAt" DESC, s."id" DESC LIMIT 2001'.replace('2001', String(c + 1)), 'newest first, one past the bound'],
        ] as const) {
            if (count(needle) !== 2) problems.push(`does not apply ${what} to both the walk and the full match`);
        }
        // The walk joins the parent in its workspace; the full match only the live, visible parents of the workspace.
        const parentJoin = page
            ? 'JOIN "pm"."Page" g ON g."id" = s."pageId" AND g."tenantId" = s."tenantId"'
            : 'JOIN "pm"."WorkItem" w ON w."id" = s."workItemId" AND w."tenantId" = s."tenantId"';
        if (count(parentJoin) !== 1) problems.push(`does not join the walk's ${page ? 'page' : 'item'} in its workspace`);
        const liveParents = page
            ? `FROM "pm"."Page" g LEFT JOIN "pm"."Project" p ON p."id" = g."projectId" AND p."tenantId" = g."tenantId" WHERE g."tenantId" = v_tenant AND g."deletedAt" IS NULL`
            : `FROM "pm"."WorkItem" w JOIN "pm"."Project" p ON p."id" = w."projectId" AND p."tenantId" = w."tenantId" WHERE w."tenantId" = v_tenant AND w."deletedAt" IS NULL`;
        if (!flat.includes(liveParents) || !flat.includes(`FROM matched s JOIN live l ON l."id" = s."${parentKey}"`)) {
            problems.push(`does not keep the full match to the workspace's live, visible ${page ? 'pages' : 'items'}`);
        }
        if (!flat.includes(`ORDER BY s."updatedAt" DESC, s."id" DESC LIMIT ${walkWindow}) s`)) problems.push('does not walk the newest vectors first (s."updatedAt", s."id")');
        if (!flat.includes(`count(*) >= ${largeWorkspace} AS "large"`) || !flat.includes(`count(*) >= ${denseMatches} AS "dense"`)) problems.push('does not gate the walk on the workspace\'s size and the query\'s density');
        if (!flat.includes(`WHERE (SELECT count(*) FROM recent) > ${c}`) || !flat.includes(`WHERE (SELECT count(*) FROM recent) <= ${c}`)) problems.push(`does not fall back to every match when the walk holds ${c} or fewer`);
        if (!flat.includes(`(count(*) OVER ()) > ${c} AS "bounded"`)) problems.push(`does not say when more than ${c} candidates matched ("bounded")`);
        if (!flat.includes(`WHERE r."recency" <= ${c}`)) problems.push(`ranks more than ${c} candidates`);
    }

    return problems;
}
