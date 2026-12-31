'use client';

/**
 * The frame every module page renders in (Inflect Business P01.2): a guard
 * that keeps a withdrawn module's content off the screen, and the recorder
 * of where the person is in the module.
 *
 * ═══ WHY THE SERVER'S REFUSAL IS NOT ENOUGH ═══
 *
 * The module layout asks the gate on every server render. But the client
 * router keeps visited pages (`staleTimes.dynamic`, 30 s) and the browser
 * keeps whole pages (back-forward cache), and both can put a module page back
 * on screen with no server render at all: Back, after the module was
 * withdrawn in another session, would show its titles and counts again.
 *
 * So the frame trusts its content only on the render the server just made.
 * Each server render carries a fresh `renderId`; the first mount of an id is
 * that render, shown at once. Any later mount of the same id is a copy
 * restored from a cache, and its content stays HIDDEN until the module's own
 * access route (`/api/t/<slug>/<root>/access`, behind the same gate) answers.
 * A page restored from the back-forward cache (`pageshow` with `persisted`)
 * is hidden and asked again the same way. When the tab becomes visible again
 * the frame asks in the background and hides the content if the answer is no.
 *
 * A refusal hides the content, forgets everything the browser kept for the
 * module (`forgetModule`), refreshes the server state and returns to the
 * workspace dashboard. A network failure while content is hidden keeps it
 * hidden and offers a retry; it never shows what it could not confirm.
 */
import { Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { EmptyState } from '@/components/ui/empty-state';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { moduleClosedHome } from '@/lib/modules/closed-home';
import type { GrantedModuleId } from '@/lib/modules/gate';
import { GRANTED_MODULE_MANIFESTS } from '@/lib/modules/registry';
import { forgetModule, rememberModuleLocation } from './module-storage';

/** Server render ids this tab has already shown. A second mount of one is a cached copy. */
const shownRenders = new Set<string>();

/** Test seam: forget which renders were shown. */
export function resetShownModuleRenders(): void {
    shownRenders.clear();
}

type FrameState = 'shown' | 'checking' | 'unconfirmed' | 'refused';

interface ModuleFrameProps {
    module: GrantedModuleId;
    /** A fresh id per server render of the module layout. */
    renderId: string;
    children: ReactNode;
}

export function ModuleFrame({ module, renderId, children }: ModuleFrameProps) {
    const t = useTranslations('modules.guard');
    const router = useRouter();
    const { tenantSlug, userId } = useTenantContext();
    const root = GRANTED_MODULE_MANIFESTS[module].root;
    const [state, setState] = useState<FrameState>(() => (shownRenders.has(renderId) ? 'checking' : 'shown'));
    const stateRef = useRef(state);
    useEffect(() => {
        stateRef.current = state;
    }, [state]);

    const refuse = useCallback(() => {
        setState('refused');
        forgetModule(tenantSlug, userId, module);
        router.refresh();
        router.replace(moduleClosedHome(tenantSlug));
    }, [tenantSlug, userId, module, router]);

    /**
     * Ask the module's access route. A pass shows the content, a refusal
     * hides it for good, and anything else hides content that is not already
     * shown. It never hides shown content before the answer: `hideAndCheck`
     * does that.
     */
    const check = useCallback(
        async () => {
            let res: Response;
            try {
                res = await fetch(`/api/t/${tenantSlug}/${root}/access`, {
                    cache: 'no-store',
                    credentials: 'same-origin',
                    headers: { accept: 'application/json' },
                });
            } catch {
                if (stateRef.current !== 'shown') setState('unconfirmed');
                return;
            }
            if (res.ok) {
                setState('shown');
                return;
            }
            if (res.status === 401 || res.status === 403 || res.status === 404) {
                refuse();
                return;
            }
            if (stateRef.current !== 'shown') setState('unconfirmed');
        },
        [tenantSlug, root, refuse],
    );

    /** Hide the content, then ask: for a copy whose content may be stale. */
    const hideAndCheck = useCallback(() => {
        stateRef.current = 'checking';
        setState('checking');
        void check();
    }, [check]);

    useEffect(() => {
        // A cached copy started hidden ('checking', from the initial state),
        // so asking is all that is left to do.
        const cached = shownRenders.has(renderId);
        shownRenders.add(renderId);
        // eslint-disable-next-line react-hooks/set-state-in-effect -- check() sets state only after the awaited fetch, never synchronously
        if (cached) void check();
    }, [renderId, check]);

    useEffect(() => {
        const onPageShow = (e: PageTransitionEvent) => {
            if (e.persisted) hideAndCheck();
        };
        const onVisible = () => {
            if (document.visibilityState === 'visible') void check();
        };
        window.addEventListener('pageshow', onPageShow);
        document.addEventListener('visibilitychange', onVisible);
        return () => {
            window.removeEventListener('pageshow', onPageShow);
            document.removeEventListener('visibilitychange', onVisible);
        };
    }, [check, hideAndCheck]);

    if (state === 'shown') {
        return (
            <>
                <Suspense fallback={null}>
                    <ModuleLocationRecorder module={module} tenantSlug={tenantSlug} userId={userId} />
                </Suspense>
                {children}
            </>
        );
    }

    if (state === 'checking') {
        return (
            <div role="status" aria-live="polite" className="p-6 text-sm text-content-muted" data-testid="module-frame-checking">
                {t('checking')}
            </div>
        );
    }

    if (state === 'unconfirmed') {
        return (
            <div data-testid="module-frame-unconfirmed">
                <EmptyState
                    title={t('unconfirmedTitle')}
                    description={t('unconfirmedBody')}
                    primaryAction={{ label: t('retry'), onClick: hideAndCheck }}
                    secondaryAction={{ label: t('backHome'), href: `/t/${tenantSlug}/dashboard` }}
                />
            </div>
        );
    }

    return (
        <div data-testid="module-frame-refused">
            <EmptyState
                title={t('refusedTitle')}
                description={t('refusedBody')}
                secondaryAction={{ label: t('backHome'), href: `/t/${tenantSlug}/dashboard` }}
            />
        </div>
    );
}

/**
 * Remembers the current page, query included, as this module's location, so
 * the switcher can bring the person back to the same filtered list and open
 * record after a visit to another module.
 */
function ModuleLocationRecorder({
    module,
    tenantSlug,
    userId,
}: {
    module: GrantedModuleId;
    tenantSlug: string;
    userId: string;
}) {
    const pathname = usePathname();
    const search = useSearchParams()?.toString() ?? '';
    useEffect(() => {
        if (!pathname) return;
        rememberModuleLocation(tenantSlug, userId, module, search ? `${pathname}?${search}` : pathname);
    }, [pathname, search, tenantSlug, userId, module]);
    return null;
}
