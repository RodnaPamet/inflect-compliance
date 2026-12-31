/**
 * The audit's fixture SETUP step (`--create-records`): before anything is
 * measured, create through the product's own API the records the seed lacks,
 * and mint the tokens the public pages are opened with, so every detail page
 * has something to show.
 *
 * It WRITES to the app's database, as the seeded tenant owner and org owner,
 * through the same routes a person would use — never raw SQL, so every record
 * passes the usecase's invariants (an agent has an accountable owner, a peer a
 * vendor and a signing key, a share link a frozen pack). It is opt-in and meant
 * for a throwaway audit database, never a shared one.
 *
 * IDEMPOTENT. A record is created only when the database holds none of its
 * kind (`exists`), so a second run adds no record. A TOKEN is different: the
 * product stores only its hash, so no run can read back a token an earlier run
 * minted, and each run mints one. Each mint is bounded: the invites are upserts
 * on a fixed address (the token rotates, no row is added), the vendor
 * assessment is resent rather than sent again, and the share link expires.
 *
 * FAIL CLOSED. A fixture that fails is recorded with its reason
 * (`SetupOutcome.failed`) and never thrown or skipped silently: `resolve.ts`
 * reports every route that needed it as "setup failed: <why>", and the summary
 * lists the failure. A route that renders nothing is never counted as clean.
 */
import { generateKeyPairSync } from 'node:crypto';
import type { APIRequestContext } from '@playwright/test';
import { LIBRARY_V1_PROCEDURE_IDS } from '@/lib/agentic/audit-procedure-library';
import { STATUS_REPORT_SECTIONS } from '@/lib/pm/status/report-types';
import type { ResolveContext } from './resolve';
import { CLIENT_TENANT_SLUG, PM_TENANT_SLUG } from './routes';
import { CLIENT_FIRM_USER, PM_OWNER_USER } from './users';

/** The tokens minted this run, raw. Only their hashes are stored. */
export interface MintedTokens {
    auditShare?: string;
    tenantInvite?: string;
    orgInvite?: string;
    vendorAssessment?: { assessmentId: string; token: string };
    pmPublicLink?: string;
}

export interface SetupOutcome {
    /** Fixtures whose record this run created. */
    created: string[];
    /** Fixtures whose token this run minted. */
    minted: string[];
    /** Fixture → why it failed. */
    failed: Map<string, string>;
    tokens: MintedTokens;
}

/** The product's API, as the signed-in person. Each call throws on a non-2xx answer. */
export interface FixtureApi {
    get: <T = unknown>(path: string) => Promise<T>;
    post: <T = { id: string }>(path: string, data?: unknown) => Promise<T>;
    put: <T = unknown>(path: string, data: unknown) => Promise<T>;
    /** The request's body is `text` itself, as a file is sent. */
    postText: <T = { id: string }>(path: string, text: string) => Promise<T>;
}

/**
 * Sessions other than the owners', for a fixture that must act as somebody
 * else: register an account (anonymously) and act as it once it exists.
 */
export interface FixtureSessions {
    /** The product's API with no session, as a stranger reaches it. */
    anonymous: FixtureApi;
    /** Sign `user` in with a password and return the API as them. */
    signIn: (user: { email: string; password: string }) => Promise<FixtureApi>;
}

interface FixtureEnv {
    api: FixtureApi;
    c: ResolveContext;
    tokens: MintedTokens;
    /** The signed-in tenant owner's user id, read from their session. */
    ownerUserId: () => Promise<string>;
    /** Absent where the caller provides none; a fixture that needs them says so. */
    sessions?: FixtureSessions;
}

export interface Fixture {
    /** The fixture's name. `resolve.ts` names the same string for the routes that need it. */
    what: string;
    audience: 'tenant' | 'org';
    /**
     * When present, the fixture runs only while this says the database holds
     * none. When absent, it runs every time: it mints a token.
     */
    exists?: (c: ResolveContext) => Promise<boolean>;
    run: (env: FixtureEnv) => Promise<void>;
}

/** The address every audit invite goes to. Fixed, so a re-run rotates one invite rather than adding another. */
export const AUDIT_INVITEE = 'mobile-audit-invitee@example.com';
export const AUDIT_ORG_INVITEE = 'mobile-audit-org-invitee@example.com';
export const AUDIT_VENDOR_RESPONDENT = 'mobile-audit-respondent@example.com';
/**
 * The External auditor the audit invites and signs in as. A throwaway
 * account on a throwaway database, as the seeded users' shared password is;
 * fixed, so a later run can sign in as an auditor an earlier run invited.
 */
export const AUDIT_EXTERNAL_AUDITOR = {
    email: 'mobile-audit-external-auditor@example.com',
    password: 'Iso!mobile-audit-external-auditor-5e1c0a7d', // pragma: allowlist secret
    name: 'Mobile audit External auditor',
    workspace: 'Mobile audit External auditor firm',
} as const;
/** The areas the audit's External auditor is shared: one list, and the one area with a detail page. */
export const AUDIT_EXTERNAL_AUDITOR_AREAS = ['RISKS', 'AUDIT_PACKS'] as const;
/** `.invalid` never resolves (RFC 2606): the peer's card is unreadable, so its key is pasted. */
export const AUDIT_PEER_CARD_URL = 'https://mobile-audit-peer.example.invalid/.well-known/agent-card.json';

/** A share link outlives the run, and not much more. */
const SHARE_LIFETIME_MS = 2 * 24 * 60 * 60 * 1000;

/** The raw token at the end of an `/invite/…/<token>` URL the API returns. */
export function tokenFromUrl(url: unknown, prefix: string): string {
    if (typeof url !== 'string' || !url.startsWith(prefix)) throw new Error(`expected a URL under ${prefix}, got ${JSON.stringify(url)}`);
    const token = url.slice(prefix.length).split(/[/?#]/)[0];
    if (!token) throw new Error(`no token in ${url}`);
    return decodeURIComponent(token);
}

/** A fresh Ed25519 public key, raw 32 bytes as hex: what the peer register takes when the card cannot be read. */
function ed25519PublicKeyHex(): string {
    const { publicKey } = generateKeyPairSync('ed25519');
    return publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('hex');
}

async function firstVendorId({ db, tenantId }: ResolveContext): Promise<string> {
    const vendor = await db.vendor.findFirst({ where: { tenantId, deletedAt: null }, orderBy: { createdAt: 'asc' }, select: { id: true } });
    if (!vendor) throw new Error('needs a vendor, and the database holds none');
    return vendor.id;
}

const PM_API = `/api/t/${PM_TENANT_SLUG}/pm`;

/** The owner of the seed's PM workspace, signed in once for all the module's fixtures. */
const pmOwners = new WeakMap<FixtureSessions, Promise<FixtureApi>>();
async function pmOwner(sessions: FixtureSessions | undefined): Promise<FixtureApi> {
    if (!sessions) throw new Error('needs the session of the PM workspace\'s owner');
    const api = pmOwners.get(sessions) ?? sessions.signIn(PM_OWNER_USER);
    pmOwners.set(sessions, api);
    return api;
}

/** The seed's PM project. None: the seed ran without `MODULE_PREVIEW_PM_TENANTS` naming the workspace, or there is no workspace. */
async function pmProject({ db, pmTenantId }: ResolveContext): Promise<{ id: string }> {
    const project = pmTenantId
        ? await db.project.findFirst({ where: { tenantId: pmTenantId, deletedAt: null, archivedAt: null }, orderBy: { createdAt: 'asc' }, select: { id: true } })
        : null;
    if (!project) throw new Error(`the ${PM_TENANT_SLUG} workspace holds no PM project; the seed makes it while MODULE_PREVIEW_PM_TENANTS names that workspace`);
    return project;
}

/**
 * In order: a fixture may need one above it (a peer needs a vendor, its
 * connection needs the peer). When the one above failed, the one below fails
 * too, naming what it needed.
 */
export const FIXTURES: readonly Fixture[] = [
    {
        what: 'vendor',
        audience: 'tenant',
        exists: async ({ db, tenantId }) => !!(await db.vendor.findFirst({ where: { tenantId, deletedAt: null }, select: { id: true } })),
        run: async ({ api, c }) => {
            await api.post(`/api/t/${c.tenantSlug}/vendors`, { name: 'Northwind Cloud Hosting', criticality: 'HIGH', description: 'Primary infrastructure provider.' });
        },
    },
    {
        what: 'incident',
        audience: 'tenant',
        exists: async ({ db, tenantId }) => !!(await db.incident.findFirst({ where: { tenantId }, select: { id: true } })),
        run: async ({ api, c }) => {
            await api.post(`/api/t/${c.tenantSlug}/incidents`, { title: 'Phishing campaign against the finance team', severity: 'HIGH', incidentType: 'UNAUTHORIZED_ACCESS', description: 'Three users reported a credential-harvesting email.' });
        },
    },
    {
        what: 'business impact analysis',
        audience: 'tenant',
        exists: async ({ db, tenantId }) => !!(await db.businessImpactAnalysis.findFirst({ where: { tenantId }, select: { id: true } })),
        run: async ({ api, c }) => {
            await api.post(`/api/t/${c.tenantSlug}/business-continuity`, { name: 'Customer payments processing', criticality: 'HIGH', rtoHours: 4, rpoHours: 1, mtpdHours: 24 });
        },
    },
    {
        what: 'AI system',
        audience: 'tenant',
        exists: async ({ db, tenantId }) => !!(await db.aiSystem.findFirst({ where: { tenantId, deletedAt: null }, select: { id: true } })),
        run: async ({ api, c }) => {
            await api.post(`/api/t/${c.tenantSlug}/ai-systems`, { name: 'Support ticket triage assistant', purpose: 'Routes inbound support tickets.', provider: 'Internal' });
        },
    },
    {
        what: 'evidence',
        audience: 'tenant',
        exists: async ({ db, tenantId }) => !!(await db.evidence.findFirst({ where: { tenantId, deletedAt: null }, select: { id: true } })),
        run: async ({ api, c }) => {
            await api.post(`/api/t/${c.tenantSlug}/evidence`, { type: 'TEXT', title: 'Quarterly access review sign-off', content: 'Signed off by the CISO.' });
        },
    },
    {
        what: 'control test plan and run',
        audience: 'tenant',
        exists: async ({ db, tenantId }) => !!(await db.controlTestRun.findFirst({ where: { tenantId }, select: { id: true } })),
        run: async ({ api, c }) => {
            const control = await c.db.control.findFirst({ where: { tenantId: c.tenantId, deletedAt: null }, orderBy: { createdAt: 'asc' }, select: { id: true } });
            if (!control) throw new Error('needs a control to attach a test plan to, and the database holds none');
            const plan = await api.post(`/api/t/${c.tenantSlug}/controls/${control.id}/tests/plans`, {
                name: 'Quarterly review of privileged access to production',
                frequency: 'QUARTERLY',
                steps: [{ instruction: 'Export the list of privileged accounts', expectedOutput: 'A CSV of accounts' }],
            });
            await api.post(`/api/t/${c.tenantSlug}/tests/plans/${plan.id}/runs`, {});
        },
    },
    {
        /**
         * The evidence-request detail page (#6038, uncaptured since #6010).
         *
         * The resolver takes the newest request that is NOT a draft, so
         * `exists` asks exactly that question: a draft would satisfy a looser
         * guard and still leave the route uncaptured. `open: true` writes it
         * OPEN in one call rather than creating a draft and opening it in a
         * second.
         */
        what: 'evidence request',
        audience: 'tenant',
        exists: async ({ db, tenantId }) =>
            !!(await db.auditEvidenceRequest.findFirst({ where: { tenantId, status: { not: 'DRAFT' } }, select: { id: true } })),
        run: async ({ api, c, ownerUserId }) => {
            const audit = await c.db.audit.findFirst({
                where: { tenantId: c.tenantId, deletedAt: null },
                orderBy: { createdAt: 'asc' },
                select: { id: true },
            });
            const auditId =
                audit?.id ?? (await api.post(`/api/t/${c.tenantSlug}/audits`, { title: 'Fieldwork for the mobile audit' })).id;
            /*
                A REQUESTEE IS REQUIRED TO OPEN ONE, and it may not be the caller.

                The first version of this fixture passed none and the audit
                reported, every night, `400 NO_REQUESTEES` — "name at least one
                person to answer the request before opening it". The caller is
                always a requester and a requestee is never one, so the owner
                cannot stand in: it has to be another member.
            */
            const owner = await ownerUserId();
            const requestee = await c.db.tenantMembership.findFirst({
                where: { tenantId: c.tenantId, status: 'ACTIVE', userId: { not: owner } },
                orderBy: { createdAt: 'asc' },
                select: { userId: true },
            });
            if (!requestee) throw new Error('needs a second active member to answer the request, and the database holds none');
            await api.post(`/api/t/${c.tenantSlug}/audits/evidence-requests`, {
                auditId,
                title: 'Export the privileged-access review for the quarter',
                dueDate: '2027-06-30',
                requesteeIds: [requestee.userId],
                open: true,
            });
        },
    },
    {
        /**
         * The workpaper detail page (step 3b, uncaptured since #6010).
         *
         * A workpaper has exactly ONE writer — the auditor agent, through a
         * procedure run — and no route a person may post to
         * (`usecases/audit-workpaper.ts`: "no route: the only writer is the
         * auditor agent"). So unlike every other fixture here it cannot create
         * its record directly, and raw SQL is out by this module's own rule.
         *
         * The product's supported path is the audit pilot (#3676 step 3c,
         * reachable in the product since #3807): as the owner it registers the
         * auditor agent, grants `propose_finding`, activates it, and writes one
         * INTEGRATION test plan per library-v1 procedure. Running one of those
         * plans is what writes a workpaper, in the runner's own transaction.
         */
        what: 'audit workpaper',
        audience: 'tenant',
        exists: async ({ db, tenantId }) => !!(await db.auditWorkpaper.findFirst({ where: { tenantId }, select: { id: true } })),
        run: async ({ api, c }) => {
            /*
                THE AUDITOR'S OWNER IS THE SEEDED EDITOR, NOT THE SIGNED-IN OWNER.

                The pilot wants its owner on the SECOND line, and the seed
                declares no line of defence at all. An OWNER may not set the
                line on their own membership ("a line its holder declared is a
                claim, not a control"), and the seeded workspace has one OWNER,
                so this fixture's earlier PUT on the owner's own membership was
                refused 403 every night. Since #6179 the pilot takes another
                member as the auditor's owner: the owner declares that member
                second line, through the route a person would use, and names
                them. The owner still makes every write, as the pilot requires.
            */
            const auditorOwner = await c.db.tenantMembership.findFirst({
                where: { tenantId: c.tenantId, status: 'ACTIVE', role: 'EDITOR' },
                orderBy: { createdAt: 'asc' },
                select: { id: true, userId: true, lineOfDefence: true },
            });
            if (!auditorOwner) throw new Error('needs an active EDITOR to own the auditor, and the seeded workspace holds none');
            if (auditorOwner.lineOfDefence !== 'SECOND') {
                await api.put(`/api/t/${c.tenantSlug}/admin/members/${auditorOwner.id}/line-of-defence`, { lineOfDefence: 'SECOND' });
            }

            /*
                EVERY PROCEDURE IS NAMED ONE CONTROL, the workspace's oldest.

                Left to itself the pilot maps each procedure to a control by
                its ISO 27001 clauses, and the seeded workspace holds none
                under A.5.16 / A.5.18 / A.6.5, so it refused CONTROL_MISSING
                for iam.leaver_timeliness. A workpaper needs one procedure run
                on some live control, not the right one, so the fixture names
                the same control for all of them, as the refusal says to.
            */
            const control = await c.db.control.findFirst({
                where: { tenantId: c.tenantId, deletedAt: null },
                orderBy: { createdAt: 'asc' },
                select: { id: true },
            });
            if (!control) throw new Error('needs a live control for the procedures to run on, and the seeded workspace holds none');
            const controls = Object.fromEntries(LIBRARY_V1_PROCEDURE_IDS.map((procedure) => [procedure, control.id]));

            /*
                AND THE PILOT RETURNS ITS REFUSAL RATHER THAN THROWING.

                The first version of this fixture ignored the response and then
                reported my own sentence, "set up no procedure test plan to run",
                which named nothing anybody could act on and cost a nightly
                cycle. A refusal is `{ ok: false, refusal, detail }`; a step that
                did not change carries its own outcome. Both are reported here,
                so the NEXT failure says which precondition stopped it.
            */
            type PilotStepLine = { kind?: string; outcome?: string; waitingOn?: string };
            type PilotAnswer = {
                ok?: boolean;
                refusal?: string;
                detail?: string;
                agentId?: string | null;
                steps?: readonly PilotStepLine[];
            };
            const pilotPath = `/api/t/${c.tenantSlug}/admin/agents/audit-pilot`;
            const pilotBody = { apply: true, ownerUserId: auditorOwner.userId, controls };
            const stepsOf = (answer: PilotAnswer | undefined) =>
                answer?.steps?.length
                    ? answer.steps.map((x) => `${x.kind}=${x.outcome}${x.waitingOn ? `(${x.waitingOn})` : ''}`).join(' ')
                    : 'no steps reported';
            const callPilot = async (): Promise<PilotAnswer> => {
                const answer = await api.post<PilotAnswer>(pilotPath, pilotBody);
                if (answer && answer.ok === false) {
                    throw new Error(`the audit pilot refused: ${String(answer.refusal)} — ${String(answer.detail)}`);
                }
                return answer;
            };
            const pilot = await callPilot();
            if (!pilot?.agentId) {
                throw new Error(`the audit pilot registered no auditor; its steps were: ${stepsOf(pilot)}`);
            }

            /*
                THE AUDITOR IS SCORED, THEN ACTIVATED, THEN ONE PLAN RUNS.

                The pilot leaves the auditor in DRAFT until its risk assessment
                is complete (activate PENDING, UNSCORED), and a DRAFT auditor
                runs nothing. So the owner completes the assessment, as the
                agentic E2E journeys do, and the pilot's second run activates it.

                No route runs a plan through the test runner: `POST …/runs` only
                records a manual run, which is why this fixture once reported
                "created" with no workpaper written. A workpaper is written by
                the runner, in its own transaction, when the scheduler finds the
                plan due; the procedure plans are monthly or quarterly, so the
                fixture does what the scheduler would and hands one plan to the
                runner. It then checks the workpaper exists: FAIL CLOSED.
            */
            await api.post(`/api/t/${c.tenantSlug}/admin/agents/${pilot.agentId}/risk-assessment/complete`);
            const activated = await callPilot();
            const activate = activated?.steps?.find((x) => x.kind === 'ACTIVATE');
            if (activate?.outcome !== 'CHANGED' && activate?.outcome !== 'UNCHANGED') {
                throw new Error(`the audit pilot did not activate the auditor; its steps were: ${stepsOf(activated)}`);
            }
            const plan = await c.db.controlTestPlan.findFirst({
                where: { tenantId: c.tenantId, automationType: 'INTEGRATION' },
                orderBy: { createdAt: 'desc' },
                select: { id: true },
            });
            if (!plan) {
                throw new Error(`the audit pilot set up no procedure test plan to run; its steps were: ${stepsOf(activated)}`);
            }
            const result = await runProcedurePlan(c.tenantId, plan.id);
            const workpaper = await c.db.auditWorkpaper.findFirst({ where: { tenantId: c.tenantId }, select: { id: true } });
            if (!workpaper) {
                throw new Error(`the procedure plan ran and wrote no audit workpaper; the runner answered ${JSON.stringify(result)}`);
            }
        },
    },
    {
        what: 'access review',
        audience: 'tenant',
        exists: async ({ db, tenantId }) => !!(await db.accessReview.findFirst({ where: { tenantId, deletedAt: null }, select: { id: true } })),
        run: async ({ api, c, ownerUserId }) => {
            await api.post(`/api/t/${c.tenantSlug}/access-reviews`, { name: 'Q4 user access review', reviewerUserId: await ownerUserId() });
        },
    },
    {
        what: 'registered agent',
        audience: 'tenant',
        exists: async ({ db, tenantId }) => !!(await db.registeredAgent.findFirst({ where: { tenantId, deletedAt: null }, select: { id: true } })),
        run: async ({ api, c, ownerUserId }) => {
            // As `tests/e2e/agentic-surface-with-data.spec.ts` registers one.
            await api.post(`/api/t/${c.tenantSlug}/admin/agents`, {
                name: 'Supplier review assistant',
                description: 'Reads supplier evidence and drafts the review for a person to decide.',
                autonomyLevel: 2,
                dataAccessScope: 'READ_TENANT_DATA',
                reversibility: 'REVERSIBLE',
                provenance: 'FIRST_PARTY',
                ownerUserId: await ownerUserId(),
                classification: {},
            });
        },
    },
    {
        what: 'workflow run',
        audience: 'tenant',
        exists: async ({ db, tenantId }) => !!(await db.workflowRun.findFirst({ where: { tenantId }, select: { id: true } })),
        run: async ({ api, c }) => {
            // `diagnostic` is the registry's smallest definition, as the E2E suite starts it.
            await api.post(`/api/t/${c.tenantSlug}/agent-runs`, { workflowKey: 'diagnostic', input: {} });
        },
    },
    {
        what: 'A2A peer',
        audience: 'tenant',
        exists: async ({ db, tenantId }) => !!(await db.peerAgent.findFirst({ where: { tenantId }, select: { id: true } })),
        run: async ({ api, c, ownerUserId }) => {
            await api.post(`/api/t/${c.tenantSlug}/admin/agents/peers`, {
                name: 'Northwind procurement agent',
                cardUrl: AUDIT_PEER_CARD_URL,
                ownerUserId: await ownerUserId(),
                vendorId: await firstVendorId(c),
                signingPublicKey: ed25519PublicKeyHex(),
            });
        },
    },
    {
        // An A2A peer connection: the external-write ladder is a page of the
        // two connection kinds that write outside (MCP server and A2A peer),
        // and an A2A peer connection names a registered peer, not a server URL.
        what: 'integration connection',
        audience: 'tenant',
        exists: async ({ db, tenantId }) => !!(await db.integrationConnection.findFirst({ where: { tenantId, provider: { in: ['a2a-peer', 'mcp-server'] } }, select: { id: true } })),
        run: async ({ api, c }) => {
            const peer = await c.db.peerAgent.findFirst({ where: { tenantId: c.tenantId }, orderBy: { createdAt: 'asc' }, select: { id: true } });
            if (!peer) throw new Error('needs an A2A peer, and the database holds none');
            await api.post(`/api/t/${c.tenantSlug}/admin/integrations`, { provider: 'a2a-peer', name: 'Northwind procurement agent', configJson: { peerId: peer.id } });
        },
    },
    {
        what: 'trust center',
        audience: 'tenant',
        exists: async ({ db, tenantId }) => !!(await db.trustCenter.findFirst({ where: { tenantId, enabled: true }, select: { id: true } })),
        run: async ({ api, c }) => {
            await api.put(`/api/t/${c.tenantSlug}/admin/trust-center`, {
                displayName: 'Acme Corp Trust Center',
                tagline: 'How we protect your data.',
                securityContact: 'security@acme.example',
            });
            await api.post(`/api/t/${c.tenantSlug}/admin/trust-center/enable`, { enabled: true });
        },
    },
    {
        what: 'NIS2 gap assignment',
        audience: 'tenant',
        exists: async ({ db, tenantId }) => !!(await db.nis2GapAssignment.findFirst({ where: { tenantId }, select: { id: true } })),
        run: async ({ api, c, ownerUserId }) => {
            // A STANDALONE run is the one that can be delegated; the wizard baseline never is.
            const run = await api.post(`/api/t/${c.tenantSlug}/audits/nis2-gap/rerun`, {});
            await api.post(`/api/t/${c.tenantSlug}/gap-assessments/${run.id}/assignments`, { roleToUserId: { IT: await ownerUserId() } });
        },
    },
    {
        what: 'vendor assessment',
        audience: 'tenant',
        run: async ({ api, c, tokens }) => {
            // Resent when one is already out to the audit's respondent (which
            // rotates its token), sent otherwise: a second send for the same
            // vendor, template and respondent is refused.
            const open = await c.db.vendorAssessment.findFirst({
                where: { tenantId: c.tenantId, respondentEmail: AUDIT_VENDOR_RESPONDENT, status: { in: ['SENT', 'IN_PROGRESS'] } },
                select: { id: true },
            });
            if (open) {
                const r = await api.post<{ externalAccessToken: string }>(`/api/t/${c.tenantSlug}/vendor-assessment-reviews/${open.id}/resend`, {});
                tokens.vendorAssessment = { assessmentId: open.id, token: r.externalAccessToken };
                return;
            }
            const template = await c.db.vendorAssessmentTemplate.findFirst({
                where: { tenantId: c.tenantId, isPublished: true },
                orderBy: { createdAt: 'asc' },
                select: { id: true },
            });
            if (!template) throw new Error('needs a published vendor questionnaire, and the database holds none');
            const sent = await api.post<{ assessmentId: string; externalAccessToken: string }>(
                `/api/t/${c.tenantSlug}/vendors/${await firstVendorId(c)}/assessments/send`,
                { templateVersionId: template.id, respondentEmail: AUDIT_VENDOR_RESPONDENT },
            );
            tokens.vendorAssessment = { assessmentId: sent.assessmentId, token: sent.externalAccessToken };
        },
    },
    {
        what: 'audit share link',
        audience: 'tenant',
        run: async ({ api, c, tokens }) => {
            // A draft pack cannot be shared, so the pack is a frozen one: the
            // seed's, or one made here when the seed has none.
            let pack = await c.db.auditPack.findFirst({
                where: { tenantId: c.tenantId, deletedAt: null, status: { not: 'DRAFT' } },
                orderBy: { createdAt: 'asc' },
                select: { id: true },
            });
            if (!pack) {
                const cycle = await c.db.auditCycle.findFirst({ where: { tenantId: c.tenantId, deletedAt: null }, orderBy: { createdAt: 'asc' }, select: { id: true } });
                if (!cycle) throw new Error('needs an audit cycle to make a pack in, and the database holds none');
                const made = await api.post(`/api/t/${c.tenantSlug}/audits/packs`, { auditCycleId: cycle.id, name: 'Mobile audit shared pack' });
                await api.post(`/api/t/${c.tenantSlug}/audits/packs/${made.id}?action=freeze`, {});
                pack = { id: made.id };
            }
            const share = await api.post<{ token: string }>(`/api/t/${c.tenantSlug}/audits/packs/${pack.id}?action=share`, {
                expiresAt: new Date(Date.now() + SHARE_LIFETIME_MS).toISOString(),
            });
            if (!share.token) throw new Error('the share answered without a token');
            tokens.auditShare = share.token;
        },
    },
    {
        what: 'tenant invite',
        audience: 'tenant',
        run: async ({ api, c, tokens }) => {
            const r = await api.post<{ url: string }>(`/api/t/${c.tenantSlug}/admin/invites`, { email: AUDIT_INVITEE, role: 'READER' });
            tokens.tenantInvite = tokenFromUrl(r.url, '/invite/');
        },
    },
    {
        // The external NIS2 assessment's page (#6287) needs one to open. The
        // owner opens it through its own route; it holds no file, which is the
        // state a new assessment starts in.
        what: 'external NIS2 assessment',
        audience: 'tenant',
        exists: async ({ db, tenantId }) => !!(await db.nis2ExternalAssessment.findFirst({ where: { tenantId }, select: { id: true } })),
        run: async ({ api, c }) => {
            await api.post(`/api/t/${c.tenantSlug}/audits/nis2-gap/external`, { title: 'Supplier NIS2 evidence review' });
        },
    },
    {
        what: 'org security initiative',
        audience: 'org',
        exists: async ({ db, orgId }) => !orgId || !!(await db.orgSecurityInitiative.findFirst({ where: { organizationId: orgId }, select: { id: true } })),
        run: async ({ api, c }) => {
            await api.post(`/api/org/${c.orgSlug}/initiatives`, { title: 'Roll out phishing-resistant MFA' });
        },
    },
    {
        what: 'org invite',
        audience: 'org',
        run: async ({ api, c, tokens }) => {
            if (!c.orgId) throw new Error(`the database holds no organisation ${c.orgSlug}`);
            const r = await api.post<{ url: string }>(`/api/org/${c.orgSlug}/invites`, { email: AUDIT_ORG_INVITEE, role: 'ORG_READER' });
            tokens.orgInvite = tokenFromUrl(r.url, '/invite/org/');
        },
    },
    {
        /**
         * The External auditor's namespace (#6043) admits that role alone, so
         * its pages are measured signed in as one (`external-auditor`
         * audience). Since #6044 an owner invites one from the External
         * auditors pane; this does the same through its route, as the
         * invitation E2E does: the auditor registers an account of their own,
         * the owner invites that address sharing Risks and Audit packs across
         * the workspace, and the auditor redeems the invitation in their own
         * session. The audit then signs them in afresh, so the session
         * carries the new membership.
         */
        what: 'External auditor',
        audience: 'tenant',
        exists: async ({ db, tenantId }) =>
            !!(await db.tenantMembership.findFirst({ where: { tenantId, role: 'EXTERNAL_AUDITOR', status: 'ACTIVE' }, select: { id: true } })),
        run: async ({ api, c, sessions }) => {
            if (!sessions) throw new Error('needs sessions other than the owners\' to register and redeem as the auditor');
            const auditor = AUDIT_EXTERNAL_AUDITOR;
            try {
                await sessions.anonymous.post('/api/auth/register', {
                    action: 'register',
                    email: auditor.email,
                    password: auditor.password,
                    name: auditor.name,
                    // As the invitation E2E registers its auditor: an account
                    // with a workspace of its own. Without one, registering
                    // needs an invitation cookie set by the invite page.
                    orgName: auditor.workspace,
                });
            } catch (e) {
                // Registered by an earlier run whose invitation was never redeemed.
                if (!/→ 409\b/.test(messageOf(e))) throw e;
            }
            const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
            const invite = await api.post<{ url: string }>(`/api/t/${c.tenantSlug}/admin/external-auditors`, {
                email: auditor.email,
                grant: {
                    areas: AUDIT_EXTERNAL_AUDITOR_AREAS.map((area) => ({ area, canView: true, canDownload: false })),
                    scopeMode: 'WORKSPACE',
                    cycleIds: [],
                    expiresAt,
                },
            });
            const token = tokenFromUrl(invite.url, '/invite/');
            const asAuditor = await sessions.signIn(auditor);
            await asAuditor.post(`/api/invites/${encodeURIComponent(token)}`);
        },
    },
    {
        /**
         * The Client's request page (Infleqt Audit 3b) is measured as the
         * seed's Client in the audit firm's client workspace (`client`
         * audience). The seed's partner, who owns that workspace, opens one
         * request there asked of the Client, as an auditor does: an audit,
         * then a request opened at once. Both through the product's own API.
         */
        what: 'Client request',
        audience: 'tenant',
        exists: async ({ db }) => {
            const { clientRequestId } = await import('./resolve');
            return (await clientRequestId(db)) !== null;
        },
        run: async ({ c, sessions }) => {
            if (!sessions) throw new Error('needs the partner\'s own session to open a request in the client workspace');
            const { clientUserId } = await import('./resolve');
            const clientId = await clientUserId(c.db);
            if (!clientId) throw new Error(`the database holds no Client in ${CLIENT_TENANT_SLUG}`);
            const partner = await sessions.signIn(CLIENT_FIRM_USER);
            const base = `/api/t/${CLIENT_TENANT_SLUG}`;
            const audit = await partner.post<{ id: string }>(`${base}/audits`, { title: 'Mobile audit FY2026' });
            await partner.post(`${base}/audits/evidence-requests`, {
                auditId: audit.id,
                title: 'Leaver list for the year',
                description: 'Everyone who left in the year, with their last working day.',
                requesteeIds: [clientId],
                open: true,
            });
        },
    },
    /**
     * What the PM module's seeded workspace lacks (`prisma/pm-workspace-seed.ts`
     * makes one of most kinds): a form for members and one that anyone with
     * its link opens, a request sent through the first, a checklist record, a
     * webhook and an import. Its owner makes them, through the module's own API.
     */
    ...(['MEMBERS', 'PUBLIC'] as const).map((access): Fixture => ({
        what: access === 'PUBLIC' ? 'PM public intake form' : 'PM intake form',
        audience: 'tenant',
        exists: async (c) => {
            const { pmIntakeForm } = await import('./resolve');
            return !!c.pmTenantId && (await pmIntakeForm({ db: c.db, tenantId: c.pmTenantId }, access)) !== null;
        },
        run: async ({ c, sessions }) => {
            const project = await pmProject(c);
            const owner = await pmOwner(sessions);
            await owner.put(`${PM_API}/projects/${project.id}/intake`, { enabled: true });
            await owner.post(`${PM_API}/intake/forms`, {
                projectId: project.id,
                name: access === 'PUBLIC' ? 'Ask for a change to the site' : 'Ask the web team',
                access,
                published: true,
                definition: {
                    intro: 'Tell us what should change and why. We answer within two working days.',
                    fields: [
                        { id: 'f1', kind: 'SELECT', label: 'Which part of the site is it about?', required: true, options: ['The shop', 'The help pages', 'Something else'] },
                        { id: 'f2', kind: 'LONG_TEXT', label: 'What did you expect to see?', required: false },
                        { id: 'f3', kind: 'DATE', label: 'When do you need it?', required: false },
                    ],
                },
            });
        },
    })),
    {
        what: 'PM intake request',
        audience: 'tenant',
        exists: async ({ db, pmTenantId }) => !!pmTenantId && (await db.intakeRequest.findFirst({ where: { tenantId: pmTenantId }, select: { id: true } })) !== null,
        run: async ({ c, sessions }) => {
            const { pmIntakeForm } = await import('./resolve');
            const form = await pmIntakeForm({ db: c.db, tenantId: c.pmTenantId ?? '' }, 'MEMBERS');
            if (!form) throw new Error('needs a PM intake form, and the workspace holds none');
            await (await pmOwner(sessions)).post(`${PM_API}/intake/forms/${form.id}/requests`, {
                title: 'The delivery times are out of date',
                body: 'The page still says five days.',
                answers: { f1: 'The help pages' },
            });
        },
    },
    {
        what: 'PM checklist record',
        audience: 'tenant',
        exists: async ({ db, pmTenantId }) => !!pmTenantId && (await db.checklistRecord.findFirst({ where: { tenantId: pmTenantId }, select: { id: true } })) !== null,
        run: async ({ c, sessions }) => {
            const project = await pmProject(c);
            const checklist = await c.db.checklist.findFirst({ where: { tenantId: c.pmTenantId ?? '', archivedAt: null }, select: { id: true } });
            if (!checklist) throw new Error('needs a PM checklist, and the workspace holds none');
            await (await pmOwner(sessions)).post(`${PM_API}/checklist-records`, { checklistId: checklist.id, projectId: project.id });
        },
    },
    {
        what: 'PM webhook',
        audience: 'tenant',
        exists: async ({ db, pmTenantId }) => !!pmTenantId && (await db.webhook.findFirst({ where: { tenantId: pmTenantId, deletedAt: null }, select: { id: true } })) !== null,
        run: async ({ sessions }) => {
            // Off, so nothing is ever sent, and to a name that never resolves (RFC 2606).
            await (await pmOwner(sessions)).post(`${PM_API}/webhooks`, {
                name: 'Site deployments',
                url: 'https://mobile-audit-webhook.example.invalid/islestone',
                eventNames: ['WORK_ITEM_CREATED', 'WORK_ITEM_STATE_CHANGED'],
                status: 'DISABLED',
            });
        },
    },
    {
        what: 'PM import',
        audience: 'tenant',
        exists: async ({ db, pmTenantId }) => !!pmTenantId && (await db.workImport.findFirst({ where: { tenantId: pmTenantId }, select: { id: true } })) !== null,
        run: async ({ sessions }) => {
            const rows = ['What to do,What we want to show,Where it stands,Needed by', 'Photograph the new shop,Six pictures,Todo,2027-02-01', 'Write the opening hours,,Done,2027-02-08'];
            await (await pmOwner(sessions)).postText(`${PM_API}/imports/csv?name=site-ideas.csv`, `${rows.join('\n')}\n`);
        },
    },
    {
        // Its page came with 7.4b: a route nothing serves counts as one that stopped rendering.
        what: 'PM status report',
        audience: 'tenant',
        exists: async ({ db, pmTenantId }) => !!pmTenantId && (await db.statusReport.findFirst({ where: { tenantId: pmTenantId }, select: { id: true } })) !== null,
        run: async ({ c, sessions }) => {
            const project = await pmProject(c);
            const owner = await pmOwner(sessions);
            const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
            const { id } = await owner.post<{ id: string }>(`${PM_API}/projects/${project.id}/status-report-definitions`, {
                name: 'Weekly status for the client', frequency: 'WEEKLY', sections: [...STATUS_REPORT_SECTIONS], ownerUserId: null,
            });
            await owner.post(`${PM_API}/projects/${project.id}/status-reports`, { definitionId: id, from: daysAgo(8), to: daysAgo(2) });
        },
    },
    {
        // One link a project: each run's takes the place of the last one's, so no row is added.
        what: 'PM public link',
        audience: 'tenant',
        run: async ({ c, sessions, tokens }) => {
            const project = await pmProject(c);
            const owner = await pmOwner(sessions);
            await owner.put(`${PM_API}/public-links`, { linksOn: true });
            const nextWeek = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
            const { address } = await owner.post<{ address: string }>(`${PM_API}/projects/${project.id}/public-link`, { lastDay: nextWeek });
            // The whole address where the app knows its own, else the path.
            tokens.pmPublicLink = tokenFromUrl(new URL(address, 'http://audit.invalid').pathname, '/pm-share/');
        },
    },
];

export function apiFor(request: APIRequestContext): FixtureApi {
    const answer = async <T>(method: string, path: string, res: Awaited<ReturnType<APIRequestContext['get']>>): Promise<T> => {
        if (!res.ok()) throw new Error(`${method} ${path} → ${res.status()} ${(await res.text()).slice(0, 200)}`);
        return (await res.json()) as T;
    };
    const json = { 'Content-Type': 'application/json' };
    return {
        get: async <T>(path: string) => answer<T>('GET', path, await request.get(path)),
        post: async <T>(path: string, data: unknown = {}) => answer<T>('POST', path, await request.post(path, { data, headers: json })),
        put: async <T>(path: string, data: unknown) => answer<T>('PUT', path, await request.put(path, { data, headers: json })),
        postText: async <T>(path: string, text: string) => answer<T>('POST', path, await request.post(path, { data: Buffer.from(text), headers: { 'Content-Type': 'text/csv' } })),
    };
}

function messageOf(e: unknown): string {
    return (e instanceof Error ? e.message : String(e)).split('\n')[0];
}

/**
 * Run every fixture in order, as the tenant owner (`tenantApi`) or the org
 * owner (`orgApi`). Never throws: a fixture's failure is its entry in
 * `failed`, and the fixtures after it still run.
 */
/**
 * Run one procedure plan on the real test runner, as the scheduler does when
 * the plan falls due. Imported on use, so loading the fixture list does not
 * pull in the runner's module graph.
 */
async function runProcedurePlan(tenantId: string, planId: string): Promise<unknown> {
    const [{ runControlTestRunner }, { registerAgenticControlTestHandler }] = await Promise.all([
        import('@/app-layer/jobs/control-test-runner'),
        import('@/app-layer/services/agent-control-tests'),
    ]);
    registerAgenticControlTestHandler();
    return runControlTestRunner({
        tenantId,
        testPlanId: planId,
        scheduledForIso: new Date().toISOString(),
        schedulerJobRunId: `mobile-audit-${planId}`,
    });
}

export async function setUpAuditFixtures(
    tenantApi: FixtureApi,
    orgApi: FixtureApi,
    c: ResolveContext,
    fixtures: readonly Fixture[] = FIXTURES,
    sessions?: FixtureSessions,
): Promise<SetupOutcome> {
    const outcome: SetupOutcome = { created: [], minted: [], failed: new Map(), tokens: {} };
    let owner: Promise<string> | null = null;
    const ownerUserId = () => {
        owner ??= tenantApi.get<{ user?: { id?: string } }>('/api/auth/session').then((s) => {
            if (!s?.user?.id) throw new Error('the tenant session names no user');
            return s.user.id;
        });
        return owner;
    };
    for (const f of fixtures) {
        try {
            if (f.exists && (await f.exists(c))) continue;
            await f.run({ api: f.audience === 'org' ? orgApi : tenantApi, c, tokens: outcome.tokens, ownerUserId, sessions });
            (f.exists ? outcome.created : outcome.minted).push(f.what);
        } catch (e) {
            outcome.failed.set(f.what, messageOf(e));
            console.warn(`[mobile-audit] setup: ${f.what} failed: ${messageOf(e)}`);
        }
    }
    return outcome;
}
