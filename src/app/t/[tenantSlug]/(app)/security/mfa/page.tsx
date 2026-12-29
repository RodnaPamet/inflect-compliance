'use client';
/* TODO(swr-migration): this file has fetch-on-mount + setState
 * patterns flagged by react-hooks/set-state-in-effect. Each call site
 * carries an inline disable directive; collectively they should
 * migrate to useTenantSWR (Epic 69 shape) so the rule can lift. */

import { formatDate } from '@inflect/ui/lib/format-date';
import { apiErrorMessage } from '@/lib/api-error';
import { MFA_CHALLENGE_REQUIRED } from '@/lib/auth/mfa-refusals';
import { sanitizeRedirectPath } from '@/lib/auth/redirect-path';
import { addPasskey, browserHasPasskeys } from '@/lib/auth/passkey-client';
import { refreshSessionCookie } from '@/lib/auth/refresh-session-cookie';
import { Card, cardVariants } from '@/components/ui/card';
import { StatusBadge } from '@/components/ui/status-badge';
import { cn } from '@inflect/ui/lib/cn';

import { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useTenantApiUrl, useTenantHref } from '@/lib/tenant-context-provider';
import { Button } from '@/components/ui/button';
import { ShieldCheck, Fingerprint, QrCode, Copy, CheckCircle, XCircle, Trash2, AlertTriangle, X } from 'lucide-react';
import { useToast } from '@inflect/ui/components/ui/hooks/use-toast';
import { useCopyToClipboard } from '@/components/ui/hooks';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Heading } from '@/components/ui/typography';
import { PhonePasskey } from '@/components/auth/PhonePasskey';
import { TotpQrCode } from '@/components/auth/TotpQrCode';
import { BackAffordance } from '@/components/nav/BackAffordance';
import { PasskeyList, type PasskeyRow } from './PasskeyList';

/** `MfaPolicy`, each labelled under `admin.security.policy.<value>.label`. */
const POLICY_VALUES = ['DISABLED', 'OPTIONAL', 'REQUIRED'] as const;

interface MfaStatus {
    isEnrolled: boolean;
    isVerified: boolean;
    enrolledAt: string | null;
    verifiedAt: string | null;
    tenantMfaPolicy: string;
    mfaRequired: boolean;
    lastFactorStays: boolean;
    passkeys: PasskeyRow[];
    passkeysAvailable: boolean;
}

interface EnrollmentResult {
    otpauthUrl: string;
    secret: string;
    enrollmentId: string;
}

type Step = 'status' | 'enrolling' | 'verifying';

export default function UserMfaPage() {
    const t = useTranslations('mfa');
    // The policy's own labels, as the workspace security page shows them (#4646).
    const tPolicy = useTranslations('admin.security.policy');
    const policyLabel = (policy: string) =>
        POLICY_VALUES.includes(policy as (typeof POLICY_VALUES)[number])
            ? tPolicy(`${policy as (typeof POLICY_VALUES)[number]}.label`)
            : policy;
    const apiUrl = useTenantApiUrl();
    const tenantHref = useTenantHref();
    // Set by the sign-in challenge, which sends somebody not yet enrolled here:
    // the page they were on their way to.
    const next = useSearchParams()?.get('next') ?? null;
    const [status, setStatus] = useState<MfaStatus | null>(null);
    const [step, setStep] = useState<Step>('status');
    const [enrollment, setEnrollment] = useState<EnrollmentResult | null>(null);
    const [code, setCode] = useState('');
    const [error, setError] = useState<string | null>(null);
    // The last refusal is one the workspace's MFA challenge lifts.
    const [codeFirst, setCodeFirst] = useState(false);
    const [success, setSuccess] = useState<string | null>(null);
    const [loading, setLoading] = useState(true);
    const [submitting, setSubmitting] = useState(false);
    const [showRemoveConfirm, setShowRemoveConfirm] = useState(false);
    const [passkeyBusy, setPasskeyBusy] = useState(false);
    const [passkeyToRemove, setPasskeyToRemove] = useState<string | null>(null);
    const { copy, copied } = useCopyToClipboard({ timeout: 2500 });
    const toast = useToast();

    const fetchStatus = useCallback(async () => {
        try {
            const res = await fetch(apiUrl('/security/mfa/enroll'));
            if (res.ok) {
                setStatus(await res.json());
            } else {
                // A refused status read used to render a blank page: no
                // status card and no word why (#5313).
                const data = await res.json().catch(() => null);
                setError(apiErrorMessage(data, t('loadFailed')));
            }
        } catch {
            setError(t('loadFailed'));
        } finally {
            setLoading(false);
        }
    }, [apiUrl, t]);

    // eslint-disable-next-line react-hooks/set-state-in-effect
    useEffect(() => { void fetchStatus(); }, [fetchStatus]);

    const startEnroll = async () => {
        setSubmitting(true);
        setError(null);
        setCodeFirst(false);
        try {
            const res = await fetch(apiUrl('/security/mfa/enroll/start'), { method: 'POST' });
            if (!res.ok) {
                showRefusal(await res.json().catch(() => null), t('startFailed'));
                return;
            }
            const data = await res.json();
            setEnrollment(data);
            setStep('enrolling');
        } catch {
            setError(t('enrollFailed'));
        } finally {
            setSubmitting(false);
        }
    };

    // The server counted the factor just proved as this session's MFA pass. The
    // edge reads the pass from the cookie, so rewrite it before anything else,
    // then carry on with the sign-in it held up. True when leaving the page.
    const carryOnSigningIn = async () => {
        await refreshSessionCookie();
        if (!next) return false;
        window.location.href = sanitizeRedirectPath(next);
        return true;
    };

    // A refusal the workspace's MFA challenge lifts offers the way there.
    const showRefusal = (body: unknown, fallback: string) => {
        setError(apiErrorMessage(body, fallback));
        const details = (body as { error?: { details?: { reason?: unknown } } } | null)?.error?.details;
        setCodeFirst(details?.reason === MFA_CHALLENGE_REQUIRED);
    };

    const addAPasskey = async () => {
        setPasskeyBusy(true);
        setError(null);
        setCodeFirst(false);
        setSuccess(null);
        try {
            const outcome = await addPasskey(apiUrl);
            if (outcome.ok) {
                if (await carryOnSigningIn()) return;
                setSuccess(t('passkeyAdded'));
                await fetchStatus();
            } else if (outcome.why === 'refused') {
                showRefusal(outcome.body, t('passkeyFailed'));
            } else {
                setError(t(outcome.why === 'alreadyAdded' ? 'passkeyAlreadyAdded' : 'passkeyCancelled'));
            }
        } catch {
            setError(t('passkeyFailed'));
        } finally {
            setPasskeyBusy(false);
        }
    };

    const passkeyOnPhoneAdded = async () => {
        setError(null);
        setCodeFirst(false);
        if (await carryOnSigningIn()) return;
        setSuccess(t('passkeyAdded'));
        await fetchStatus();
    };

    const removeAPasskey = async (id: string) => {
        setPasskeyBusy(true);
        setError(null);
        setCodeFirst(false);
        setSuccess(null);
        try {
            const res = await fetch(apiUrl(`/security/mfa/enroll/passkeys/${id}`), { method: 'DELETE' });
            if (res.ok) {
                setSuccess(t('passkeyRemoved'));
                await fetchStatus();
            } else {
                showRefusal(await res.json().catch(() => null), t('passkeyRemoveFailed'));
            }
        } catch {
            setError(t('passkeyRemoveFailed'));
        } finally {
            setPasskeyBusy(false);
        }
    };

    const verifyCode = async () => {
        if (code.length !== 6 || !/^\d{6}$/.test(code)) {
            setError(t('invalidCodeFormat'));
            return;
        }
        setSubmitting(true);
        setError(null);
        try {
            const res = await fetch(apiUrl('/security/mfa/enroll/verify'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ code }),
            });
            const data = await res.json();
            if (data.success) {
                if (await carryOnSigningIn()) return;
                setSuccess(t('enrolledSuccess'));
                setStep('status');
                setEnrollment(null);
                setCode('');
                await fetchStatus();
            } else {
                setError(apiErrorMessage(data, t('invalidCodeRetry')));
            }
        } catch {
            setError(t('verifyFailed2'));
        } finally {
            setSubmitting(false);
        }
    };

    const removeMfa = () => setShowRemoveConfirm(true);

    const performRemoveMfa = async () => {
        setSubmitting(true);
        setError(null);
        setCodeFirst(false);
        try {
            const res = await fetch(apiUrl('/security/mfa/enroll'), { method: 'DELETE' });
            if (res.ok) {
                setSuccess(t('removedSuccess'));
                await fetchStatus();
                setTimeout(() => setSuccess(null), 3000);
            } else {
                // A refused removal (the workspace requires MFA, say) used to
                // do nothing at all: no message, and the factor still on.
                showRefusal(await res.json().catch(() => null), t('removeFailed'));
            }
        } catch {
            setError(t('removeFailed'));
        } finally {
            setSubmitting(false);
        }
    };

    const copySecret = async () => {
        if (!enrollment) return;
        const ok = await copy(enrollment.secret);
        if (ok) {
            toast.success(t('keyCopied'));
        } else {
            toast.error(t('copyFailed'));
        }
    };

    if (loading) {
        return (
            <div className="space-y-section animate-fadeIn">
                <Heading level={2} className="flex items-center gap-tight">
                    <ShieldCheck className="w-6 h-6 text-[var(--brand-default)]" />
                    {t('loadingTitle')}
                </Heading>
                <Card>
                    <div className="animate-pulse space-y-default">
                        <div className="h-4 bg-bg-elevated rounded w-1/3" />
                        <div className="h-20 bg-bg-elevated rounded w-full" />
                    </div>
                </Card>
            </div>
        );
    }

    const passkeys = status?.passkeys ?? [];
    const enrolled = !!status && (status.isVerified || passkeys.length > 0);
    // The server keeps the last factor where one is required, always for a
    // Client, so its removal is not offered.
    const factorCount = (status?.isVerified ? 1 : 0) + passkeys.length;
    const mayRemove = !!status && (!status.lastFactorStays || factorCount > 1);
    const offersPasskey = !!status?.passkeysAvailable && browserHasPasskeys();

    return (
        <div className="space-y-section animate-fadeIn max-w-2xl">
            <BackAffordance />
            <Heading level={1} className="flex items-center gap-tight">
                <ShieldCheck className="w-6 h-6 text-[var(--brand-default)]" />
                {t('pageTitle')}
            </Heading>

            {error && (
                <div className={cn(cardVariants({ density: 'compact' }), 'border border-border-error bg-bg-error flex items-center gap-tight')}>
                    <XCircle className="w-4 h-4 text-content-error shrink-0" />
                    <span className="text-sm text-content-error">
                        {error}
                        {codeFirst && (
                            <>
                                {' '}
                                <Link
                                    href={`${tenantHref('/auth/mfa')}?next=${encodeURIComponent(tenantHref('/security/mfa'))}`}
                                    className="font-medium underline"
                                >
                                    {t('enterCodeFirst')}
                                </Link>
                            </>
                        )}
                    </span>
                    <button onClick={() => setError(null)} className="ml-auto text-xs text-content-muted hover:text-content-emphasis">
                        <X className="w-4 h-4" />
                    </button>
                </div>
            )}

            {success && (
                <div className={cn(cardVariants({ density: 'compact' }), 'border border-border-success bg-bg-success flex items-center gap-tight')}>
                    <CheckCircle className="w-4 h-4 text-content-success shrink-0" />
                    <span className="text-sm text-content-success">{success}</span>
                </div>
            )}

            {/* Status Card */}
            {step === 'status' && status && (
                <div className={cn(cardVariants(), 'space-y-default')}>
                    <div className="flex items-center justify-between">
                        <div>
                            <Heading level={2}>{t('statusTitle')}</Heading>
                            <p className="text-sm text-content-muted mt-1">
                                {t('tenantPolicy')} <span className="font-medium text-content-default">{policyLabel(status.tenantMfaPolicy)}</span>
                            </p>
                        </div>
                        <div>
                            {/* Roadmap-2 PR-7 — canonical StatusBadge
                                replaces the hand-rolled enrolment
                                pill. CheckCircle stays inline as
                                an icon-prefix because the badge
                                doesn't own iconography; future PR
                                may extend StatusBadge to take an
                                `icon` slot. */}
                            {enrolled ? (
                                <StatusBadge variant="success">
                                    <CheckCircle className="w-3.5 h-3.5" aria-hidden="true" />
                                    {t('enrolled')}
                                </StatusBadge>
                            ) : (
                                <StatusBadge variant="neutral">
                                    {t('notEnrolled')}
                                </StatusBadge>
                            )}
                        </div>
                    </div>

                    {status.isVerified && status.verifiedAt && (
                        <p className="text-xs text-content-subtle">
                            {t('enrolledSince', { date: formatDate(status.verifiedAt) })}
                        </p>
                    )}

                    {status.mfaRequired && !enrolled && (
                        <div className="p-3 rounded-lg border border-border-warning bg-bg-warning flex items-start gap-tight">
                            <AlertTriangle className="w-4 h-4 text-content-warning mt-0.5 shrink-0" />
                            <p className="text-sm text-content-warning">
                                {t('orgRequires')}
                            </p>
                        </div>
                    )}

                    {offersPasskey && (
                        <p className="text-sm text-content-muted">{t('passkeyHint')}</p>
                    )}

                    <div className="flex flex-wrap gap-tight pt-2">
                        {!status.isVerified && (
                            <Button
                                variant={enrolled ? 'secondary' : 'primary'}
                                onClick={startEnroll}
                                disabled={submitting || passkeyBusy}
                                id="mfa-enroll-btn"
                                icon={<QrCode className="w-4 h-4" />}
                            >
                                {submitting ? t('starting') : t('setUpApp')}
                            </Button>
                        )}
                        {offersPasskey && (
                            <Button
                                variant="secondary"
                                onClick={addAPasskey}
                                disabled={submitting || passkeyBusy}
                                id="mfa-add-passkey-btn"
                                icon={<Fingerprint className="w-4 h-4" />}
                            >
                                {passkeyBusy ? t('addingPasskey') : t('addPasskey')}
                            </Button>
                        )}
                        {status.isVerified && mayRemove && (
                            <Button
                                variant="destructive"
                                onClick={removeMfa}
                                disabled={submitting}
                                id="mfa-remove-btn"
                                icon={<Trash2 className="w-4 h-4" />}
                            >
                                {t('removeApp')}
                            </Button>
                        )}
                    </div>

                    {status.passkeysAvailable && (
                        <PhonePasskey
                            use="enroll"
                            disabled={submitting || passkeyBusy}
                            onDone={passkeyOnPhoneAdded}
                            onRefused={(body) => showRefusal(body, t('passkeyFailed'))}
                        />
                    )}
                </div>
            )}

            {step === 'status' && passkeys.length > 0 && (
                <PasskeyList
                    passkeys={passkeys}
                    onRemove={mayRemove ? setPasskeyToRemove : null}
                    busy={submitting || passkeyBusy}
                />
            )}

            {/* Enrollment Step: Show Secret + QR */}
            {step === 'enrolling' && enrollment && (
                <div className={cn(cardVariants(), 'space-y-default')}>
                    <div>
                        <Heading level={2} className="mb-1">{t('setUpAuthTitle')}</Heading>
                        <p className="text-sm text-content-muted">
                            {t('step1')}
                        </p>
                        <p className="text-sm text-content-muted">
                            {t('step2')}
                        </p>
                    </div>

                    {/* The otpauth URI as a QR code. White in both themes:
                        scanners read dark modules on a light ground. */}
                    <div className="flex flex-col items-center gap-default py-4">
                        <div className="bg-white p-4 rounded-lg">
                            <TotpQrCode value={enrollment.otpauthUrl} alt={t('qrCodeAlt')} />
                        </div>
                        <p className="text-xs text-content-subtle">
                            {t('cannotScan')}
                        </p>
                    </div>

                    {/* Setup Key */}
                    <div className="p-4 rounded-lg border border-border-default bg-bg-default/50">
                        <label className="text-xs text-content-muted block mb-1">{t('setupKey')}</label>
                        <div className="flex items-center gap-tight">
                            <code className="text-sm font-mono text-[var(--brand-muted)] tracking-wider break-all flex-1">
                                {enrollment.secret}
                            </code>
                            <Button
                                variant="secondary"
                                size="xs"
                                className="shrink-0"
                                onClick={copySecret}
                                icon={copied ? <CheckCircle className="w-3.5 h-3.5 text-content-success" /> : <Copy className="w-3.5 h-3.5" />}
                            >
                                {copied ? t('copied') : t('copy')}
                            </Button>
                        </div>
                    </div>

                    {/* Verification */}
                    <div>
                        <Heading level={3} className="mb-2">
                            {t('step3')}
                        </Heading>
                        <div className="flex gap-tight">
                            <input
                                type="text"
                                inputMode="numeric"
                                maxLength={6}
                                placeholder="000000"
                                aria-label={t('codeLabel')}
                                value={code}
                                onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                                className="input text-center text-lg font-mono tracking-[0.3em] w-full sm:w-40"
                                id="mfa-code-input"
                                autoFocus
                            />
                            <Button
                                variant="primary"
                                onClick={verifyCode}
                                disabled={submitting || code.length !== 6}
                                id="mfa-verify-btn"
                            >
                                {submitting ? t('verifying') : t('verifyEnable')}
                            </Button>
                        </div>
                    </div>

                    <button
                        onClick={() => { setStep('status'); setEnrollment(null); setCode(''); }}
                        className="text-xs text-content-subtle hover:text-content-default transition"
                    >
                        {t('cancelEnrollment')}
                    </button>
                </div>
            )}
            <ConfirmDialog
                showModal={showRemoveConfirm}
                setShowModal={setShowRemoveConfirm}
                tone="danger"
                title={t('removeAppConfirmTitle')}
                description={t('removeAppConfirmDesc')}
                confirmLabel={t('removeApp')}
                onConfirm={performRemoveMfa}
            />
            <ConfirmDialog
                showModal={passkeyToRemove !== null}
                setShowModal={() => setPasskeyToRemove(null)}
                tone="danger"
                title={t('removePasskeyConfirmTitle')}
                description={t('removePasskeyConfirmDesc')}
                confirmLabel={t('removePasskey')}
                onConfirm={async () => {
                    if (passkeyToRemove) await removeAPasskey(passkeyToRemove);
                }}
            />
        </div>
    );
}
