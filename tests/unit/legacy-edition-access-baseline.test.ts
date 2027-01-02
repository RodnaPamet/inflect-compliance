/**
 * Legacy workspaces keep exactly the access they have today (Inflect Business
 * P00, the regression test for "legacy access expands silently").
 *
 * For every page and every method of every API route on disk (by template),
 * every side door and every tenant role, what the gates decide for each legacy profile (an
 * ungrouped workspace, a workspace under a Compliance organization, an audit
 * firm's workspace) is computed and compared with the archived snapshot in
 * `docs/inflect-business/legacy-access-baseline.tsv`. The decision reads the
 * side door, the edition rule (`src/lib/edition/edition.ts`) and the gates
 * that refuse outside the audit edition; how, and what it leaves out, is in
 * `tests/helpers/module-ownership.ts`.
 *
 * Every new route or method is a new row, so a route added under a root every legacy
 * workspace already reaches (a CRM report under `reports`) cannot arrive
 * unseen. Registering the CRM and ERP modules (P01, P02) must leave every
 * existing row as it is. A pull request that adds or changes a row
 * regenerates the file and says why, row by row:
 *
 *   UPDATE_LEGACY_ACCESS_BASELINE=1 npx jest tests/unit/legacy-edition-access-baseline.test.ts
 *
 * What each role reaches inside an admitted route is held by the role suites
 * (`client-edge-allowlist`, `external-auditor-edge-allowlist`,
 * `ai-admin-edge-allowlist`, `api-permission-coverage`), and the edge, the
 * context builders and the `(app)` layout are proved to apply the edition rule
 * by `edition-route-walk.test.ts`.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import { REPO_ROOT } from '../helpers/repo-files';
import {
    ACCESS_BASELINE_PATH,
    LEGACY_PROFILES,
    baselineRowId,
    computeLegacyBaseline,
    explicitRouteDecision,
    readArchivedBaseline,
    routeId,
    routePopulation,
    routeTemplateId,
    readOwnershipMap,
    reservedProbesOffDisk,
    serializeBaseline,
    tenantRolesInSchema,
    writeArchivedBaseline,
    type Decision,
    type Module,
    type ProfileName,
    type RouteOnDisk,
} from '../helpers/module-ownership';
import type { GrantedModuleId } from '@/lib/modules/gate';

const reserved = Object.keys(readOwnershipMap().reservedRoots);
const computed = computeLegacyBaseline(reserved, tenantRolesInSchema());
const byId = new Map(computed.rows.map((r) => [r.id, r.decisions]));

function decisionsOf(id: string): Record<ProfileName, Decision> | undefined {
    return byId.get(id);
}

describe('the computed baseline', () => {
    it('covers every surface, every side door and every role, one row per route', () => {
        const kinds = new Set(computed.rows.map((r) => r.surface));
        expect([...kinds].sort()).toEqual(['api', 'door', 'flat', 'org-api', 'org-page', 'page', 'public', 'role']);
        const routeRows = computed.rows.filter((r) => r.surface !== 'door' && r.surface !== 'role');
        const probes = reservedProbesOffDisk(reserved);
        const expected = [...routePopulation(), ...probes].reduce((n, r) => n + r.methods.length, 0);
        expect(routeRows.length).toBe(expected);
        expect(routeRows.length).toBeGreaterThan(1200);
    });

    it('no two route files share a template, and every route file exports a method', () => {
        expect(computed.duplicates).toEqual([]);
        expect(computed.methodless).toEqual([]);
    });

    it('uses every decision it defines', () => {
        const seen = new Set(computed.rows.flatMap((r) => Object.values(r.decisions)));
        expect([...seen].sort()).toEqual(['ADMIT', 'N/A', 'REFUSE', 'UNGATED']);
    });
});

describe('the archived baseline', () => {
    // Regeneration is a deliberate local act; CI never rewrites the archive.
    beforeAll(() => {
        if (process.env.UPDATE_LEGACY_ACCESS_BASELINE === '1' && !process.env.CI) writeArchivedBaseline(computed.rows);
    });

    it('equals the computed one, row for row', () => {
        const archived = readArchivedBaseline();
        const diff: string[] = [];
        for (const row of computed.rows) {
            const before = archived.get(row.id);
            const now = LEGACY_PROFILES.map((p) => row.decisions[p.name]).join(',');
            if (!before) diff.push(`+ ${row.id} ${now}`);
            else {
                const was = LEGACY_PROFILES.map((p) => before[p.name]).join(',');
                if (was !== now) diff.push(`~ ${row.id} ${was} -> ${now}`);
            }
        }
        for (const id of archived.keys()) if (!byId.has(id)) diff.push(`- ${id}`);
        // A non-empty diff: either a change widened or narrowed legacy access
        // (find out why), or it is intended — regenerate with the command in
        // this file's header and explain each row in the pull request.
        expect({ file: ACCESS_BASELINE_PATH, diff }).toEqual({ file: ACCESS_BASELINE_PATH, diff: [] });
    });

    it('is byte-for-byte what the serializer writes (no hand edits, no stray rows)', () => {
        const text = fs.readFileSync(path.join(REPO_ROOT, ACCESS_BASELINE_PATH), 'utf8');
        expect(text === serializeBaseline(computed.rows)).toBe(true);
    });
});

describe('what the baseline says about the legacy profiles', () => {
    it('an ungrouped workspace and a Compliance one reach the same workspace routes', () => {
        // Both read the Compliance edition (an absent edition reads as
        // Compliance), so this holds by construction today. It is here for
        // the day an ungrouped workspace is treated differently: that change
        // must show up as rows.
        const differ = computed.rows
            .filter((r) => !r.surface.startsWith('org-') && r.decisions.ungrouped !== r.decisions.compliance)
            .map((r) => r.id);
        expect(differ).toEqual([]);
    });

    it('an audit firm reaches nothing a Compliance workspace does not, except what only the audit edition has', () => {
        // The Client's pages and API, the Client people API, the firm's
        // client team and request fields (4Ug), copying requests forward, the
        // status-bell switch, related requests, find and replace, what
        // decision 168 keeps to an audit firm's requests (notes, template
        // files, tags, the per-request bell, release dates, the Excel export),
        // the restrictions on the client and the Client role exist only in
        // the audit edition, by their own gates and writers. Anything else
        // here is an audit firm reaching more.
        const wider = computed.rows.filter((r) => r.decisions['audit-firm'] === 'ADMIT' && r.decisions.compliance !== 'ADMIT');
        const other = wider.filter(
            (r) =>
                !/^(client|admin\/client-people)(\/|$)/.test(r.key) &&
                ![
                    'org-api:tenants/[tenantId]/team GET',
                    'org-api:tenants/[tenantId]/team POST',
                    'org-api:tenants/[tenantId]/team DELETE',
                    'page:audits/datasets',
                    'page:audits/datasets/new',
                    'page:audits/datasets/[datasetId]',
                    'api:audits/datasets GET',
                    'api:audits/datasets/[datasetId] GET',
                    'api:audits/datasets/[datasetId] DELETE',
                    'api:audits/datasets/[datasetId]/rows GET',
                    'api:audits/datasets POST',
                    'api:audits/datasets/sources GET',
                    'api:audits/datasets/preview POST',
                    'api:audits/datasets/[datasetId]/refusals GET',
                    'api:audits/datasets/[datasetId]/refusals/export GET',
                    'api:audits/datasets/[datasetId]/cancel POST',
                    'api:audits/datasets/[datasetId]/remove-lines POST',
                    'api:audits/datasets/[datasetId]/summarise POST',
                    // Infleqt Audit 7a: the inventory work on that data.
                    'page:audits/inventory',
                    'api:audits/inventory/readiness GET',
                    'api:audits/inventory/items GET',
                    'api:audits/inventory/facets GET',
                    'api:audits/inventory/item GET',
                    'api:audits/inventory/ledger GET',
                    'api:audits/inventory/ledger POST',
                    // 7b: the test counts.
                    'page:audits/inventory/counts',
                    'page:audits/inventory/counts/new',
                    'page:audits/inventory/counts/[countId]',
                    'page:audits/inventory/counts/[countId]/enter',
                    'api:audits/inventory/counts GET',
                    'api:audits/inventory/counts POST',
                    'api:audits/inventory/counts/[countId] GET',
                    'api:audits/inventory/counts/[countId] PATCH',
                    'api:audits/inventory/counts/[countId]/entries POST',
                    'api:audits/inventory/counts/[countId]/lines POST',
                    'api:audits/inventory/counts/[countId]/places POST',
                    'api:audits/inventory/counts/[countId]/results GET',
                    'api:audits/inventory/counts/[countId]/decisions POST',
                    'api:audits/inventory/counts/[countId]/conclusion POST',
                    'api:audits/inventory/counts/[countId]/review POST',
                    'api:audits/inventory/counts/[countId]/evidence POST',
                    'api:audits/inventory/counts/[countId]/evidence/[attachmentId] DELETE',
                    'api:audits/inventory/counts/[countId]/export GET',
                    'api:audits/inventory/counts/[countId]/print GET',
                    'api:audits/inventory/counts/[countId]/sheet GET',
                    // Infleqt Audit 7c: the valuation.
                    'page:audits/inventory/valuation',
                    'page:audits/inventory/valuation/new',
                    'page:audits/inventory/valuation/[runId]',
                    // Infleqt Audit 7d: the ageing.
                    'page:audits/inventory/ageing',
                    'page:audits/inventory/ageing/new',
                    'page:audits/inventory/ageing/[runId]',
                    // Infleqt Audit 7e: the count on another day.
                    'page:audits/inventory/comparison',
                    'page:audits/inventory/comparison/new',
                    'page:audits/inventory/comparison/[runId]',
                    // Infleqt Audit 8a: the margin.
                    'page:audits/profitability',
                    'page:audits/profitability/new',
                    'page:audits/profitability/[runId]',
                    // Infleqt Audit 7e: the cut-off test.
                    'page:audits/inventory/cut-off',
                    'page:audits/inventory/cut-off/new',
                    'page:audits/inventory/cut-off/[testId]',
                    'api:audits/inventory/cut-off GET',
                    'api:audits/inventory/cut-off POST',
                    'api:audits/inventory/cut-off/[testId] GET',
                    'api:audits/inventory/cut-off/[testId] PATCH',
                    'api:audits/inventory/cut-off/[testId]/checks POST',
                    'api:audits/inventory/cut-off/[testId]/conclusion POST',
                    'api:audits/inventory/cut-off/[testId]/document GET',
                    'api:audits/inventory/cut-off/[testId]/documents GET',
                    'api:audits/inventory/cut-off/[testId]/review POST',
                    // Infleqt Audit 7f: a finding or a request raised from inventory exceptions.
                    'api:audits/inventory/follow-ups GET',
                    'api:audits/inventory/follow-ups POST',
                    'api:audits/inventory/runs GET',
                    'api:audits/inventory/runs POST',
                    'api:audits/inventory/runs/[runId] GET',
                    'api:audits/inventory/runs/[runId] PATCH',
                    // Infleqt Audit 8d: a margin beside an earlier year's.
                    'api:audits/inventory/runs/[runId]/compare GET',
                    'api:audits/inventory/runs/[runId]/comparable GET',
                    // Infleqt Audit 8e: a margin's profitability report.
                    'api:audits/inventory/runs/[runId]/report GET',
                    'api:audits/inventory/runs/[runId]/conclusion POST',
                    'api:audits/inventory/runs/[runId]/decisions POST',
                    'api:audits/inventory/runs/[runId]/export GET',
                    'api:audits/inventory/runs/[runId]/results GET',
                    'api:audits/inventory/runs/[runId]/review POST',
                    'api:audits/inventory/places GET',
                    'api:audits/evidence-requests/copy-forward POST',
                    'api:audits/evidence-requests/find-replace POST',
                    'api:audits/evidence-requests/find-replace/preview POST',
                    'api:audits/evidence-requests/[requestId]/related GET',
                    'api:audits/evidence-requests/[requestId]/related POST',
                    'api:audits/evidence-requests/[requestId]/related/[otherId] DELETE',
                    'api:audits/evidence-requests/[requestId]/bell GET',
                    'api:audits/evidence-requests/[requestId]/bell PUT',
                    'api:audits/evidence-requests/[requestId]/notes GET',
                    'api:audits/evidence-requests/[requestId]/notes POST',
                    'api:audits/evidence-requests/[requestId]/notes/[noteId] PATCH',
                    'api:audits/evidence-requests/[requestId]/notes/[noteId] DELETE',
                    'api:audits/evidence-requests/[requestId]/restrictions PUT',
                    'api:audits/evidence-requests/[requestId]/tags POST',
                    'api:audits/evidence-requests/[requestId]/tags/[tagId] DELETE',
                    'api:audits/evidence-requests/[requestId]/templates GET',
                    'api:audits/evidence-requests/[requestId]/templates POST',
                    'api:audits/evidence-requests/[requestId]/templates/[templateId] DELETE',
                    'api:audits/evidence-requests/[requestId]/templates/[templateId]/download GET',
                    'api:audits/evidence-requests/template-uploads GET',
                    'api:audits/evidence-requests/template-uploads POST',
                    'api:audits/evidence-requests/template-uploads/[uploadId] GET',
                    'api:audits/evidence-requests/template-uploads/[uploadId] DELETE',
                    'api:audits/evidence-requests/template-uploads/[uploadId]/complete POST',
                    'api:audits/evidence-requests/template-uploads/[uploadId]/parts POST',
                    'api:audits/evidence-requests/template-uploads/[uploadId]/parts/[partNumber] PUT',
                    'api:audits/evidence-requests/export/xlsx GET',
                    'api:audits/evidence-requests/release POST',
                    'api:audits/evidence-requests/tags GET',
                    'api:notifications/request-status-bells PUT',
                    'org-api:request-fields GET',
                    'org-api:request-fields/[slot] POST',
                    'org-api:request-fields/[slot] PUT',
                    'org-api:request-fields/values/[valueId] PATCH',
                    'role:CLIENT',
                ].includes(r.id),
        );
        expect(other.map((r) => r.id)).toEqual([]);
        expect(wider.length).toBeGreaterThan(15);
    });

    it('an ungrouped workspace has no organization console', () => {
        const orgRows = computed.rows.filter((r) => r.surface.startsWith('org-'));
        expect(orgRows.length).toBeGreaterThan(0);
        expect(orgRows.filter((r) => r.decisions.ungrouped !== 'N/A').map((r) => r.id)).toEqual([]);
    });

    it('the audit firm keeps its Client namespace, pages and API, and nobody else reaches it', () => {
        for (const id of ['page:client', 'api:client/requests GET', 'api:admin/client-people GET']) {
            expect({ id, decisions: decisionsOf(id) }).toEqual({
                id,
                decisions: { ungrouped: 'REFUSE', compliance: 'REFUSE', 'audit-firm': 'ADMIT' },
            });
        }
    });

    it('the audit firm admits only its five roles', () => {
        const admitted = computed.rows
            .filter((r) => r.surface === 'role' && r.decisions['audit-firm'] === 'ADMIT')
            .map((r) => r.key)
            .sort();
        expect(admitted).toEqual(['ADMIN', 'AUDITOR', 'CLIENT', 'EXTERNAL_AUDITOR', 'OWNER']);
    });
});

describe('the reserved CRM and ERP roots, behind the module gate (P01.1)', () => {
    // P00 archived these rows as ADMIT for Compliance and ungrouped: the
    // Compliance edition admits every tenant path, so a CRM or ERP route would
    // have reached every such workspace. The module gate is asked first, and no
    // legacy profile holds a grant, so every profile refuses them now.
    it.each(reserved)('%s: every legacy profile refuses it', (root) => {
        for (const id of [`page:${root}`, `page:${root}/[probe]`, `api:${root}/[probe] GET`, `api:${root}/[probe] POST`]) {
            expect({ id, decisions: decisionsOf(id) }).toEqual({
                id,
                decisions: { ungrouped: 'REFUSE', compliance: 'REFUSE', 'audit-firm': 'REFUSE' },
            });
        }
    });

    it('every row under a reserved root, real route or probe, refuses every legacy profile (P01.3 onward)', () => {
        // The invariant every module phase leans on: a CRM or ERP page or API
        // added later lands as rows here, and no legacy workspace reaches any
        // of them. A row that admits a legacy profile is a module route the
        // gate does not hold, whatever the pull request says about it.
        const under = computed.rows.filter((r) => !r.surface.startsWith('org-') && reserved.includes(r.key.split('/')[0]));
        expect(under.length).toBeGreaterThanOrEqual(reserved.length * 4);
        const admitting = under
            .filter((r) => LEGACY_PROFILES.some((p) => r.decisions[p.name] !== 'REFUSE'))
            .map((r) => `${r.id} ${LEGACY_PROFILES.map((p) => r.decisions[p.name]).join(',')}`);
        expect(admitting).toEqual([]);
    });

    it('the first CRM and ERP slices are on disk as their own rows (P01.3)', () => {
        for (const id of ['page:crm/accounts', 'api:crm/accounts GET', 'api:crm/access GET', 'page:erp/ledger', 'api:erp/books GET', 'api:erp/access GET']) {
            expect({ id, present: byId.has(id) }).toEqual({ id, present: true });
        }
    });
});

describe('the new workspace profiles (P02.1b, explicit module policy)', () => {
    // A workspace under an organization in EXPLICIT module mode (decision D2)
    // reaches the Platform routes and the modules it holds, and no GRC or
    // Audit route, whatever its Compliance edition admits. Decided route by
    // route, method by method, over every route on disk and the reserved
    // probes, from the ownership map (overrides first). The side doors, the
    // organization console and surfaces 5 to 9 are P02.2's; the database
    // behaviour (one-way mode, revoke keeps the mode) is
    // `tests/integration/org-module-grants.test.ts`.
    const map = readOwnershipMap();
    const population = [...routePopulation(), ...reservedProbesOffDisk(reserved)];
    const rows = population.flatMap((r) => r.methods.map((method) => ({ route: r, method })));
    // A reserved root's probe with nothing on disk under the root (PM until F1)
    // has no map entry; its root's reservation names its owner.
    const ownerOf = (r: RouteOnDisk): Module | undefined =>
        map.routeOverrides[routeTemplateId(r)]?.owner ??
        map.routes[routeId(r)]?.owner ??
        (r.rel.startsWith('(probe)') ? (map.reservedRoots as Record<string, Module>)[r.template.split('/')[0]] : undefined);
    const idOf = (r: RouteOnDisk, method: string) => baselineRowId(r.surface, r.template, method);

    function decide(held: readonly GrantedModuleId[]) {
        return rows.map(({ route, method }) => ({
            id: idOf(route, method),
            surface: route.surface,
            owner: ownerOf(route),
            // An Audit route the map carves out of a Platform root: the policy
            // lists roots, so it admits the path, and the route's own gate
            // decides (see `HELD_BY_OWN_GATE`).
            carvedOut: map.routeOverrides[routeTemplateId(route)] !== undefined && map.routes[routeId(route)]?.owner === 'PLATFORM',
            decision: explicitRouteDecision(route, held, method),
        }));
    }

    /**
     * The carved-out Audit rows the policy admits, each held by its own code
     * outside the audit edition (the map's override note says how). Every
     * other carved-out method is refused by a gate the baseline already reads.
     */
    const HELD_BY_OWN_GATE = [
        // GET answers in every workspace, reporting the switch as not available outside the audit edition.
        'api:notifications/request-status-bells GET',
    ];

    /** Every admitted row's owner is one the profile may reach, and every row it may reach on a tenant surface is admitted. */
    function expectProfile(held: readonly GrantedModuleId[]) {
        const decided = decide(held);
        const reachable = new Set<Module | undefined>(['PLATFORM', ...held]);
        const wrongly = decided
            .filter((d) => d.decision === 'ADMIT' && !reachable.has(d.owner))
            .filter((d) => !(d.carvedOut && HELD_BY_OWN_GATE.includes(d.id)))
            .map((d) => `${d.id} (${d.owner})`);
        expect(wrongly).toEqual([]);
        // The exemption is exact: each listed row is a carved-out row the policy admits.
        const exempted = decided.filter((d) => d.carvedOut && d.decision === 'ADMIT').map((d) => d.id);
        expect(exempted.sort()).toEqual([...HELD_BY_OWN_GATE].sort());
        const missing = decided
            .filter((d) => (d.surface === 'page' || d.surface === 'api') && reachable.has(d.owner) && d.decision === 'REFUSE')
            .map((d) => `${d.id} (${d.owner})`);
        expect(missing).toEqual([]);
        return decided;
    }

    it('the population it judges holds every owner', () => {
        const owners = new Set(rows.map(({ route }) => ownerOf(route)));
        for (const owner of ['PLATFORM', 'GRC', 'AUDIT', 'CRM', 'ERP', 'PM'] as const) expect(owners.has(owner)).toBe(true);
        expect(owners.has(undefined)).toBe(false);
    });

    it('an explicit workspace holding no module reaches the Platform routes and nothing else', () => {
        const decided = expectProfile([]);
        // Not vacuous: it reaches Platform pages and refuses GRC ones the legacy profiles reach.
        expect(decided.filter((d) => d.decision === 'ADMIT' && d.owner === 'PLATFORM').length).toBeGreaterThan(50);
        expect(decisionsOf('page:controls')?.compliance).toBe('ADMIT');
        expect(decided.find((d) => d.id === 'page:controls')?.decision).toBe('REFUSE');
        expect(decided.find((d) => d.id === 'page:tasks')?.decision).toBe('ADMIT');
    });

    it('revoking the last grant leaves the empty explicit profile, never the legacy one', () => {
        // The mode is stored apart from the grants, so the workspace that held
        // CRM and lost it is decided with no module, still in EXPLICIT mode.
        const before = decide(['CRM']);
        const after = decide([]);
        const changed = after.filter((d, i) => d.decision !== before[i].decision);
        expect(changed.length).toBeGreaterThan(0);
        expect(changed.every((d) => d.owner === 'CRM' && d.decision === 'REFUSE')).toBe(true);
        const legacyOnly = after.filter((d) => d.decision === 'REFUSE' && decisionsOf(d.id)?.compliance === 'ADMIT');
        expect(legacyOnly.length).toBeGreaterThan(0);
    });

    it('CRM only: reaches CRM and Platform, refuses every GRC, Audit and ERP route', () => {
        expectProfile(['CRM']);
    });

    it('ERP only: reaches ERP and Platform, refuses every GRC, Audit and CRM route', () => {
        expectProfile(['ERP']);
    });

    it('Business bundle: reaches CRM, ERP and Platform, refuses every GRC and Audit route', () => {
        expectProfile(['CRM', 'ERP']);
    });

    it('PM only: reaches PM and Platform, refuses every GRC, Audit, CRM and ERP route (owner decision 798)', () => {
        expectProfile(['PM']);
    });

    it.each([[['CRM', 'PM']], [['ERP', 'PM']], [['CRM', 'ERP', 'PM']]] as const)('PM beside %s: reaches each held module and Platform, refuses the rest (owner decision 862)', (held) => {
        expectProfile([...held]);
    });
});
