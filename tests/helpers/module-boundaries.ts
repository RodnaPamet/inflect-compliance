/**
 * Module boundaries over DATA: which Prisma models a file may touch, and which
 * foreign keys may cross a module line.
 *
 * The import rule (`local/module-boundaries`) says what a file may LOAD. This
 * says what it may READ and WRITE, which is the stronger line, because a
 * module can reach another module's rows through a shared library without
 * importing a line of its code. Both stand on the same path rule
 * (`eslint-rules/module-boundaries.js`: a `crm` / `erp` segment) and on the
 * owners in `docs/inflect-business/ownership-map.json`.
 *
 * ═══ THE RULES ═══
 *
 *   Code of a module (CRM or ERP) may touch a model owned by
 *     - its own module, or PLATFORM: read and write (the task engine's tables
 *       excepted: a module reaches them only through the task usecases, held
 *       by `tests/guardrails/module-task-engine.test.ts`);
 *     - another module that lists it in `shared` (a `modelOverrides` entry in
 *       the map): READ only. The owner holds the write authority (rule 1 of
 *       the map), so a shared module writes through the owner's usecase,
 *       which the import rule makes a reviewed grant.
 *   Legacy code (GRC, Audit, Platform) touches no CRM or ERP model.
 *   Raw SQL in module code names only its own module's or PLATFORM's tables,
 *   and raw SQL in legacy code names no CRM or ERP table.
 *
 *   A foreign key held by a CRM or ERP model points at its own module, at
 *   PLATFORM, or at a GRC or Audit model that is shared with it and does not
 *   cascade deletes into it. No legacy model holds a foreign key to a CRM or
 *   ERP model, and CRM and ERP never hold one to each other: either module
 *   runs alone, and neither may need the other's keys for its own writes.
 *
 * ═══ WHAT IT CANNOT SEE ═══
 *
 * A delegate reached by a computed name (`db[name]`), a raw query whose SQL is
 * built at run time, and a table named without quotes. The repository's raw
 * SQL quotes every table, because Prisma's names are case-sensitive.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as ts from 'typescript';
import type { GrantedModuleId } from '@/lib/modules/gate';

import {
    readOwnershipMap,
    modelsBySchemaFile,
    routeId,
    routeTemplateId,
    type Module,
    type OwnershipMap,
    type RouteOnDisk,
} from './module-ownership';
import { parseSchemaModels } from './prisma-schema-models';
import { REPO_ROOT } from './repo-files';

// CommonJS on purpose: the same scope the ESLint rule reads.
// The modules isolated by path are the granted modules (`GRANTED_MODULES`), so
// the types derive from the gate's list rather than spelling each module.
const scope = require('../../eslint-rules/module-boundaries') as {
    PATH_MODULES: readonly GrantedModuleId[];
    moduleOfPath(rel: string): GrantedModuleId | null;
    modulesOfPath(rel: string): GrantedModuleId[];
};

export const { PATH_MODULES, moduleOfPath, modulesOfPath } = scope;
export type PathModule = (typeof PATH_MODULES)[number];

export interface ModelOwnership {
    readonly owner: Module;
    readonly shared: readonly Module[];
}

/** Every model's owner and the modules it is shared with, from the map. */
export function modelOwnership(): Map<string, ModelOwnership> {
    const map = readOwnershipMap();
    const out = new Map<string, ModelOwnership>();
    for (const [file, models] of modelsBySchemaFile()) {
        for (const model of models) {
            const override = map.modelOverrides[model];
            out.set(model, {
                owner: override?.owner ?? map.schemaFiles[file],
                shared: override?.shared ?? [],
            });
        }
    }
    return out;
}

/** The map's owner of one route: its override, its root, or its reserved root. */
export function mapRouteOwner(
    map: OwnershipMap,
    route: Pick<RouteOnDisk, 'surface' | 'key' | 'template'>,
): string | undefined {
    const firstSegment = route.key.split('/')[0];
    return (
        map.routeOverrides[routeTemplateId(route)]?.owner ??
        map.routes[routeId(route)]?.owner ??
        map.reservedRoots[firstSegment]
    );
}

/** Prisma's client delegate for a model: the name with its first letter lower-cased. */
export function delegateName(model: string): string {
    return model.charAt(0).toLowerCase() + model.slice(1);
}

export const READ_METHODS = new Set([
    'findUnique', 'findUniqueOrThrow', 'findFirst', 'findFirstOrThrow', 'findMany',
    'count', 'aggregate', 'groupBy',
]);
export const WRITE_METHODS = new Set([
    'create', 'createMany', 'createManyAndReturn',
    'update', 'updateMany', 'updateManyAndReturn',
    'upsert', 'delete', 'deleteMany',
]);

export interface DataAccess {
    readonly model: string;
    readonly kind: 'read' | 'write' | 'raw';
    readonly line: number;
    /** The method, or for raw SQL the call that ran it. */
    readonly via: string;
}

export interface ScanResult {
    readonly accesses: DataAccess[];
    /** Raw SQL call sites found, whether or not they named a known table. */
    readonly rawSites: number;
}

const RAW_TAGS = new Set(['$queryRaw', '$executeRaw', 'sql']);
const RAW_CALLS = new Set(['$queryRawUnsafe', '$executeRawUnsafe', '$queryRaw', '$executeRaw']);

/** The member name an expression ends in (`a.b.c` → `c`), or null. */
function trailingName(expr: ts.Expression): string | null {
    if (ts.isPropertyAccessExpression(expr)) return expr.name.text;
    if (ts.isElementAccessExpression(expr) && ts.isStringLiteralLike(expr.argumentExpression)) {
        return expr.argumentExpression.text;
    }
    if (ts.isIdentifier(expr)) return expr.text;
    return null;
}

function receiverOf(expr: ts.Expression): ts.Expression | null {
    if (ts.isPropertyAccessExpression(expr) || ts.isElementAccessExpression(expr)) return expr.expression;
    return null;
}

/** The literal text of a template or string, holes removed. */
function literalText(node: ts.Node): string | null {
    if (ts.isNoSubstitutionTemplateLiteral(node) || ts.isStringLiteral(node)) return node.text;
    if (ts.isTemplateExpression(node)) {
        return [node.head.text, ...node.templateSpans.map((s) => s.literal.text)].join(' ');
    }
    return null;
}

/**
 * Every Prisma delegate call on a known model, and every quoted table name in
 * raw SQL, in one source text. Comments are never read: this walks the syntax
 * tree.
 */
export function scanDataAccess(
    text: string,
    fileName: string,
    delegates: ReadonlyMap<string, string>,
    tables: ReadonlyMap<string, string>,
): ScanResult {
    const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, false, fileName.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const accesses: DataAccess[] = [];
    let rawSites = 0;
    const lineOf = (n: ts.Node) => source.getLineAndCharacterOfPosition(n.getStart(source)).line + 1;

    const recordRaw = (sql: string | null, via: string, at: ts.Node) => {
        rawSites += 1;
        if (sql === null) return;
        for (const m of sql.matchAll(/"([A-Za-z_][A-Za-z0-9_]*)"/g)) {
            const model = tables.get(m[1]);
            if (model !== undefined) accesses.push({ model, kind: 'raw', line: lineOf(at), via });
        }
    };

    const visit = (node: ts.Node): void => {
        if (ts.isTaggedTemplateExpression(node)) {
            const tag = trailingName(node.tag);
            if (tag !== null && RAW_TAGS.has(tag)) recordRaw(literalText(node.template), tag, node);
        } else if (ts.isCallExpression(node)) {
            const method = trailingName(node.expression);
            const receiver = receiverOf(node.expression);
            if (method !== null && receiver !== null) {
                if (RAW_CALLS.has(method) && node.arguments.length > 0) {
                    recordRaw(literalText(node.arguments[0]), method, node);
                } else if (READ_METHODS.has(method) || WRITE_METHODS.has(method)) {
                    const delegate = trailingName(receiver);
                    const model = delegate === null ? undefined : delegates.get(delegate);
                    if (model !== undefined && receiverOf(receiver) !== null) {
                        accesses.push({ model, kind: READ_METHODS.has(method) ? 'read' : 'write', line: lineOf(node), via: method });
                    }
                }
            }
        }
        ts.forEachChild(node, visit);
    };
    visit(source);
    return { accesses, rawSites };
}

/** A legacy file granted access to a CRM or ERP model, with its reason. */
export interface LegacyDataGrant {
    readonly file: string;
    readonly model: string;
    readonly reason: string;
}

/** Why one access breaks the rules, or null when it is allowed. */
export function judgeAccess(
    fileModule: PathModule | null,
    access: DataAccess,
    ownership: ReadonlyMap<string, ModelOwnership>,
    file: string,
    legacyGrants: readonly LegacyDataGrant[] = [],
): string | null {
    const own = ownership.get(access.model);
    if (own === undefined) return `${access.model}: no owner in the map`;
    const where = `${file}:${access.line} ${access.via} ${access.model}`;
    const ownerIsPathModule = (PATH_MODULES as readonly string[]).includes(own.owner);

    if (fileModule === null) {
        if (!ownerIsPathModule) return null;
        if (legacyGrants.some((g) => g.file === file && g.model === access.model)) return null;
        return `${where}: legacy code touches ${own.owner}'s model; reach it through ${own.owner}'s contract`;
    }
    if (own.owner === fileModule || own.owner === 'PLATFORM') return null;
    if (access.kind === 'read' && own.shared.includes(fileModule)) return null;
    if (own.shared.includes(fileModule)) {
        return `${where}: ${fileModule} may read ${own.owner}'s shared model but not ${access.kind === 'raw' ? 'run raw SQL on' : 'write'} it; write through ${own.owner}'s usecase`;
    }
    return `${where}: ${fileModule} code touches ${own.owner}'s model, which is not shared with ${fileModule}`;
}

/** The delegate and table lookups for every model in the schema. */
export function schemaLookups(): { delegates: Map<string, string>; tables: Map<string, string> } {
    const delegates = new Map<string, string>();
    const tables = new Map<string, string>();
    for (const model of parseSchemaModels()) {
        delegates.set(delegateName(model.name), model.name);
        tables.set(model.tableName, model.name);
    }
    return { delegates, tables };
}

export function readRepoFile(rel: string): string {
    return fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
}

// ─── Foreign keys ───────────────────────────────────────────────────

export interface RelationInput {
    readonly name: string;
    readonly relations: readonly { field: string; target: string; onDelete: string | null }[];
}

/** A foreign key allowed across a module line by decision, keyed `Model.field`. */
export type RelationGrants = Readonly<Record<string, string>>;

/** Every foreign key that crosses a module line against the rules. */
export function judgeRelations(
    models: readonly RelationInput[],
    ownership: ReadonlyMap<string, ModelOwnership>,
    grants: RelationGrants = {},
): string[] {
    const problems: string[] = [];
    const isPathModule = (m: Module) => (PATH_MODULES as readonly string[]).includes(m);
    for (const model of models) {
        const holder = ownership.get(model.name);
        if (holder === undefined) {
            problems.push(`${model.name}: no owner in the map`);
            continue;
        }
        for (const rel of model.relations) {
            const key = `${model.name}.${rel.field}`;
            if (grants[key] !== undefined) continue;
            const target = ownership.get(rel.target);
            if (target === undefined) {
                problems.push(`${key} → ${rel.target}: no owner in the map`);
                continue;
            }
            const desc = `${key} (${holder.owner}) → ${rel.target} (${target.owner})`;
            if (target.owner === holder.owner) continue;
            if (!isPathModule(holder.owner)) {
                if (isPathModule(target.owner)) problems.push(`${desc}: legacy models hold no foreign key into ${target.owner}`);
                continue;
            }
            if (target.owner === 'PLATFORM') continue;
            if (isPathModule(target.owner)) {
                problems.push(`${desc}: CRM and ERP hold no foreign key to each other; carry a contract reference instead`);
                continue;
            }
            if (!target.shared.includes(holder.owner)) {
                problems.push(`${desc}: ${rel.target} is not shared with ${holder.owner} in the map`);
                continue;
            }
            if (rel.onDelete === 'Cascade') {
                problems.push(`${desc}: a ${target.owner} deletion would cascade into ${holder.owner}'s rows`);
            }
        }
    }
    return problems;
}
