'use client';

/* TODO(swr-migration): this file has fetch-on-mount + setState
 * patterns flagged by react-hooks/set-state-in-effect. Each call site
 * carries an inline disable directive; collectively they should
 * migrate to useTenantSWR (Epic 69 shape) so the rule can lift. */

import { useState, useEffect, useCallback } from 'react';
import { useTranslations } from 'next-intl';
import { apiErrorMessage, apiRefusalMessage } from '@/lib/api-error';
import { Card, cardVariants } from '@/components/ui/card';
import { useTenantApiUrl, useTenantHref, usePermissions } from '@/lib/tenant-context-provider';
import { Shield, ExternalLink, Trash2, Save, Eye, EyeOff } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { FormField } from '@/components/ui/form-field';
import { Textarea } from '@/components/ui/textarea';
import { buttonVariants } from '@/components/ui/button-variants';
import { InfoTooltip } from '@/components/ui/tooltip';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ErrorState } from '@/components/ui/error-state';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { PageBreadcrumbs } from '@/components/layout/PageBreadcrumbs';
import { BackAffordance } from '@/components/nav/BackAffordance';
import { IdentityCrossLinks } from '@/components/admin/IdentityCrossLinks';
import { cn } from '@inflect/ui/lib/cn';
import { TOUCH_HIT_AREA_CLASS } from '@inflect/ui/components/ui/hit-area';
import { extractMutationError } from '@/lib/mutations';

interface SsoProvider {
    id: string;
    type: 'SAML' | 'OIDC';
    name: string;
    isEnabled: boolean;
    isEnforced: boolean;
    emailDomains: string[];
    configJson: Record<string, unknown>;
    createdAt: string;
    updatedAt: string;
}

type Tab = 'OIDC' | 'SAML';

// Hoisted to module scope to satisfy react-hooks/static-components.
// Was previously declared inside `SsoAdminPage` and closed over
// `existingProvider`; now takes it as a prop.
/**
 * The config keys each form renders. A save sends back every OTHER key of the
 * stored config unchanged (#5313): a key the form cannot show — an OIDC
 * `discoveryUrl` set through the API, say — was silently dropped from the
 * body, which the server read as a change to whom the provider trusts. An
 * ADMIN was refused every save naming a field the form never showed, and an
 * OWNER's save removed the key and every identity link to the provider.
 * `_jit` is the server's own; it keeps the JIT settings a save leaves out.
 */
const RENDERED_CONFIG_KEYS: Record<'OIDC' | 'SAML', readonly string[]> = {
    OIDC: ['issuer', 'clientId', 'clientSecret', 'scopes'],
    SAML: ['entityId', 'ssoUrl', 'certificate', 'nameIdFormat'],
};

function unrenderedConfig(
    type: 'OIDC' | 'SAML',
    stored: Record<string, unknown> | undefined,
): Record<string, unknown> {
    if (!stored) return {};
    const rendered = new Set([...RENDERED_CONFIG_KEYS[type], '_jit']);
    return Object.fromEntries(Object.entries(stored).filter(([k]) => !rendered.has(k)));
}

function ProviderStatusBadge({ existingProvider }: { existingProvider: SsoProvider | null | undefined }) {
    const t = useTranslations('admin');
    if (!existingProvider) {
        return <StatusBadge variant="neutral">{t('sso.notConfigured')}</StatusBadge>;
    }
    // Enabled first: enforcement applies only to an enabled provider
    // (src/lib/auth/sso-enforcement.ts), so a disabled one that is saved
    // enforced enforces nothing and must not read "Enforced".
    if (!existingProvider.isEnabled) {
        return <StatusBadge variant="error">{t('sso.disabled')}</StatusBadge>;
    }
    if (existingProvider.isEnforced) {
        return <StatusBadge variant="warning">{t('sso.enforced')}</StatusBadge>;
    }
    return <StatusBadge variant="info">{t('sso.enabled')}</StatusBadge>;
}

export default function SsoAdminPage() {
    const t = useTranslations('admin');
    const apiUrl = useTenantApiUrl();
    const tenantHref = useTenantHref();
    const permissions = usePermissions();
    // Every method of /api/t/<slug>/sso, the read included, takes
    // `admin.manage`, while the admin pages open on `admin.view`. Without the
    // key the page neither asks (the refusal would only add an AUTHZ_DENIED
    // row) nor offers a form it could not load or save.
    const canManage = permissions.admin.manage;
    // Setting up a provider, and changing whom it trusts, is Owner-tier
    // (src/lib/auth/sso-trust-fields.ts). The server refuses it either way;
    // this keeps an Admin from filling in fields they cannot save.
    const canChangeTrust = permissions.admin.owner_management;
    const [providers, setProviders] = useState<SsoProvider[]>([]);
    const [tab, setTab] = useState<Tab>('OIDC');
    const [loading, setLoading] = useState(true);
    // A failed read is not "nothing configured": the form is withheld, or a
    // save from it would create a second configuration. `message` is the
    // server's, '' when it gave none.
    const [loadError, setLoadError] = useState<{ message: string } | null>(null);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [success, setSuccess] = useState<string | null>(null);
    const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);

    // ── Form state ──
    const [formName, setFormName] = useState('');
    const [formEmailDomains, setFormEmailDomains] = useState('');
    const [formEnabled, setFormEnabled] = useState(false);
    const [formEnforced, setFormEnforced] = useState(false);
    const [showSecret, setShowSecret] = useState(false);

    // OIDC fields
    const [oidcIssuer, setOidcIssuer] = useState('');
    const [oidcClientId, setOidcClientId] = useState('');
    const [oidcClientSecret, setOidcClientSecret] = useState('');
    const [oidcScopes, setOidcScopes] = useState('openid email profile');

    // SAML fields
    const [samlEntityId, setSamlEntityId] = useState('');
    const [samlSsoUrl, setSamlSsoUrl] = useState('');
    const [samlCertificate, setSamlCertificate] = useState('');
    const [samlNameIdFormat, setSamlNameIdFormat] = useState('');

    const fetchProviders = useCallback(async () => {
        try {
            const res = await fetch(apiUrl('/sso'));
            if (!res.ok) {
                const body = await res.json().catch(() => null);
                setLoadError({ message: apiErrorMessage(body, '') });
                return;
            }
            const data = await res.json();
            setProviders(data);
            setLoadError(null);
        } catch (err) {
            setLoadError({ message: extractMutationError(err, '') });
        } finally {
            setLoading(false);
        }
    }, [apiUrl]);

    useEffect(() => {
        // eslint-disable-next-line react-hooks/set-state-in-effect
        if (canManage) void fetchProviders();
    }, [canManage, fetchProviders]);

    function retryLoad() {
        setLoading(true);
        void fetchProviders();
    }

    // ── Load existing provider into form ──
    const existingProvider = providers.find((p) => p.type === tab);

    useEffect(() => {
        if (existingProvider) {
            // eslint-disable-next-line react-hooks/set-state-in-effect
            setFormName(existingProvider.name);
            setFormEmailDomains(existingProvider.emailDomains.join(', '));
            setFormEnabled(existingProvider.isEnabled);
            setFormEnforced(existingProvider.isEnforced);
            const config = existingProvider.configJson;
            if (existingProvider.type === 'OIDC') {
                setOidcIssuer((config.issuer as string) || '');
                setOidcClientId((config.clientId as string) || '');
                setOidcClientSecret((config.clientSecret as string) || '');
                setOidcScopes(Array.isArray(config.scopes)
                    ? (config.scopes as string[]).join(' ')
                    : 'openid email profile');
            } else {
                setSamlEntityId((config.entityId as string) || '');
                setSamlSsoUrl((config.ssoUrl as string) || '');
                setSamlCertificate((config.certificate as string) || '');
                setSamlNameIdFormat((config.nameIdFormat as string) || '');
            }
        } else {
            resetForm();
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [tab, existingProvider?.id]);

    function resetForm() {
        setFormName('');
        setFormEmailDomains('');
        setFormEnabled(false);
        setFormEnforced(false);
        setOidcIssuer('');
        setOidcClientId('');
        setOidcClientSecret('');
        setOidcScopes('openid email profile');
        setSamlEntityId('');
        setSamlSsoUrl('');
        setSamlCertificate('');
        setSamlNameIdFormat('');
    }

    // ── Save handler ──
    async function handleSave() {
        setError(null);
        setSuccess(null);
        setSaving(true);

        const emailDomains = formEmailDomains
            .split(/[,\s]+/)
            .map((d) => d.trim().toLowerCase())
            .filter(Boolean);

        const kept = unrenderedConfig(tab, existingProvider?.configJson);
        const config = tab === 'OIDC'
            ? {
                ...kept,
                issuer: oidcIssuer,
                clientId: oidcClientId,
                // Sent as shown: the mask, if untouched, tells the server to
                // keep the stored secret (SSO_SECRET_MASK).
                clientSecret: oidcClientSecret,
                scopes: oidcScopes.split(/\s+/).filter(Boolean),
            }
            : {
                ...kept,
                entityId: samlEntityId,
                ssoUrl: samlSsoUrl,
                certificate: samlCertificate,
                ...(samlNameIdFormat && { nameIdFormat: samlNameIdFormat }),
            };

        try {
            const res = await fetch(apiUrl('/sso'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    id: existingProvider?.id,
                    name: formName || `${tab} Provider`,
                    type: tab,
                    isEnabled: formEnabled,
                    isEnforced: formEnforced,
                    emailDomains,
                    config,
                }),
            });

            if (!res.ok) {
                const err = await res.json().catch(() => ({ error: t('sso.unknownError') }));
                setError(apiRefusalMessage(err, t('sso.saveFailed')));
                return;
            }

            setSuccess(t('sso.savedOk'));
            await fetchProviders();
        } catch (err) {
            setError((err as Error).message);
        } finally {
            setSaving(false);
        }
    }

    // ── Delete handler ──
    function handleDelete() {
        if (!existingProvider) return;
        setShowDeleteConfirm(true);
    }

    async function performDelete() {
        if (!existingProvider) return;
        setError(null);
        setSuccess(null);
        try {
            const res = await fetch(apiUrl('/sso'), {
                method: 'DELETE',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ id: existingProvider.id }),
            });
            if (!res.ok) {
                const body = await res.json().catch(() => null);
                setError(apiErrorMessage(body, t('sso.deleteFailed')));
                return;
            }
            resetForm();
            await fetchProviders();
            setSuccess(t('sso.deletedOk'));
        } catch (err) {
            setError((err as Error).message);
        }
    }

    // StatusBadge hoisted to module scope (above) — see comment there.

    function testLoginUrl() {
        if (!existingProvider) return null;
        const tenantSlug = window.location.pathname.split('/')[2];
        const protocol = tab.toLowerCase();
        return `/api/auth/sso/${protocol}/start?tenant=${tenantSlug}&provider=${existingProvider.id}&returnTo=${window.location.pathname}`;
    }

    const header = (
        <div>
            <PageBreadcrumbs
                items={[
                    { label: t('crumb.dashboard'), href: tenantHref('/dashboard') },
                    { label: t('crumb.admin'), href: tenantHref('/admin') },
                    { label: t('sso.crumbSelf') },
                ]}
                className="mb-1"
            />
            <Heading level={1} className="flex items-center gap-tight">
                <Shield className="w-6 h-6 text-[var(--brand-default)]" />
                {t('sso.title')}
            </Heading>
            <p className="text-sm text-content-muted mt-1">
                {t('sso.subtitle')}
            </p>
            <div className="mt-3">
                <IdentityCrossLinks current="sso" />
            </div>
        </div>
    );

    const howItWorks = (
        <div className={cn(cardVariants({ density: 'compact' }), 'border border-border-default/50')}>
            <Heading level={3} className="mb-2">{t('sso.howTitle')}</Heading>
            <ul className="text-xs text-content-muted space-y-1.5">
                <li>• {t('sso.how1')}</li>
                <li>• {t('sso.how2')}</li>
                <li>• {t('sso.how3')}</li>
                <li>• {t('sso.how4')}</li>
            </ul>
        </div>
    );

    if (!canManage) {
        return (
            <div className="space-y-section animate-fadeIn">
                {header}
                <InlineNotice variant="info" id="sso-manage-only">{t('sso.manageOnly')}</InlineNotice>
                {howItWorks}
            </div>
        );
    }

    if (loading) {
        return (
            <div className="space-y-section animate-fadeIn">
                <BackAffordance />
                <PageBreadcrumbs
                    items={[
                        { label: t('crumb.dashboard'), href: tenantHref('/dashboard') },
                        { label: t('crumb.admin'), href: tenantHref('/admin') },
                        { label: t('sso.crumbSelf') },
                    ]}
                    className="mb-1"
                />
                <Heading level={2}>{t('sso.loading')}</Heading>
                <Card className="space-y-default">
                    <div className="h-4 bg-bg-elevated/60 rounded w-1/3 animate-pulse" />
                    <div className="h-4 bg-bg-elevated/60 rounded w-2/3 animate-pulse" />
                    <div className="h-4 bg-bg-elevated/60 rounded w-1/2 animate-pulse" />
                </Card>
            </div>
        );
    }

    if (loadError) {
        return (
            <div className="space-y-section animate-fadeIn">
                {header}
                <Card>
                    <ErrorState
                        title={t('sso.loadFailed')}
                        description={loadError.message || undefined}
                        onRetry={retryLoad}
                        data-testid="sso-load-error"
                    />
                </Card>
            </div>
        );
    }

    return (
        <div className="space-y-section animate-fadeIn">
            {header}

            {/* Protocol tabs — Epic 60 ToggleGroup. `id` on each option
                preserves `#sso-tab-oidc` / `#sso-tab-saml` DOM anchors
                for any future E2E selector use. */}
            <div className="flex items-center gap-tight">
                <ToggleGroup
                    ariaLabel={t('sso.protocolAria')}
                    options={[
                        { value: 'OIDC', label: 'OIDC', id: 'sso-tab-oidc' },
                        { value: 'SAML', label: 'SAML 2.0', id: 'sso-tab-saml' },
                    ]}
                    selected={tab}
                    selectAction={(v) => setTab(v as 'OIDC' | 'SAML')}
                />
                <div className="ml-auto">
                    <ProviderStatusBadge existingProvider={existingProvider} />
                </div>
            </div>

            {/* Messages */}
            {error && (
                <InlineNotice variant="error" id="sso-error">{error}</InlineNotice>
            )}
            {success && (
                <InlineNotice variant="success" id="sso-success">{success}</InlineNotice>
            )}

            {/* Config form */}
            <div className={cardVariants()}>
                <Heading level={2} className="mb-4">{t('sso.configHeading', { tab })}</Heading>

                {!canChangeTrust && (
                    <InlineNotice variant="info" className="mb-4" id="sso-trust-owner-only">
                        {existingProvider ? t('sso.trustOwnerOnly') : t('sso.setupOwnerOnly')}
                    </InlineNotice>
                )}
                {canChangeTrust && existingProvider && (
                    <p className="text-xs text-content-subtle mb-4" id="sso-trust-change-hint">
                        {t('sso.trustChangeUnlinks')}
                    </p>
                )}

                <div className="grid grid-cols-1 md:grid-cols-2 gap-default">
                    {/* Provider name */}
                    <FormField label={t('sso.providerName')}>
                        <Input
                            id="sso-name"
                            value={formName}
                            onChange={(e) => setFormName(e.target.value)}
                            placeholder={tab === 'OIDC' ? t('sso.providerNameOidc') : t('sso.providerNameSaml')}
                            className="w-full"
                        />
                    </FormField>

                    {/* Email domains */}
                    <FormField label={t('sso.emailDomains')} description={t('sso.commaSeparated')}>
                        <Input
                            id="sso-domains"
                            disabled={!canChangeTrust}
                            value={formEmailDomains}
                            onChange={(e) => setFormEmailDomains(e.target.value)}
                            placeholder="acme.com, acme.io"
                            className="w-full"
                        />
                    </FormField>
                </div>

                {/* Protocol-specific fields */}
                {tab === 'OIDC' ? (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-default mt-4">
                        <FormField label={t('sso.issuerUrl')}>
                            <Input
                                id="sso-oidc-issuer"
                                disabled={!canChangeTrust}
                                value={oidcIssuer}
                                onChange={(e) => setOidcIssuer(e.target.value)}
                                placeholder="https://login.example.com"
                                className="w-full"
                            />
                        </FormField>
                        <FormField label={t('sso.clientId')}>
                            <Input
                                id="sso-oidc-client-id"
                                disabled={!canChangeTrust}
                                value={oidcClientId}
                                onChange={(e) => setOidcClientId(e.target.value)}
                                placeholder={t('sso.clientIdPlaceholder')}
                                className="w-full"
                            />
                        </FormField>
                        {/* The reveal button sits over the field from outside
                            FormField, which labels its one child: the input. */}
                        <div className="relative">
                            <FormField label={t('sso.clientSecret')}>
                                <input
                                    id="sso-oidc-client-secret"
                                    type={showSecret ? 'text' : 'password'}
                                    value={oidcClientSecret}
                                    onChange={(e) => setOidcClientSecret(e.target.value)}
                                    placeholder="client-secret"
                                    className="input w-full pr-10"
                                />
                            </FormField>
                            <button
                                type="button"
                                aria-label={showSecret ? t('sso.hideSecret') : t('sso.showSecret')}
                                onClick={() => setShowSecret(!showSecret)}
                                // A 16px eye in the field: 44px to a finger (it is already
                                // `absolute`, which the hit area positions against).
                                className={cn('absolute right-3 bottom-2.5 text-content-muted hover:text-content-emphasis', TOUCH_HIT_AREA_CLASS)}
                            >
                                {showSecret ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                            </button>
                        </div>
                        <FormField label={t('sso.scopes')}>
                            <Input
                                id="sso-oidc-scopes"
                                value={oidcScopes}
                                onChange={(e) => setOidcScopes(e.target.value)}
                                placeholder="openid email profile"
                                className="w-full"
                            />
                        </FormField>
                    </div>
                ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-default mt-4">
                        <FormField label={t('sso.entityId')}>
                            <Input
                                id="sso-saml-entity-id"
                                disabled={!canChangeTrust}
                                value={samlEntityId}
                                onChange={(e) => setSamlEntityId(e.target.value)}
                                placeholder="https://idp.example.com"
                                className="w-full"
                            />
                        </FormField>
                        <FormField label={t('sso.ssoUrl')}>
                            <Input
                                id="sso-saml-sso-url"
                                disabled={!canChangeTrust}
                                value={samlSsoUrl}
                                onChange={(e) => setSamlSsoUrl(e.target.value)}
                                placeholder="https://idp.example.com/saml/sso"
                                className="w-full"
                            />
                        </FormField>
                        <FormField label={t('sso.certificate')} className="md:col-span-2">
                            <Textarea
                                id="sso-saml-certificate"
                                disabled={!canChangeTrust}
                                value={samlCertificate}
                                onChange={(e) => setSamlCertificate(e.target.value)}
                                placeholder="MIICzjCCAb..."
                                rows={3}
                                className="w-full font-mono text-xs"
                            />
                        </FormField>
                        <FormField label={t('sso.nameIdFormat')} hint={t('sso.nameIdTooltip')}>
                            <Input
                                id="sso-saml-nameid"
                                value={samlNameIdFormat}
                                onChange={(e) => setSamlNameIdFormat(e.target.value)}
                                placeholder="urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress"
                                className="w-full text-xs"
                            />
                        </FormField>
                        <FormField label={t('sso.acsUrl')}>
                            <Input
                                id="sso-saml-acs-url"
                                readOnly
                                value={typeof window !== 'undefined'
                                    ? `${window.location.origin}/api/auth/sso/saml/callback`
                                    : '/api/auth/sso/saml/callback'}
                                className="w-full text-xs text-content-subtle cursor-not-allowed"
                            />
                        </FormField>
                    </div>
                )}

                {/* Toggles */}
                <div className="flex items-center gap-section mt-6 pt-4 border-t border-border-default/50">
                    <label className="flex items-center gap-tight cursor-pointer pointer-coarse:min-h-11">
                        <Checkbox
                            checked={formEnabled}
                            onCheckedChange={(next) => setFormEnabled(next === true)}
                            id="sso-enabled"
                        />
                        <span className="text-sm text-content-emphasis">{t('sso.enableSso')}</span>
                    </label>
                    <label className="flex items-center gap-tight cursor-pointer pointer-coarse:min-h-11">
                        <Checkbox
                            checked={formEnforced}
                            onCheckedChange={(next) => setFormEnforced(next === true)}
                            id="sso-enforced"
                        />
                        <span className="text-sm text-content-emphasis">{t('sso.enforceSso')}</span>
                        <span className="text-xs text-content-subtle">{t('sso.enforceHint')}</span>
                        <InfoTooltip
                            aria-label={t('sso.enforceAria')}
                            iconClassName="h-3.5 w-3.5"
                            content={t('sso.enforceTooltip')}
                        />
                    </label>
                </div>

                {formEnforced && (
                    <InlineNotice variant="warning" className="mt-3">
                        {t('sso.enforcedNotice')}
                    </InlineNotice>
                )}

                {/* Actions */}
                <div className="flex items-center gap-tight mt-6">
                    <Button
                        variant="primary"
                        onClick={handleSave}
                        disabled={saving || (!existingProvider && !canChangeTrust)}
                        loading={saving}
                        id="sso-save-btn"
                    >
                        <Save className="w-3.5 h-3.5" />
                        {saving ? t('sso.saving') : t('sso.saveConfig')}
                    </Button>

                    {existingProvider && existingProvider.isEnabled && (
                        <a
                            href={testLoginUrl() || '#'}
                            target="_blank"
                            rel="noopener noreferrer"
                            className={buttonVariants({ variant: 'secondary' })}
                            id="sso-test-btn"
                        >
                            <ExternalLink className="w-3.5 h-3.5" />
                            {t('sso.testLogin')}
                        </a>
                    )}

                    {existingProvider && (
                        <Button
                            variant="destructive"
                            onClick={handleDelete}
                            className="ml-auto"
                            id="sso-delete-btn"
                        >
                            <Trash2 className="w-3.5 h-3.5" />
                            {t('sso.delete')}
                        </Button>
                    )}
                </div>
            </div>

            {/* Info card */}
            {howItWorks}
            <ConfirmDialog
                showModal={showDeleteConfirm}
                setShowModal={setShowDeleteConfirm}
                tone="danger"
                title={t('sso.deleteTitle')}
                description={t('sso.deleteDesc')}
                confirmLabel={t('sso.deleteConfirm')}
                onConfirm={performDelete}
            />
        </div>
    );
}
