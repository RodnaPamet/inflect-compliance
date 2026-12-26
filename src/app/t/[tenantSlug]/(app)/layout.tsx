import { redirect } from 'next/navigation';
import { auth } from '@/auth';
import { getLocale, getTranslations } from 'next-intl/server';
import { AppShell } from '@/components/layout/AppShell';
import { ClientProviders } from '@/components/layout/ClientProviders';
import { NavigationTracker } from '@/components/nav/NavigationTracker';
import { UploadsHost } from '@/components/upload-panel/UploadsHost';
import { isAiFeatureEnabled, isAIRiskEnabled } from '@/app-layer/ai/risk-assessment/feature-gate';
import { env } from '@/env';
import { flueEnvEnabled } from '@/lib/agentic/agent-driver';
import { AssistantLauncher } from '@/components/assistant/AssistantLauncher';
import { AssistantTopBarButton } from '@/components/assistant/AssistantTopBarButton';
import { CommandPaletteTopBarButton } from '@/components/command-palette';
import { AssistantPageContextProvider } from '@/components/assistant/assistant-page-context';
import { GuestFrame } from '@/components/guest/GuestFrame';
import { appFrameRefusalHome, isGuestViewer, isOwnMfaPage, refusedPageHome } from '@/lib/server/external-auditor-frame.server';
import { headers } from 'next/headers';
import { PATHNAME_HEADER } from '@/lib/auth/guard';
import { editionAdmitsPage, editionHome } from '@/lib/edition/edition';
import { AUDIT_BRAND_INITIALS } from '@/lib/edition/brand';
import { frameHelpHref } from '@/lib/edition/help-links';
import { readTenantEdition } from '@/lib/edition/tenant-edition';
import { moduleRefusalFor } from '@/lib/modules/tenant-modules';
import { explicitPolicyHome } from '@/lib/modules/policy';
import { explicitPolicyRefusesPage } from '@/lib/server/module-grants.server';

/**
 * Tenant app layout — Server Component.
 *
 * Responsibilities:
 *   - Resolve session server-side (via auth())
 *   - Resolve translations server-side (via getTranslations())
 *   - Compose client wrappers with minimal, serializable props
 *
 * Client boundaries:
 *   - AppShell: layout chrome (sidebar, drawer, mobile bar, signOut)
 *   - ClientProviders: data-layer providers (QueryClientProvider)
 *
 * Tenant context (tenantId, role, permissions) is provided by the parent
 * TenantLayout at src/app/t/[tenantSlug]/layout.tsx.
 */
export default async function AppLayout({
    children,
    params,
}: {
    children: React.ReactNode;
    params: Promise<{ tenantSlug: string }>;
}) {
    // Resolve session server-side — no client-side useSession() needed
    const session = await auth();
    if (!session?.user) {
        redirect('/login');
    }

    // An External auditor's and a Client's screens have their own frames
    // (#6041, Infleqt Audit 2a); this one is never theirs, MFA pages aside.
    // Before anything renders, so no shell component calls an API it is refused.
    const { tenantSlug } = await params;
    // A project's guest is let in to the module's listed pages (module map, 8.4f).
    const viewer = session.user.id ? { userId: session.user.id, tenantSlug, memberships: session.user.memberships } : null;
    const confinedHome = viewer ? await appFrameRefusalHome(viewer) : null;
    if (confinedHome) redirect(confinedHome);
    const goElsewhere = async (home: string) => redirect(viewer ? await refusedPageHome(viewer, home) : home);

    // The workspace's product edition (Infleqt Audit 0b): a page outside it is
    // not rendered, whatever the session's claim said at the edge.
    const pathname = (await headers()).get(PATHNAME_HEADER);
    // A CRM or ERP page the workspace does not hold (Inflect Business P01.1),
    // judged before the edition, which admits every Compliance path. A layout
    // is not re-rendered on a client navigation inside it, so each module's
    // own layout asks the same gate without needing the path.
    if (pathname && moduleRefusalFor(pathname)) {
        await goElsewhere(editionHome(tenantSlug));
    }
    // An organization in EXPLICIT module mode (P02.1b) reaches the Platform
    // pages and its modules, nothing of GRC or Audit, also before the edition.
    // The mode is read only for a page that mode would refuse.
    if (await explicitPolicyRefusesPage(tenantSlug, pathname)) {
        await goElsewhere(explicitPolicyHome(tenantSlug));
    }
    // One read of the edition serves the page gate and the assistant below.
    const edition = await readTenantEdition({ tenantSlug });
    if (!editionAdmitsPage(edition, pathname)) {
        await goElsewhere(editionHome(tenantSlug));
    }

    // A guest's pages stand in a frame of their own (module map, 8.4g): no menu of the
    // product, no search, no assistant, no tour.
    if (viewer && (await isGuestViewer(viewer))) {
        const others = (session.user.memberships ?? []).some((m) => m.slug !== tenantSlug) || (session.user.orgMemberships ?? []).length > 0;
        return (
            <GuestFrame otherWorkspaces={others} menu={!isOwnMfaPage(pathname, tenantSlug)}>
                {children}
            </GuestFrame>
        );
    }

    // Resolve translations server-side — passed as plain string to AppShell
    const tc = await getTranslations('common');
    const tNav = await getTranslations('nav');

    // ClientProviders wraps AppShell, so the shell's sidebar is inside the
    // OnboardingTour context: its "Take the tour" button renders only inside
    // that provider, and while ClientProviders sat inside AppShell (page tree
    // only) the button rendered nowhere — not in the desktop sidebar, not in
    // a phone's navigation drawer — while the tour's last step told readers
    // to restart it from there (#5904). The sidebar still does not DEPEND on
    // the provider: the button renders nothing without it, and the
    // calendar-badge hook (Epic 49) uses a plain fetch + useState.
    // ═══ WHERE THE LAUNCHER MOUNTS, AND WHY NOT IN AppShell ═══
    //
    // The roadmap says "mount it in AppShell.tsx, NOT AppShellFrame.tsx", for
    // two reasons: the frame's docstring is "layout, drawer state, collapse
    // state. No content" and it is written to be vendored byte-identical, so
    // product content must stay out of it; and the mount must be ONCE rather
    // than page by page.
    //
    // It mounts HERE instead, which keeps both of those and drops a cost the
    // roadmap could not have known about. `AppShell.tsx` sits inside a
    // SHARED_UI_ROOT, so importing `@/components/assistant/*` into it adds a
    // `domain-import` edge — and `tests/guards/shared-ui-coupling-ratchet`
    // counts those by population and deliberately "never opens the
    // classification map", so AppShell already being COUPLED does not exempt
    // it. The ratchet's own advice is to let the host supply the product part,
    // with AppShellFrame's render props as the worked example. This layout IS
    // that host: it is the product's server component, it already reads the
    // kill switch, and it wraps every page under `/t/<slug>/(app)` — so the
    // mount is still once and still not per-page.
    //
    // It also settles the org shell structurally rather than by a defaulted
    // prop: `src/app/org/[orgSlug]/layout.tsx` renders the same `AppShell` but
    // nothing mounts `TenantProvider` there, and `useTenantContext` THROWS
    // without it. An assistant on the org shell would crash the page, not
    // degrade. Mounting in the tenant layout means the org shell cannot get
    // one by accident.
    //
    // The provider wraps BOTH the shell and the launcher: pages inside report
    // their context, and the launcher outside reads it.
    // BOTH env switches, not just the per-feature one.
    //
    // ═══ THIS SHIPPED WRONG AND PRODUCTION PROVED IT ═══
    //
    // The first version checked `isAiFeatureEnabled('assistant')` alone. That
    // reads `AI_ASSISTANT_ENABLED`, which is absent in production and defaults
    // to true — so the launcher rendered on all 151 tenant app pages while
    // `AI_RISK_ENABLED=false` made `enforceFeatureGate` refuse every single
    // turn with "AI features are currently disabled".
    //
    // `AI_RISK_ENABLED` is predicate 1 of the gate's default-deny allowlist
    // and its own comment calls it the "kill switch for ALL AI features" — it
    // is checked for every `AiFeature`, the assistant included. Reasoning
    // carefully about the per-feature flag and never looking at the global one
    // is how a button that always errors reached every page.
    //
    // Which is exactly what the comment three lines down already warned
    // about. The rule was right and this call site did not implement it.
    //
    // Infleqt Audit has no AI features: no launcher for an audit-edition
    // workspace, whose assistant routes the edition gate refuses anyway.
    //
    // Who has it, in a workspace of this kind and with this role, is not asked
    // here: the tenant layout asked the one function that knows, and the
    // launcher reads its answer (`TenantContextValue.assistant`, 6.4d).
    const assistantEnabled =
        edition !== 'AUDIT' &&
        isAiFeatureEnabled('assistant') &&
        isAIRiskEnabled();

    return (
        <AssistantPageContextProvider>
        <ClientProviders userId={session.user.id ?? null}>
        <AppShell
            user={{
                name: session.user.name,
                email: session.user.email,
                image: session.user.image,
                memberships: session.user.memberships,
                // B4 — thread orgMemberships into the workspace
                // switcher. JWT field may be undefined for sessions
                // minted pre-B4 / for users with no org memberships;
                // an empty array reads as "no orgs section".
                orgMemberships: session.user.orgMemberships,
            }}
            appName={tc('appName')}
            // Infleqt Audit's wordmark on the phone top bar (0d). The name
            // is the same in every language; the sentence around it is not.
            brand={
                edition === 'AUDIT'
                    ? { initials: AUDIT_BRAND_INITIALS, ariaLabel: tNav('brandHomeAuditNamed', { initials: AUDIT_BRAND_INITIALS }) }
                    : undefined
            }
            // The account menu's Help row: Infleqt Audit's guides for the
            // firm's people (5b), in the language the page is rendered in.
            // Inflect Compliance has none.
            helpHref={frameHelpHref(edition, await getLocale())}
            // Phone-only entry points in the top bar (#5813, #5821). Both
            // render `md:hidden`; the assistant's also renders nothing unless
            // the launcher below registered it — the same gate, read once.
            topBarActions={
                <>
                    <CommandPaletteTopBarButton />
                    {assistantEnabled ? <AssistantTopBarButton /> : null}
                </>
            }
        >
            <NavigationTracker />
            <UploadsHost
                uploadsPaths={[
                    `/api/t/${tenantSlug}/uploads`,
                    ...(edition === 'AUDIT' ? [`/api/t/${tenantSlug}/audits/evidence-requests/template-uploads`] : []),
                ]}
            />
            {children}
        </AppShell>
        </ClientProviders>
        {assistantEnabled ? <AssistantLauncher agents={flueEnvEnabled(env.AGENT_INTERACTIVE_RUNS)} /> : null}
        </AssistantPageContextProvider>
    );
}
