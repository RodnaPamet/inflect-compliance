'use client';

/**
 * What a set of records holds (Inflect Business P27.1): each kind, where it
 * stands and its totals as the former system states them, what must be put
 * right before signing, and the fingerprint the signature covers.
 */
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useLocale } from 'next-intl';
import { Button } from '@/components/ui/button';
import { buttonVariants } from '@/components/ui/button-variants';
import { Heading } from '@/components/ui/typography';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { formatDate } from '@inflect/ui/lib/format-date';
import { isOpeningKind, MIGRATION_KINDS, type ManifestPart, type MigrationFinding, type MigrationKind } from '@/lib/erp/cutover/migration';
import {
    MIGRATION_STANDING_VARIANT,
    migrationApprovalHref,
    migrationFindingAmounts,
    migrationFindingKey,
    migrationManifestPath,
    migrationMoney,
    migrationStamp,
    migrationStanding,
    migrationTotals,
    type MigrationPackWire,
    type MigrationPartWire,
    type MigrationPreviewWire,
} from '@/lib/erp/cutover/migration-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { useErpT } from '../../_shared/use-erp-ui';

const TOTALS_SHOWN = 4;

/** What must be put right before signing, in words, with the lines, accounts and figures it names. */
export function FindingList({ findings, currency }: { findings: readonly MigrationFinding[]; currency: string }) {
    const t = useErpT();
    const locale = useLocale();
    return (
        <ul className="space-y-compact text-sm" data-testid="erp-migration-findings">
            {findings.map((f, i) => {
                const said = [
                    ...migrationFindingAmounts(f, currency).map((a) => {
                        const amount = migrationMoney(a.value, a.currency, locale);
                        return a.label ? t(`erp.migration.figure.${a.label}`, { amount }) : t('erp.migration.figure.account', { name: a.account, amount });
                    }),
                    ...(f.day ? [t('erp.migration.findings.day', { day: formatDate(f.day) })] : []),
                    ...(f.accounts?.length ? [t('erp.migration.findings.accounts', { names: f.accounts.join(', ') })] : []),
                    ...(f.lines?.length ? [t('erp.migration.findings.lines', { names: f.lines.join(', ') })] : []),
                    ...(f.count ? [t('erp.migration.findings.count', { count: f.count })] : []),
                ];
                return (
                    <ShadedRow as="li" key={`${f.code}:${f.rowKind ?? ''}:${i}`} className="space-y-tight">
                        {f.rowKind && <p className="text-xs text-content-muted">{t(`erp.migration.kind.${f.rowKind}`)}</p>}
                        <p className="text-content-emphasis">{t(`erp.migration.finding.${migrationFindingKey(f.code)}`)}</p>
                        {said.map((s) => <p key={s} className="break-words text-content-muted">{s}</p>)}
                    </ShadedRow>
                );
            })}
        </ul>
    );
}

/** The totals of one kind, the first few at once and the rest one click away. */
export function TotalList({ kind, part, currency }: { kind: MigrationKind; part: ManifestPart; currency: string }) {
    const t = useErpT();
    const locale = useLocale();
    const [all, setAll] = useState(false);
    const totals = migrationTotals(part, currency);
    if (totals.length === 0) return kind === 'PAYROLL_YTD' ? <p className="text-sm text-content-muted">{t('erp.migration.overview.payrollHidden')}</p> : null;
    const shown = all ? totals : totals.slice(0, TOTALS_SHOWN);
    return (
        <>
            <dl className="grid grid-cols-1 gap-tight text-sm tabular-nums sm:grid-cols-2 md:grid-cols-4">
                {shown.map((x) => (
                    <div key={`${x.label}:${x.name ?? ''}`}>
                        <dt className="text-xs text-content-muted">{t(`erp.migration.total.${x.label}`, { name: x.name ?? '' })}</dt>
                        <dd className="text-content-default">
                            {x.currency ? migrationMoney(x.value, x.currency, locale) : x.label === 'firstDay' || x.label === 'lastDay' ? formatDate(x.value) : x.value}
                        </dd>
                    </div>
                ))}
            </dl>
            {totals.length > shown.length && (
                <Button variant="ghost" size="sm" onClick={() => setAll(true)} id={`erp-migration-totals-${kind}`}>
                    {t('erp.migration.action.showAll', { count: totals.length })}
                </Button>
            )}
        </>
    );
}

function KindRow({ kind, part, pack, manifest, onLoad }: { kind: MigrationKind; part: MigrationPartWire | undefined; pack: MigrationPackWire; manifest: ManifestPart | undefined; onLoad: ((kind: MigrationKind) => void) | null }) {
    const t = useErpT();
    const { tenantSlug } = useTenantContext();
    const standing = migrationStanding(part, pack.packStatus);
    const href = part && standing === 'APPROVAL' && pack.packStatus === 'SIGNED' ? migrationApprovalHref(tenantSlug, pack.bookId, part) : null;
    const counts = part && part.rowCount > 0
        ? ([['rows', part.rowCount], ...(pack.packStatus === 'STAGING' ? [] : ([['loaded', part.loaded], ['waiting', part.waiting], ['held', part.held], ['setAside', part.setAside]] as const))] as const).filter(([key, n]) => key === 'rows' || n > 0)
        : [];
    return (
        <ShadedRow as="li" className="space-y-compact" data-testid={`erp-migration-kind-${kind}`}>
            <div className="flex flex-wrap items-center justify-between gap-compact">
                <div className="flex min-w-0 flex-wrap items-center gap-compact">
                    <span className="font-medium text-content-emphasis">{t(`erp.migration.kind.${kind}`)}</span>
                    <StatusBadge variant={MIGRATION_STANDING_VARIANT[standing]}>{t(`erp.migration.standing.${standing}`)}</StatusBadge>
                </div>
                {onLoad && (
                    <Button variant="secondary" size="sm" onClick={() => onLoad(kind)} id={`erp-migration-load-${kind}`}>
                        {t(isOpeningKind(kind) ? 'erp.migration.action.loadTogether' : 'erp.migration.action.load')}
                    </Button>
                )}
                {href && (
                    <Link href={href} prefetch={false} className={buttonVariants({ variant: 'secondary', size: 'sm' })} id={`erp-migration-approve-${kind}`}>
                        {t('erp.migration.action.approve')}
                    </Link>
                )}
            </div>
            {counts.length > 0 && (
                <p className="flex flex-wrap gap-x-default gap-y-tight text-sm text-content-muted">
                    {counts.map(([key, n]) => <span key={key}>{`${t(`erp.migration.counts.${key}`)}: ${n}`}</span>)}
                </p>
            )}
            {manifest && manifest.rowCount > 0 && <TotalList kind={kind} part={manifest} currency={pack.sourceCurrency} />}
        </ShadedRow>
    );
}

export function PackOverview({ pack, onLoad }: { pack: MigrationPackWire; onLoad: (kind: MigrationKind) => void }) {
    const t = useErpT();
    const locale = useLocale();
    const staging = pack.packStatus === 'STAGING';
    const hasRows = pack.parts.some((p) => p.rowCount > 0);
    const preview = useTenantSWR<MigrationPreviewWire>(staging && hasRows && pack.can.read ? migrationManifestPath(pack.id) : null);
    const stamp = migrationStamp(pack);
    const { mutate } = preview;
    useEffect(() => void mutate(), [stamp, mutate]);

    const manifest = pack.manifestJson ?? (staging ? preview.data?.manifest : null) ?? null;
    const fingerprint = pack.manifestHash ?? preview.data?.manifestHash ?? null;
    // The opening goes over as one, so it has one button, on its first kind.
    const opening = pack.can.loadKinds.find(isOpeningKind);
    const loads = (kind: MigrationKind) => (isOpeningKind(kind) ? kind === opening : pack.can.loadKinds.includes(kind));
    // Kinds with records first: a set seldom holds all twelve.
    const kinds = MIGRATION_KINDS.map((kind) => ({ kind, part: pack.parts.find((p) => p.rowKind === kind) }));
    const held = kinds.filter((k) => (k.part?.rowCount ?? 0) > 0);
    const absent = kinds.filter((k) => (k.part?.rowCount ?? 0) === 0);
    return (
        <div className="space-y-section">
            {staging && hasRows && preview.error && <InlineNotice variant="error" id="erp-migration-proof-error">{t('erp.migration.overview.proofFailed')}</InlineNotice>}
            {staging && preview.data && (
                <section className="space-y-compact" aria-labelledby="erp-migration-findings-title">
                    <Heading level={3} id="erp-migration-findings-title">{t('erp.migration.findings.title')}</Heading>
                    {preview.data.findings.length > 0 ? (
                        <FindingList findings={preview.data.findings} currency={pack.sourceCurrency} />
                    ) : (
                        <p className="text-sm text-content-muted">{t('erp.migration.findings.none')}</p>
                    )}
                </section>
            )}
            <section className="space-y-compact" aria-labelledby="erp-migration-kinds-title">
                <Heading level={3} id="erp-migration-kinds-title">{t('erp.migration.overview.kinds')}</Heading>
                {manifest && <p className="text-sm text-content-muted">{t('erp.migration.overview.sourceCurrencyHint', { currency: t(`erp.migration.create.currencyName.${pack.sourceCurrency}`) })}</p>}
                {held.length > 0 && (
                    <ul className="space-y-compact">
                        {held.map(({ kind, part }) => (
                            <KindRow key={kind} kind={kind} part={part} pack={pack} manifest={manifest?.parts.find((p) => p.rowKind === kind)} onLoad={loads(kind) ? onLoad : null} />
                        ))}
                    </ul>
                )}
                {absent.length > 0 && (
                    <p className="text-sm text-content-muted" id="erp-migration-absent">
                        {t('erp.migration.reading.notBrought', { names: absent.map(({ kind }) => t(`erp.migration.kind.${kind}`)).join(', ') })}
                    </p>
                )}
            </section>
            {manifest && fingerprint && (
                <section className="space-y-compact" aria-labelledby="erp-migration-proof-title">
                    <Heading level={3} id="erp-migration-proof-title">{t('erp.migration.overview.proof')}</Heading>
                    <ShadedRow className="space-y-compact text-sm">
                        <div>
                            <p className="text-xs text-content-muted">{t('erp.migration.overview.rounding')}</p>
                            <p className="text-content-default" id="erp-migration-rounding">
                                {Number(manifest.rounding) === 0
                                    ? t('erp.migration.overview.noRounding')
                                    : manifest.roundingAccountCode
                                      ? t('erp.migration.overview.roundingOn', { amount: migrationMoney(manifest.rounding, 'EUR', locale), account: manifest.roundingAccountCode })
                                      : migrationMoney(manifest.rounding, 'EUR', locale)}
                            </p>
                        </div>
                        <div>
                            <p className="text-xs text-content-muted">{t('erp.migration.overview.fingerprint')}</p>
                            <p className="break-all font-mono text-xs text-content-default" id="erp-migration-hash">{fingerprint}</p>
                            <p className="text-xs text-content-muted">{t('erp.migration.overview.fingerprintHint')}</p>
                        </div>
                    </ShadedRow>
                </section>
            )}
        </div>
    );
}
