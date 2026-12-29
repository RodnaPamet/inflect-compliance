'use client';

import { createContext, useContext, useCallback } from 'react';
import type { Role } from '@prisma/client';
import type { PermissionSet } from '@/lib/permissions';
import type { AssistantAccess } from '@/lib/modules/assistant-access';
import type { GrantedModuleId, HeldModuleFlags } from '@/lib/modules/gate';

// ─── Tenant context ───

export interface TenantContextValue {
    /**
     * The authenticated user's id. Resolved server-side in the tenant layout
     * and threaded through here so client components can read it WITHOUT
     * `useSession()` — the app deliberately mounts no `<SessionProvider>`, so
     * `useSession()` returns undefined and throws on destructure.
     */
    userId: string;
    tenantId: string;
    tenantSlug: string;
    tenantName: string;
    /** RQ3-OB-A — display currency for monetary surfaces (default €). */
    currencySymbol?: string;
    role: Role;
    /**
     * The role on the user's own membership row, before any custom role. `role`
     * is a custom role's base when the membership carries one; this is what the
     * edge's admin gate reads, so the admin layout and the sidebar's admin link
     * read it too (#4581 B). The tenant layout always sets it; absent reads as
     * "may not open the admin console".
     */
    membershipRole?: Role;
    plan?: string;
    permissions: {
        canRead: boolean;
        canWrite: boolean;
        canAdmin: boolean;
        canAudit: boolean;
        canExport: boolean;
    };
    appPermissions: PermissionSet;
    /**
     * Which optional modules this tenant has.
     *
     * SEPARATE FROM `appPermissions` ON PURPOSE. A permission answers "may this
     * user do it"; a module answers "does this tenant have it at all". Folding
     * modules into the permission bag would make a surface the tenant does not
     * have look like a surface the user is not allowed — which sends a reader
     * to an administrator who has nothing to grant.
     *
     * Read server-side in the tenant layout and threaded through here, the same
     * way `appPermissions` is, so no client component fetches it.
     */
    modules: {
        /** The process canvas surface. Default OFF — see `process-canvas-module`. */
        processCanvas: boolean;
        /**
         * Whether the workspace holds each granted module, one flag per root
         * in `GRANTED_MODULE_ROOTS` (Inflect Business P01.2). Absent reads as
         * NOT held: the switcher and rails offer a module only on an explicit
         * `true`, and the server's module gate refuses its paths whatever the
         * client offers.
         */
    } & HeldModuleFlags;
    /**
     * The held modules the workspace may only read (P12.1b): their plan or
     * trial has run out or is suspended. For what a page SAYS and for what it
     * does not ask; the keys in `appPermissions` are already narrowed and the
     * API gate refuses every write. Absent reads as none.
     */
    readOnlyModules?: readonly GrantedModuleId[];
    /**
     * The workspace's product edition (Infleqt Audit 0c), for navigation only.
     * Absent reads as `COMPLIANCE`, the whole product. Read it through
     * `src/lib/edition/use-edition.ts`; the gates are on the server.
     */
    edition?: 'COMPLIANCE' | 'AUDIT';
    /**
     * What the assistant is for this person (Islestone module 6.4d), decided on
     * the server by the function its routes ask. Absent or `null`: they do not
     * have it, and nothing offers it to them.
     */
    assistant?: AssistantAccess | null;
}

const TenantContext = createContext<TenantContextValue | null>(null);

export function TenantProvider({
    value,
    children,
}: {
    value: TenantContextValue;
    children: React.ReactNode;
}) {
    return (
        <TenantContext.Provider value={value}>{children}</TenantContext.Provider>
    );
}

/**
 * Which optional modules this tenant has. See `TenantContextValue.modules`.
 *
 * Returns the bag rather than a single boolean so a second module does not need
 * a second hook.
 */
export function useModules(): TenantContextValue['modules'] {
    return useTenantContext().modules;
}

/**
 * Whether the workspace may only read this module now (`readOnlyModules`).
 * `false` outside a tenant.
 */
export function useModuleIsReadOnly(moduleId: GrantedModuleId): boolean {
    return useContext(TenantContext)?.readOnlyModules?.includes(moduleId) === true;
}

/**
 * The stored edition, or `undefined` outside a tenant (the command palette
 * also mounts on organization pages). See `src/lib/edition/use-edition.ts`.
 */
export function useStoredEdition(): TenantContextValue['edition'] {
    return useContext(TenantContext)?.edition;
}

export function useTenantContext(): TenantContextValue {
    const ctx = useContext(TenantContext);
    if (!ctx) {
        throw new Error('useTenantContext must be used within a TenantProvider');
    }
    return ctx;
}

/**
 * Hook to retrieve granular app permissions for UI rendering logic.
 */
export function usePermissions(): PermissionSet {
    return useTenantContext().appPermissions;
}

/**
 * The authenticated user's id — the no-SessionProvider replacement for
 * `useSession().user.id` in client components.
 */
export function useCurrentUserId(): string {
    return useTenantContext().userId;
}

/**
 * Build a tenant-scoped href: `/t/<slug>/<path>`
 */
export function useTenantHref() {
    const { tenantSlug } = useTenantContext();
    return useCallback(
        (path: string) => `/t/${tenantSlug}${path.startsWith('/') ? path : `/${path}`}`,
        [tenantSlug]
    );
}

/**
 * Build a tenant-scoped API URL: `/api/t/<slug>/<path>`
 */
export function useTenantApiUrl() {
    const { tenantSlug } = useTenantContext();
    return useCallback(
        (path: string) => `/api/t/${tenantSlug}${path.startsWith('/') ? path : `/${path}`}`,
        [tenantSlug]
    );
}

// ─── RQ3-OB-A — tenant-bound money formatter ─────────────────────────
//
// One symbol per tenant, one formatter per product. Components call
// `useMoneyFormatter()` instead of importing formatCompactCurrency
// with a hardcoded symbol — the hook closes over the tenant's
// configured currencySymbol (default €).

import { formatCompactCurrency } from '@/lib/risk-coherence';

/**
 * The tenant's currency symbol, for a label that names the currency rather
 * than formatting an amount ("Investment (€)"). The one place the default
 * lives: `useMoneyFormatter` reads it too.
 */
export function useCurrencySymbol(): string {
    return useTenantContext().currencySymbol ?? '€';
}

export function useMoneyFormatter(): (v: number | null | undefined) => string {
    const symbol = useCurrencySymbol();
    return useCallback((v: number | null | undefined) => formatCompactCurrency(v, symbol), [symbol]);
}
