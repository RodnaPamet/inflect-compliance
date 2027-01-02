/**
 * Every resource has one owning module (Inflect Business P00).
 *
 * `docs/inflect-business/ownership-map.json` assigns each route root, side
 * door, tenant role, background job and Prisma model to one of PLATFORM, GRC,
 * AUDIT, CRM or ERP; a route that differs from its root is a `routeOverrides`
 * entry, by template. This file holds that map equal to the checkout in both
 * directions: a resource added without an owner fails, and an entry whose
 * resource is gone fails. The rules for choosing an owner are in
 * `docs/inflect-business/ownership-map.md`.
 *
 * CRM and ERP own the routes under their RESERVED roots (`crm`, `erp`) and
 * nothing else yet. Since P01 every such route sits behind the module gate: no
 * legacy workspace reaches it, whatever its edition (the Compliance edition
 * admits every tenant path, which is why the gate is asked first;
 * `legacy-edition-access-baseline.test.ts` records each row).
 */
import {
    AUDIT_EDITION_ADMIN_API_ROOTS,
    AUDIT_EDITION_ADMIN_PAGE_ROOTS,
    AUDIT_EDITION_API_ROOTS,
    AUDIT_EDITION_FLAT_API_ROOTS,
    AUDIT_EDITION_PAGE_ROOTS,
    EDITION_SIDE_DOORS,
} from '@/lib/edition/edition';
import { JOB_DEFAULTS } from '@/app-layer/jobs/types';
import { GRANTED_MODULE_MANIFESTS } from '@/lib/modules/registry';
import { moduleOfAdminSection } from '@/lib/modules/gate';

import {
    AUDIT_EDITION_ONLY_GATES,
    AUDIT_EDITION_ONLY_ROLES,
    EDITION_READERS,
    LEGACY_PROFILES,
    auditOnlyGatesOf,
    bodyOf,
    editionReaders,
    nonCanonicalSpecialFiles,
    routeTemplateId,
    MODULES,
    modelsBySchemaFile,
    readOwnershipMap,
    routeDecision,
    routeId,
    routePopulation,
    tenantRolesInSchema,
    type Module,
    type OwnedEntry,
} from '../helpers/module-ownership';

const map = readOwnershipMap();
const population = routePopulation();
const routeIds = [...new Set(population.map(routeId))].sort();
const auditFirm = LEGACY_PROFILES.find((p) => p.name === 'audit-firm')!;

/** The owner of one route: its `routeOverrides` entry, else its root's. */
function ownerOf(route: (typeof population)[number]): OwnedEntry | undefined {
    return map.routeOverrides[routeTemplateId(route)] ?? map.routes[routeId(route)];
}

function sortedKeys(o: Readonly<Record<string, unknown>>): string[] {
    return Object.keys(o).sort();
}

/** Every entry of every section, with where it came from. */
function allEntries(): Array<[string, OwnedEntry]> {
    return [
        ...Object.entries(map.routes).map(([k, v]) => [`routes.${k}`, v] as [string, OwnedEntry]),
        ...Object.entries(map.routeOverrides).map(([k, v]) => [`routeOverrides.${k}`, v] as [string, OwnedEntry]),
        ...Object.entries(map.sideDoors).map(([k, v]) => [`sideDoors.${k}`, v] as [string, OwnedEntry]),
        ...Object.entries(map.roles).map(([k, v]) => [`roles.${k}`, v] as [string, OwnedEntry]),
        ...Object.entries(map.jobs).map(([k, v]) => [`jobs.${k}`, v] as [string, OwnedEntry]),
        ...Object.entries(map.modelOverrides).map(([k, v]) => [`modelOverrides.${k}`, v] as [string, OwnedEntry]),
    ];
}

describe('the population is real', () => {
    it('reads hundreds of routes and every surface (an empty read would pass everything below)', () => {
        expect(population.length).toBeGreaterThan(900);
        const surfaces = new Set(population.map((r) => r.surface));
        expect([...surfaces].sort()).toEqual(['api', 'flat', 'org-api', 'org-page', 'page', 'public']);
        expect(routeIds.length).toBeGreaterThan(200);
    });
});

describe('every resource on disk has exactly one entry, and every entry names one', () => {
    it('route roots', () => {
        expect(sortedKeys(map.routes)).toEqual(routeIds);
    });

    it('route overrides name a route on disk by template, and each differs from its root', () => {
        const byTemplate = new Map(population.map((r) => [routeTemplateId(r), r]));
        const problems: string[] = [];
        for (const [id, entry] of Object.entries(map.routeOverrides)) {
            const route = byTemplate.get(id);
            if (!route) problems.push(`${id}: no such route`);
            else if (map.routes[routeId(route)]?.owner === entry.owner && entry.note === undefined) {
                problems.push(`${id}: owner equals its root's and carries no note`);
            }
        }
        expect(problems).toEqual([]);
    });

    it('side doors', () => {
        expect(sortedKeys(map.sideDoors)).toEqual([...EDITION_SIDE_DOORS].sort());
    });

    it('tenant roles (the Prisma `Role` enum)', () => {
        const roles = tenantRolesInSchema();
        expect(roles.length).toBeGreaterThanOrEqual(8);
        expect(sortedKeys(map.roles)).toEqual([...roles].sort());
    });

    it('background jobs (`JOB_DEFAULTS`)', () => {
        const jobs = Object.keys(JOB_DEFAULTS).sort();
        expect(jobs.length).toBeGreaterThan(50);
        expect(sortedKeys(map.jobs)).toEqual(jobs);
    });

    it('schema files: every file is listed, and every listed file exists', () => {
        const files = [...modelsBySchemaFile().keys()].sort();
        expect(files.length).toBeGreaterThan(20);
        expect(sortedKeys(map.schemaFiles)).toEqual(files);
    });

    it('model overrides name existing models, and each differs from its file\'s default', () => {
        const fileOf = new Map<string, string>();
        for (const [file, models] of modelsBySchemaFile()) for (const m of models) fileOf.set(m, file);
        expect(fileOf.size).toBeGreaterThan(250);
        const problems: string[] = [];
        for (const [model, entry] of Object.entries(map.modelOverrides)) {
            const file = fileOf.get(model);
            if (file === undefined) problems.push(`${model}: no such model`);
            else if (map.schemaFiles[file] === entry.owner && entry.note === undefined) {
                problems.push(`${model}: owner equals ${file}'s default and carries no note`);
            }
        }
        expect(problems).toEqual([]);
    });
});

describe('owners', () => {
    it('the modules are the five, in order', () => {
        expect(map.modules).toEqual([...MODULES]);
    });

    it('every owner and every shared module is one of them, and nobody shares with itself', () => {
        const problems: string[] = [];
        const valid = new Set<string>(MODULES);
        for (const [where, entry] of allEntries()) {
            if (!valid.has(entry.owner)) problems.push(`${where}: owner ${entry.owner}`);
            for (const s of entry.shared ?? []) {
                if (!valid.has(s)) problems.push(`${where}: shared ${s}`);
                if (s === entry.owner) problems.push(`${where}: shares with its own owner`);
            }
        }
        for (const [file, owner] of Object.entries(map.schemaFiles)) {
            if (!valid.has(owner)) problems.push(`schemaFiles.${file}: owner ${owner}`);
        }
        expect(problems).toEqual([]);
    });

    it('a route with a method only the audit edition admits is AUDIT\'s, and every AUDIT route has one (rule 3)', () => {
        for (const role of Object.keys(AUDIT_EDITION_ONLY_ROLES)) expect({ role, owner: map.roles[role]?.owner }).toEqual({ role, owner: 'AUDIT' });
        const gated = population.filter((r) => r.methods.some((m) => auditOnlyGatesOf(r, m).length > 0));
        expect(gated.length).toBeGreaterThan(10);
        expect(gated.filter((r) => ownerOf(r)?.owner !== 'AUDIT').map((r) => r.rel)).toEqual([]);
        // Every gate reaches at least one route: a gate that reaches none
        // would read as protection while gating nothing. One declared
        // routeless reaches none, and loses the word when a route calls it.
        const reached = new Set(gated.flatMap((r) => r.methods.flatMap((m) => auditOnlyGatesOf(r, m))));
        expect([...reached].sort()).toEqual(AUDIT_EDITION_ONLY_GATES.filter((g) => !g.routeless).map((g) => g.name).sort());
        expect(map.modelOverrides.AuditEvidenceRequestClientItem?.owner).toBe('AUDIT');
        // The converse: an AUDIT route with no method a Compliance workspace
        // is refused would be a GRC or Platform route mislabelled.
        const compliance = LEGACY_PROFILES.find((p) => p.name === 'compliance')!;
        const ungatedAudit = population
            .filter((r) => ownerOf(r)?.owner === 'AUDIT')
            .filter((r) => !r.methods.some((m) => routeDecision(r, compliance, m) === 'REFUSE'))
            .map((r) => r.rel);
        expect(ungatedAudit).toEqual([]);
    });

    it('CRM, ERP and PM own only the routes under their reserved roots, and share nothing', () => {
        const business = new Set<Module>(['CRM', 'ERP', 'PM']);
        const touching = allEntries()
            .filter(([, e]) => business.has(e.owner) || (e.shared ?? []).some((s) => business.has(s)))
            .map(([where]) => where);
        const files = Object.entries(map.schemaFiles)
            .filter(([, owner]) => business.has(owner))
            .map(([file]) => `schemaFiles.${file}`);
        // P01 adds pages and API routes only (P01.4 the organization pages);
        // P03.1a gives CRM its schema file; P03.1b its public intake endpoint,
        // the one CRM route outside the reserved root, because it is reached
        // with no session and no workspace in the address. P04.1 gives CRM its
        // first job, the consumer of its deal-stage events. No role or side
        // door belongs to a module yet. P04.2b gives CRM its section of the
        // one admin console (U24), behind the module gate like its root, and
        // P04.2c the page of that section. P08.2 adds the mailbox read and
        // the reply sender, and P08.3d the page a customer's booking link
        // opens at, beside the link's public route. P09.2a2 adds campaign
        // dispatch and the opt-out push; P09.3a the sink's event reader; P10.1a
        // the orders' schema file; P11.3a the automation schema file and the
        // idle-deal sweep; P11.3b the organization's rule-template API; P14.1a ERP's
        // master-records schema file and its read of Vendor (suppliers link to
        // the one vendor register); P22.1 the employment schema file and its
        // read of Employee; P27 its first two jobs. PM (Islestone, P2)
        // reserves its root and owns nothing yet; F1 adds its first page and
        // API route, A1 its first schema file (the work core), A2d its first
        // jobs (the purge and the sort-key rebalance), A4a its section of the
        // admin console (decision 822), A5a its second schema file (custom
        // fields and saved views), A6a its third (cycles and the transition
        // record), A6b its cycle rollover job, A7d its repeats job, A8 its
        // fifth schema file (intake) and its intake jobs, A9b its public form
        // pages, A9c its inbound email webhook and fetch job, A12c its due
        // reminders. A later phase that adds one widens this list in the same diff.
        expect([...touching, ...files].sort()).toEqual([
            'jobs.crm-automation-sweep',
            'jobs.crm-campaign-dispatch',
            'jobs.crm-channel-sync',
            'jobs.crm-deal-stage-changed',
            'jobs.crm-invoice-issued',
            'jobs.crm-mail-reply-send',
            'jobs.crm-marketing-optout-push',
            'jobs.crm-marketing-sink-events',
            'jobs.erp-authority-check',
            'jobs.erp-crm-request-answer',
            'jobs.erp-unconfirmed-effect-watch',
            'jobs.pm-access-cleanup',
            'jobs.pm-api-idempotency-purge',
            'jobs.pm-attachment-purge',
            'jobs.pm-automation-date-sweep',
            'jobs.pm-automation-event-dispatch',
            'jobs.pm-automation-execution-run',
            'jobs.pm-automation-purge',
            'jobs.pm-automation-rule-chain-dispatch',
            'jobs.pm-automation-sweep',
            'jobs.pm-calendar-sync-connection',
            'jobs.pm-calendar-sync-dispatch',
            'jobs.pm-calendar-teardown',
            'jobs.pm-chat-channel-post',
            'jobs.pm-chat-event',
            'jobs.pm-chat-preview',
            'jobs.pm-chat-teardown',
            'jobs.pm-checklist-record-pdf',
            'jobs.pm-checklist-record-send',
            'jobs.pm-comment-email-fetch',
            'jobs.pm-comment-email-purge',
            'jobs.pm-comment-email-sweep',
            'jobs.pm-cycle-rollover',
            'jobs.pm-delegate-session-sweep',
            'jobs.pm-electrical-pack-pdf',
            'jobs.pm-file-check',
            'jobs.pm-file-recheck',
            'jobs.pm-file-sweep',
            'jobs.pm-file-thumbnail',
            'jobs.pm-goal-purge',
            'jobs.pm-import-dry-run',
            'jobs.pm-import-source-expiry',
            'jobs.pm-import-staged-purge',
            'jobs.pm-import-undo',
            'jobs.pm-import-watchdog',
            'jobs.pm-import-write',
            'jobs.pm-intake-email-fetch',
            'jobs.pm-intake-purge',
            'jobs.pm-intake-snooze-wake',
            'jobs.pm-knowledge-index',
            'jobs.pm-knowledge-upkeep',
            'jobs.pm-notification-digest',
            'jobs.pm-notification-purge',
            'jobs.pm-page-purge',
            'jobs.pm-page-sortkey-rebalance',
            'jobs.pm-page-version-compaction',
            'jobs.pm-search-index-rebuild',
            'jobs.pm-status-report-draft',
            'jobs.pm-status-report-send',
            'jobs.pm-timesheet-reminder',
            'jobs.pm-webhook-delivery',
            'jobs.pm-webhook-purge',
            'jobs.pm-webhook-upkeep',
            'jobs.pm-work-item-due',
            'jobs.pm-work-item-purge',
            'jobs.pm-work-item-recurrence',
            'jobs.pm-work-item-sortkey-rebalance',
            'jobs.pm-workspace-export',
            'modelOverrides.Employee',
            'modelOverrides.Vendor',
            // The guest of a project: confined to the module's own pages (8.4f).
            'roles.PROJECT_GUEST',
            'routes.api:admin/crm',
            'routes.api:admin/erp',
            'routes.api:crm',
            'routes.api:erp',
            'routes.api:pm',
            'routes.flat:crm-booking',
            'routes.flat:crm-intake',
            'routes.flat:crm-quote-document',
            'routes.flat:pm-chat',
            'routes.flat:pm-email',
            'routes.flat:pm-intake',
            'routes.flat:pm-share',
            'routes.org-api:crm',
            'routes.org-page:crm',
            'routes.org-page:erp',
            'routes.org-page:pm',
            'routes.page:admin/crm',
            'routes.page:admin/erp',
            'routes.page:admin/pm',
            'routes.page:crm',
            'routes.page:erp',
            'routes.page:pm',
            'routes.public:crm-booking',
            'routes.public:pm-forms',
            'routes.public:pm-share',
            'schemaFiles.crm-automation.prisma',
            'schemaFiles.crm-channels.prisma',
            'schemaFiles.crm-marketing.prisma',
            'schemaFiles.crm-orders.prisma',
            'schemaFiles.crm.prisma',
            'schemaFiles.erp-assets.prisma',
            'schemaFiles.erp-bank.prisma',
            'schemaFiles.erp-checks.prisma',
            'schemaFiles.erp-close.prisma',
            'schemaFiles.erp-costing.prisma',
            'schemaFiles.erp-cutover.prisma',
            'schemaFiles.erp-declarations.prisma',
            'schemaFiles.erp-documents.prisma',
            'schemaFiles.erp-filing.prisma',
            'schemaFiles.erp-hr.prisma',
            'schemaFiles.erp-inventory.prisma',
            'schemaFiles.erp-ledger.prisma',
            'schemaFiles.erp-payroll.prisma',
            'schemaFiles.erp-purchasing.prisma',
            'schemaFiles.erp-sales.prisma',
            'schemaFiles.erp-statements.prisma',
            'schemaFiles.erp-stock.prisma',
            'schemaFiles.erp-tax.prisma',
            'schemaFiles.erp-treasury.prisma',
            'schemaFiles.erp-year-end.prisma',
            'schemaFiles.erp.prisma',
            'schemaFiles.pm-agents.prisma',
            'schemaFiles.pm-analytics.prisma',
            'schemaFiles.pm-api.prisma',
            'schemaFiles.pm-automation.prisma',
            'schemaFiles.pm-calendar-sync.prisma',
            'schemaFiles.pm-chat.prisma',
            'schemaFiles.pm-checklists.prisma',
            'schemaFiles.pm-comment-email.prisma',
            'schemaFiles.pm-cycles.prisma',
            'schemaFiles.pm-electrical.prisma',
            'schemaFiles.pm-export.prisma',
            'schemaFiles.pm-fields.prisma',
            'schemaFiles.pm-files.prisma',
            'schemaFiles.pm-goals.prisma',
            'schemaFiles.pm-guests.prisma',
            'schemaFiles.pm-imports.prisma',
            'schemaFiles.pm-intake.prisma',
            'schemaFiles.pm-knowledge.prisma',
            'schemaFiles.pm-notifications.prisma',
            'schemaFiles.pm-pages.prisma',
            'schemaFiles.pm-planning.prisma',
            'schemaFiles.pm-public-links.prisma',
            'schemaFiles.pm-reviews.prisma',
            'schemaFiles.pm-scheduling.prisma',
            'schemaFiles.pm-status-reports.prisma',
            'schemaFiles.pm-time.prisma',
            'schemaFiles.pm-webhooks.prisma',
            'schemaFiles.pm-work.prisma',
            'schemaFiles.pm-workload.prisma',
        ]);
        expect(map.reservedRoots).toEqual({ crm: 'CRM', erp: 'ERP', pm: 'PM' });
        for (const [root, owner] of Object.entries(map.reservedRoots)) {
            for (const surface of ['page', 'api']) {
                const entry = map.routes[`${surface}:${root}`];
                // A root with nothing on disk under it has no entry (the map names
                // only what exists): PM until F1. Its manifest says the same.
                if (entry === undefined && owner === 'PM') {
                    expect(GRANTED_MODULE_MANIFESTS.PM[surface === 'page' ? 'pages' : 'apis']).toEqual([]);
                    continue;
                }
                expect({ root, surface, owner: entry?.owner, shared: entry?.shared }).toEqual({ root, surface, owner, shared: undefined });
            }
        }
    });
});

describe('the reserved roots are their modules\' and sit behind the module gate (P01)', () => {
    it('every route under a reserved root is its module\'s, and no override moves one', () => {
        const reserved = map.reservedRoots as Readonly<Record<string, Module>>;
        const under = population.filter((r) => r.key.split('/')[0] in reserved);
        expect(under.length).toBeGreaterThanOrEqual(6);
        const wrong = under
            .filter((r) => ownerOf(r)?.owner !== reserved[r.key.split('/')[0]])
            .map((r) => `${r.rel}: ${ownerOf(r)?.owner}`);
        expect(wrong).toEqual([]);
    });

    it('a module\'s admin console section is its module\'s, and no legacy profile reaches it (U24, P04.2b)', () => {
        const sections = population.filter(
            (r) => (r.surface === 'page' || r.surface === 'api') && r.key.startsWith('admin/') && moduleOfAdminSection(r.key.split('/')[1]) !== null,
        );
        expect(sections.length).toBeGreaterThanOrEqual(1);
        const wrong = sections
            .filter((r) => ownerOf(r)?.owner !== moduleOfAdminSection(r.key.split('/')[1]))
            .map((r) => `${r.rel}: ${ownerOf(r)?.owner}`);
        expect(wrong).toEqual([]);
        const reached = sections.flatMap((r) =>
            r.methods.flatMap((m) => LEGACY_PROFILES.filter((p) => routeDecision(r, p, m) !== 'REFUSE').map((p) => `${r.rel} ${m} ${p.name}`)),
        );
        expect(reached).toEqual([]);
    });

    it('no legacy profile reaches any method of a route under a reserved root', () => {
        const reserved = Object.keys(map.reservedRoots);
        const reached = population
            .filter((r) => reserved.includes(r.key.split('/')[0]))
            // N/A: a workspace with no organization has no organization console.
            .flatMap((r) => r.methods.flatMap((m) => LEGACY_PROFILES.filter((p) => !['REFUSE', 'N/A'].includes(routeDecision(r, p, m))).map((p) => `${r.rel} ${m} ${p.name}`)));
        expect(reached).toEqual([]);
    });

    it('the organization console holds a reserved root only as its module\'s registered pages and APIs (P01.4, P11.3b)', () => {
        // The module gate holds workspace paths and, since P01.4, each
        // module's organization pages and, since P11.3b, its organization
        // APIs (judged by the organization's own answer). A route its
        // manifest does not name sits outside it.
        const reserved = map.reservedRoots as Readonly<Record<string, Module>>;
        const under = population.filter((r) => r.surface.startsWith('org-') && r.key.split('/')[0] in reserved);
        const pages = Object.values(GRANTED_MODULE_MANIFESTS).flatMap((m) => m.orgPages);
        const apis = Object.values(GRANTED_MODULE_MANIFESTS).flatMap((m) => m.orgApis);
        expect(under.filter((r) => r.surface === 'org-page').map((r) => r.template).sort()).toEqual([...pages].sort());
        expect([...new Set(under.filter((r) => r.surface === 'org-api').map((r) => r.template))].sort()).toEqual([...apis].sort());
    });

    it('no edition allowlist names a reserved root', () => {
        const reserved = Object.keys(map.reservedRoots);
        const lists = [
            ...AUDIT_EDITION_PAGE_ROOTS,
            ...AUDIT_EDITION_ADMIN_PAGE_ROOTS,
            ...AUDIT_EDITION_API_ROOTS,
            ...AUDIT_EDITION_ADMIN_API_ROOTS,
            ...AUDIT_EDITION_FLAT_API_ROOTS,
        ];
        expect(lists.filter((r) => reserved.includes(r))).toEqual([]);
    });
});

describe('the audit-edition-only gates the baseline reads are real', () => {
    // The baseline reads these as REFUSE outside the audit edition. Each
    // refusal (the comparison and the throw it guards) is held here inside
    // the function that makes it, and every entry is held to call it, so
    // moving, deleting or bypassing one fails this file. What it does at run
    // time is the usecase's own suite.
    it.each(AUDIT_EDITION_ONLY_GATES.map((g) => [g.name, g.inFunction, g.refusedIn, g.refusal] as const))(
        '%s: %s in %s refuses outside the audit edition',
        (_name, fn, file, refusal) => {
            expect({ fn, holds: refusal.test(bodyOf(file, fn)) }).toEqual({ fn, holds: true });
        },
    );

    it.each(AUDIT_EDITION_ONLY_GATES.flatMap((g) => g.entries.map((entry) => [g.name, entry, g.refusedIn, g.call] as const)))(
        '%s: %s in %s passes through the refusal',
        (_name, entry, file, call) => {
            expect({ entry, calls: bodyOf(file, entry).includes(call) }).toEqual({ entry, calls: true });
        },
    );

    it.each(
        Object.entries(AUDIT_EDITION_ONLY_ROLES).flatMap(([role, writers]) =>
            writers.map((w) => [role, w.inFunction, w.refusedIn, w.refusal] as const),
        ),
    )('%s: its writer %s in %s refuses outside the audit edition', (_role, fn, file, refusal) => {
        expect({ fn, holds: refusal.test(bodyOf(file, fn)) }).toEqual({ fn, holds: true });
    });

    it('every file that reads the edition is classified', () => {
        const onDisk = editionReaders();
        expect(onDisk.length).toBeGreaterThan(60);
        expect(Object.keys(EDITION_READERS).sort()).toEqual(onDisk);
    });

    it('the GATE files are exactly the files the gates name', () => {
        const gates = Object.entries(EDITION_READERS)
            .filter(([, c]) => c.kind === 'GATE')
            .map(([file]) => file)
            .sort();
        expect(gates).toEqual([...new Set(AUDIT_EDITION_ONLY_GATES.map((g) => g.refusedIn))].sort());
    });

    it('every page, route, layout and load file uses its canonical extension', () => {
        // The side-door table and the layout reads name `route.ts`,
        // `page.tsx`, `layout.tsx` and `load.ts`; a `route.js` under a door
        // would otherwise be read as no door.
        expect(nonCanonicalSpecialFiles()).toEqual([]);
    });
});

describe('the map agrees with what the audit edition admits', () => {
    // An audit firm reaching a GRC-only root, or an AUDIT root an audit firm
    // cannot reach, means the owner or the share is wrong (or the edition is).
    it('a root the audit edition admits is owned by AUDIT or PLATFORM, or shared with AUDIT', () => {
        const wrong: string[] = [];
        for (const route of population) {
            const id = routeId(route);
            const entry = ownerOf(route);
            if (!entry || routeDecision(route, auditFirm) !== 'ADMIT') continue;
            if (route.surface === 'public' || (route.surface === 'flat' && entry.owner !== 'GRC')) continue;
            const reachesAudit = entry.owner === 'AUDIT' || entry.owner === 'PLATFORM' || (entry.shared ?? []).includes('AUDIT');
            if (!reachesAudit) wrong.push(id);
        }
        expect([...new Set(wrong)].sort()).toEqual([]);
    });

    it('a root owned by or shared with AUDIT is admitted by the audit edition (or not gated by it)', () => {
        const wrong: string[] = [];
        for (const route of population) {
            const id = routeId(route);
            const entry = ownerOf(route);
            if (!entry) continue;
            const audit = entry.owner === 'AUDIT' || (entry.shared ?? []).includes('AUDIT');
            const decision = routeDecision(route, auditFirm);
            if (audit && decision !== 'ADMIT' && decision !== 'UNGATED') wrong.push(id);
        }
        expect([...new Set(wrong)].sort()).toEqual([]);
    });
});
