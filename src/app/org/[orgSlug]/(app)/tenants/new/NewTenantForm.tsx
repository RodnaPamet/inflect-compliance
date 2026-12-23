'use client';

/**
 * Epic O-4 — Tenant creation form (org context).
 *
 * Three fields: name, slug, framework. Only `name` and `slug` are
 * POSTed to `/api/org/{slug}/tenants` (Epic O-2 contract); the
 * framework selection is captured client-side and, on success, sends the
 * user straight to that framework's install page in the new workspace
 * (#4844: it used to land on the frameworks list with an `?install=` hint
 * that page never read). When "Choose later" is selected, we just redirect
 * to the new workspace's dashboard.
 *
 * In an organization that holds modules (Inflect Business P12.3b), the form
 * also lists them, every one chosen by default: leaving one out switches it
 * off for the new workspace, in the creating transaction. In an organization
 * that uses modules on their own (explicit module mode) the framework picker
 * is not offered, since the workspace has no compliance product. Either way,
 * a successful creation shows `NewWorkspaceReview`, the server's review of
 * the access that resulted, and "Open workspace" goes on from there; an
 * organization with neither keeps the direct redirect.
 *
 * The slug is auto-derived from the name on the first keystroke and
 * stops auto-syncing once the user edits it manually — the same
 * UX pattern used in the standard onboarding flow.
 *
 * Validation mirrors the server schema (`CreateOrgTenantInput` in
 * `organization.schemas.ts`) so the user gets fast feedback without a
 * round-trip; the server remains the source of truth.
 */
import { useCallback, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import { cardVariants } from '@/components/ui/card';
import { cn } from '@inflect/ui/lib/cn';

import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Button, buttonVariants } from '@/components/ui/button';
import { TextLink } from '@/components/ui/text-link';
import { Heading } from '@/components/ui/typography';
import { refreshSessionClaims } from '@/lib/auth/refresh-session-claims';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Checkbox } from '@/components/ui/checkbox';
import { financialYearEndOf } from '@/lib/financial-year-end';
import type { GrantedModuleId } from '@/lib/modules/gate';
import type { NewWorkspaceAccessReview } from '@/app-layer/usecases/org-tenants';
import { NewWorkspaceReview } from './NewWorkspaceReview';
import { newWorkspaceLanding } from './new-workspace-ui';

// Only an audit firm's form asks the year end, so its pickers load on demand
// rather than sitting in every organization's First Load JS.
const YearEndPicker = dynamic(() => import('./YearEndPicker'), { ssr: false });

interface Props {
    orgSlug: string;
    /**
     * The organization runs Infleqt Audit (1a): the form opens a client, asks
     * its financial year end, and offers no framework. Given by the server
     * page, which read it with the organization.
     */
    audit?: boolean;
    /**
     * The modules the organization holds (P12.3b), in registry order: each is
     * offered, chosen by default. Empty or absent: no module choice.
     */
    modules?: readonly GrantedModuleId[];
    /**
     * The organization uses modules on their own (explicit module mode): the
     * workspace has no compliance product, so no framework is offered.
     */
    modulesOnly?: boolean;
}

interface FrameworkOption {
    key: string;
    label: string;
    description: string;
}

type OrgTranslate = ReturnType<typeof useTranslations>;

// The framework catalog lives behind a per-tenant context and isn't
// reachable from org-scope, so the picker shows a curated short list
// of the well-known compliance frameworks (matches the catalog used
// on the per-tenant frameworks page). "later" is the no-redirect
// fall-through. Framework names are proper nouns (kept verbatim);
// only "Choose later" + the descriptions are localized.
function buildFrameworkOptions(t: OrgTranslate): FrameworkOption[] {
    return [
        { key: 'later', label: t('newTenant.fwChooseLater'), description: t('newTenant.fwChooseLaterDesc') },
        { key: 'ISO27001', label: 'ISO/IEC 27001', description: t('newTenant.fwIso27001Desc') },
        { key: 'NIS2', label: 'NIS2', description: t('newTenant.fwNis2Desc') },
    ];
}

const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

function slugify(input: string): string {
    return input
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 64);
}

interface FieldErrors {
    name?: string;
    slug?: string;
}

function validate({ name, slug }: { name: string; slug: string }, t: OrgTranslate): FieldErrors {
    const errors: FieldErrors = {};
    const trimmedName = name.trim();
    if (!trimmedName) {
        errors.name = t('newTenant.nameRequired');
    } else if (trimmedName.length > 120) {
        errors.name = t('newTenant.nameTooLong');
    }
    const trimmedSlug = slug.trim();
    if (!trimmedSlug) {
        errors.slug = t('newTenant.slugRequired');
    } else if (!SLUG_RE.test(trimmedSlug)) {
        errors.slug = t('newTenant.slugInvalid');
    }
    return errors;
}

export function NewTenantForm({ orgSlug, audit = false, modules = [], modulesOnly = false }: Props) {
    const router = useRouter();
    const t = useTranslations('org');
    const tm = useTranslations('modules');
    const tYearEnd = useTranslations('financialYearEnd');
    // A module choice and its review are offered only where the organization
    // holds modules or uses them on their own; an audit firm holds none.
    const choosesModules = !audit && modules.length > 0;
    const reviews = !audit && (modules.length > 0 || modulesOnly);
    const offersFramework = !audit && !modulesOnly;
    const [chosenModules, setChosenModules] = useState<readonly GrantedModuleId[]>(modules);
    const [created, setCreated] = useState<{ slug: string; name: string; access: NewWorkspaceAccessReview } | null>(
        null,
    );
    const [opening, setOpening] = useState(false);
    const FRAMEWORK_OPTIONS = useMemo(() => buildFrameworkOptions(t), [t]);
    // An audit firm opens a CLIENT (Infleqt Audit 1a): it gives the client's
    // financial year end, and the workspace starts with no framework (owner
    // decision 23: the auditor installs what the engagement needs).
    const [yearEndMonth, setYearEndMonth] = useState<number | null>(null);
    const [yearEndDay, setYearEndDay] = useState<number | null>(null);
    // Both or neither: a month without a day is not a year end yet.
    const yearEnd = financialYearEndOf(yearEndMonth, yearEndDay);
    const yearEndIncomplete = yearEndMonth !== null && yearEnd === null;

    const [name, setName] = useState('');
    const [slug, setSlug] = useState('');
    const [slugTouched, setSlugTouched] = useState(false);
    const [framework, setFramework] = useState<string>('later');
    const [submitting, setSubmitting] = useState(false);
    const [submitError, setSubmitError] = useState<string | null>(null);
    const [touched, setTouched] = useState<{ name: boolean; slug: boolean }>({
        name: false,
        slug: false,
    });

    const errors = useMemo(() => validate({ name, slug }, t), [name, slug, t]);
    const hasErrors = Boolean(errors.name || errors.slug) || (audit && yearEndIncomplete);

    const onNameChange = useCallback(
        (e: React.ChangeEvent<HTMLInputElement>) => {
            const next = e.target.value;
            setName(next);
            if (!slugTouched) {
                setSlug(slugify(next));
            }
        },
        [slugTouched],
    );

    const onSlugChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
        setSlug(e.target.value);
        setSlugTouched(true);
    }, []);

    const onSubmit = useCallback(
        async (e: React.FormEvent) => {
            e.preventDefault();
            setTouched({ name: true, slug: true });
            if (hasErrors) return;

            setSubmitting(true);
            setSubmitError(null);
            try {
                const res = await fetch(`/api/org/${orgSlug}/tenants`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    credentials: 'same-origin',
                    body: JSON.stringify({
                        name: name.trim(),
                        slug: slug.trim(),
                        ...(audit && yearEnd ? { financialYearEnd: yearEnd } : {}),
                        ...(choosesModules ? { modules: modules.filter((m) => chosenModules.includes(m)) } : {}),
                    }),
                });
                if (!res.ok) {
                    let message = t('newTenant.tenantCreationFailed');
                    try {
                        const body = (await res.json()) as { error?: { message?: string } };
                        if (body?.error?.message) message = body.error.message;
                    } catch {
                        /* response wasn't JSON; keep the generic message */
                    }
                    setSubmitError(message);
                    setSubmitting(false);
                    return;
                }
                const body = (await res.json()) as {
                    tenant: { slug: string; name?: string };
                    access?: NewWorkspaceAccessReview | null;
                };
                const newSlug = body.tenant.slug;
                // Pick up the just-granted OWNER membership in the JWT
                // before navigating into the new tenant (see `refreshSessionClaims`).
                await refreshSessionClaims();
                if (reviews && body.access) {
                    // The review first; "Open workspace" goes on from there.
                    setCreated({ slug: newSlug, name: body.tenant.name ?? name.trim(), access: body.access });
                    setSubmitting(false);
                    return;
                }
                // Straight to installing the chosen framework, or the dashboard.
                router.push(newWorkspaceLanding({ slug: newSlug, access: null, framework, audit }));
            } catch {
                // A network failure's own message ("Failed to fetch") says
                // nothing a person can act on.
                setSubmitError(t('newTenant.unexpectedCreate'));
                setSubmitting(false);
            }
        },
        [orgSlug, name, slug, framework, hasErrors, router, t, audit, yearEnd, choosesModules, modules, chosenModules, reviews],
    );

    const toggleModule = useCallback((m: GrantedModuleId, on: boolean) => {
        setChosenModules((current) => (on ? [...current.filter((c) => c !== m), m] : current.filter((c) => c !== m)));
    }, []);

    if (created) {
        return (
            <div className="max-w-xl mx-auto space-y-section">
                <NewWorkspaceReview
                    orgSlug={orgSlug}
                    workspaceName={created.name}
                    access={created.access}
                    opening={opening}
                    onOpen={() => {
                        setOpening(true);
                        router.push(
                            newWorkspaceLanding({ slug: created.slug, access: created.access, framework, audit }),
                        );
                    }}
                />
            </div>
        );
    }

    return (
        <div className="max-w-xl mx-auto space-y-section">
            <div>
                <TextLink
                    href={`/org/${orgSlug}/tenants`}
                    tone="muted"
                    className="text-sm"
                    data-testid="org-new-tenant-back"
                >
                    <ArrowLeft className="size-4" aria-hidden="true" />
                    {audit ? t('newClient.backToClients') : t('newTenant.backToTenants')}
                </TextLink>
                <Heading level={1} className="mt-3">
                    {audit ? t('newClient.title') : t('newTenant.title')}
                </Heading>
                <p className="text-sm text-content-muted mt-1">
                    {audit ? t('newClient.subtitle') : modulesOnly ? t('newTenant.subtitleModules') : t('newTenant.subtitle')}
                </p>
            </div>

            <form
                onSubmit={onSubmit}
                noValidate
                data-testid="org-new-tenant-form"
                className={cn(cardVariants(), 'space-y-default')}
            >
                <FormField
                    label={t('newTenant.nameLabel')}
                    description={t('newTenant.nameDesc')}
                    error={touched.name ? errors.name : undefined}
                    required
                >
                    <Input
                        name="name"
                        value={name}
                        onChange={onNameChange}
                        onBlur={() => setTouched((t) => ({ ...t, name: true }))}
                        autoComplete="off"
                        autoFocus
                        maxLength={120}
                        placeholder="Acme EU Operations"
                        data-testid="org-new-tenant-name"
                    />
                </FormField>

                <FormField
                    label={t('newTenant.slugLabel')}
                    description={t('newTenant.slugDesc')}
                    error={touched.slug ? errors.slug : undefined}
                    required
                >
                    <Input
                        name="slug"
                        value={slug}
                        onChange={onSlugChange}
                        onBlur={() => setTouched((t) => ({ ...t, slug: true }))}
                        autoComplete="off"
                        maxLength={64}
                        placeholder="acme-eu"
                        data-testid="org-new-tenant-slug"
                    />
                </FormField>

                {/* Elevation PR-8 — fieldset/legend/native-radio cocktail
                    replaced with the canonical <RadioGroup> primitive
                    (Radix-backed). Card-shape labels preserved, but
                    state + a11y now flow through Radix. data-testid
                    naming preserved verbatim — no spec changes. */}
                {audit && (
                    <FormField
                        label={tYearEnd('title')}
                        description={t('newClient.yearEndDesc')}
                        error={yearEndIncomplete ? t('newClient.yearEndIncomplete') : undefined}
                    >
                        <div className="flex flex-wrap items-center gap-tight" id="org-new-client-year-end">
                            <YearEndPicker
                                month={yearEndMonth}
                                day={yearEndDay}
                                onChange={({ month, day }) => {
                                    setYearEndMonth(month);
                                    setYearEndDay(day);
                                }}
                            />
                        </div>
                    </FormField>
                )}

                {choosesModules && (
                    <div className="space-y-tight" data-testid="org-new-tenant-modules">
                        <p className="text-sm font-medium text-content-emphasis">{t('newTenant.modulesLabel')}</p>
                        <p className="text-xs text-content-muted">{t('newTenant.modulesHint')}</p>
                        {modulesOnly && (
                            <p className="text-xs text-content-muted" data-testid="org-new-tenant-modules-only">
                                {t('newTenant.modulesOnlyHint')}
                            </p>
                        )}
                        <div className="space-y-1.5 pt-1">
                            {modules.map((m) => {
                                const id = `org-new-tenant-module-${m}`;
                                const checked = chosenModules.includes(m);
                                return (
                                    <ShadedRow
                                        as="label"
                                        key={m}
                                        htmlFor={id}
                                        interactive
                                        selected={checked}
                                        className="flex items-center gap-compact"
                                    >
                                        <Checkbox
                                            id={id}
                                            size="sm"
                                            checked={checked}
                                            onCheckedChange={(v) => toggleModule(m, v === true)}
                                            data-testid={id}
                                        />
                                        <span className="text-sm font-medium text-content-emphasis">
                                            {tm(`names.${m}`)}
                                        </span>
                                    </ShadedRow>
                                );
                            })}
                        </div>
                    </div>
                )}

                {offersFramework && (
                <div className="space-y-tight" data-testid="org-new-tenant-framework-group">
                    <p className="text-sm font-medium text-content-emphasis">
                        {t('newTenant.startingFramework')}
                    </p>
                    <p className="text-xs text-content-muted">
                        {t('newTenant.frameworkHint')}
                    </p>
                    <RadioGroup
                        value={framework}
                        onValueChange={(v) => setFramework(v as typeof framework)}
                        aria-label={t('newTenant.frameworkAria')}
                        className="space-y-1.5 pt-1"
                    >
                        {FRAMEWORK_OPTIONS.map((opt) => {
                            const id = `org-new-tenant-framework-${opt.key}`;
                            const checked = framework === opt.key;
                            return (
                                <ShadedRow
                                    as="label"
                                    key={opt.key}
                                    htmlFor={id}
                                    interactive
                                    selected={checked}
                                    className="flex items-start gap-compact"
                                >
                                    <RadioGroupItem
                                        id={id}
                                        value={opt.key}
                                        size="sm"
                                        className="mt-0.5"
                                        data-testid={id}
                                    />
                                    <div className="min-w-0">
                                        <p className="text-sm font-medium text-content-emphasis">
                                            {opt.label}
                                        </p>
                                        <p className="text-xs text-content-muted">
                                            {opt.description}
                                        </p>
                                    </div>
                                </ShadedRow>
                            );
                        })}
                    </RadioGroup>
                </div>
                )}

                {submitError && (
                    <p
                        className="text-sm text-content-error"
                        role="alert"
                        data-testid="org-new-tenant-error"
                    >
                        {submitError}
                    </p>
                )}

                {/* `flex-wrap`: at 360 px the two did not fit on one line, and
                    `justify-end` pushed Cancel past the LEFT edge. */}
                <div className="flex flex-wrap items-center justify-end gap-tight pt-2">
                    <Link
                        href={`/org/${orgSlug}/tenants`}
                        className={buttonVariants({ variant: 'ghost', size: 'sm' })}
                        data-testid="org-new-tenant-cancel"
                    >
                        {t('common.cancel')}
                    </Link>
                    <Button
                        type="submit"
                        variant="primary"
                        loading={submitting}
                        disabled={submitting || hasErrors}
                        data-testid="org-new-tenant-submit"
                        text={
                            submitting
                                ? t('newTenant.creating')
                                : audit
                                  ? t('newClient.create')
                                  : t('newTenant.createTenant')
                        }
                    />
                </div>
            </form>
        </div>
    );
}
