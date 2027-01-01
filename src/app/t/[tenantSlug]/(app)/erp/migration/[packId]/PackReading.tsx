'use client';

/**
 * What was signed against what ERP holds (Inflect Business P27.1), kind by
 * kind, each difference in words. An accepted set shows the comparison it was
 * accepted on, which is kept with it.
 */
import { useEffect } from 'react';
import { useLocale } from 'next-intl';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Skeleton } from '@/components/ui/skeleton';
import { StatusBadge } from '@/components/ui/status-badge';
import type { MigrationDifference, MigrationReadingPart } from '@/lib/erp/cutover/migration';
import {
    MIGRATION_READING_VARIANT,
    migrationDifferenceKey,
    migrationMoney,
    migrationOutcomeKey,
    migrationPackPath,
    migrationPlace,
    migrationStamp,
    type MigrationPackWire,
    type MigrationReadingWire,
} from '@/lib/erp/cutover/migration-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useErpT } from '../../_shared/use-erp-ui';

function DifferenceLine({ difference: d }: { difference: MigrationDifference }) {
    const t = useErpT();
    const locale = useLocale();
    const place = migrationPlace(d.key);
    // Amounts are compared in euro; a quantity is a plain number.
    const said = (value: string) => (d.code === 'AMOUNT_DIFFERS' ? migrationMoney(value, 'EUR', locale) : value);
    const parts = [
        place && t(`erp.migration.place.${place.place}`, { name: place.name }),
        d.expected !== undefined && t('erp.migration.reading.expected', { value: said(d.expected) }),
        d.found !== undefined && t('erp.migration.reading.found', { value: said(d.found) }),
    ].filter(Boolean);
    return (
        <li>
            <p className="text-content-error">{t(`erp.migration.difference.${migrationDifferenceKey(d.code)}`)}</p>
            {parts.length > 0 && <p className="break-words tabular-nums text-content-muted">{parts.join(' · ')}</p>}
        </li>
    );
}

/** What the rows a person left out come to, and whether the opening still holds it. */
export function SetAsideLines({ part }: { part: MigrationReadingPart }) {
    const t = useErpT();
    const locale = useLocale();
    const value = part.setAsideValue;
    if (!value) return null;
    return (
        <div className="text-content-muted">
            {value.amounts === null && <p>{t('erp.migration.reading.asideHidden')}</p>}
            {Object.entries(value.amounts ?? {}).map(([name, amount]) => (
                <p key={name} className="tabular-nums">{t('erp.migration.reading.asideAmount', { name, amount: migrationMoney(amount, 'EUR', locale) })}</p>
            ))}
            {value.inOpening && <p className="text-content-warning">{t('erp.migration.reading.asideInOpening')}</p>}
        </div>
    );
}

function ReadingRow({ part }: { part: MigrationReadingPart }) {
    const t = useErpT();
    const counts = ([['signed', part.signed], ['loaded', part.loaded], ['waiting', part.waiting], ['held', part.held], ['setAside', part.setAside]] as const).filter(([key, n]) => key === 'signed' || key === 'loaded' || n > 0);
    return (
        <ShadedRow as="li" className="space-y-compact text-sm" data-testid={`erp-migration-reading-${part.rowKind}`}>
            <div className="flex flex-wrap items-center gap-compact">
                <span className="font-medium text-content-emphasis">{t(`erp.migration.kind.${part.rowKind}`)}</span>
                <StatusBadge variant={MIGRATION_READING_VARIANT[part.state]}>{t(`erp.migration.reading.state.${part.state}`)}</StatusBadge>
            </div>
            <p className="flex flex-wrap gap-x-default gap-y-tight text-content-muted">
                {counts.map(([key, n]) => <span key={key}>{`${t(`erp.migration.counts.${key}`)}: ${n}`}</span>)}
            </p>
            {Object.entries(part.heldByCode ?? {}).map(([code, count]) => (
                <p key={code} className="text-content-muted">{t('erp.migration.reading.heldFor', { count, name: t(`erp.migration.outcome.${migrationOutcomeKey(code)}`) })}</p>
            ))}
            {Object.entries(part.setAsideByCode ?? {}).map(([code, count]) => (
                <p key={code} className="text-content-muted">{t('erp.migration.reading.setAsideFor', { count, name: t(`erp.migration.setAsideCode.${code}`) })}</p>
            ))}
            <SetAsideLines part={part} />
            {part.differences.length > 0 && (
                <ul className="space-y-compact">
                    {part.differences.map((d, i) => <DifferenceLine key={`${d.code}:${d.key ?? ''}:${i}`} difference={d} />)}
                </ul>
            )}
        </ShadedRow>
    );
}

export function PackReading({ pack }: { pack: MigrationPackWire }) {
    const t = useErpT();
    const signed = pack.packStatus === 'SIGNED';
    const read = useTenantSWR<MigrationReadingWire>(signed && pack.can.read ? `${migrationPackPath(pack.id)}/reading` : null);
    const stamp = migrationStamp(pack);
    const { mutate } = read;
    useEffect(() => void mutate(), [stamp, mutate]);

    const notice = (key: string, variant: 'info' | 'error' | 'success' | 'warning' = 'info') => (
        <InlineNotice variant={variant} id="erp-migration-reading-notice">{t(`erp.migration.reading.${key}`)}</InlineNotice>
    );
    if (pack.packStatus === 'STAGING') return notice('notSigned');
    if (pack.packStatus === 'WITHDRAWN') return notice('withdrawn');
    if (signed && !pack.can.read) return notice('notAllowed');
    const reading = signed ? read.data : pack.readingJson;
    if (!reading) return read.error || !signed ? notice('failed', 'error') : <Skeleton className="h-40 w-full" />;
    const brought = reading.parts.filter((p) => p.state !== 'NONE');
    const absent = reading.parts.filter((p) => p.state === 'NONE');
    return (
        <div className="space-y-default">
            {!signed ? notice('accepted', 'success') : read.data?.accepts ? notice('accepts', 'success') : notice('differs', 'warning')}
            <ul className="space-y-compact">{brought.map((p) => <ReadingRow key={p.rowKind} part={p} />)}</ul>
            {absent.length > 0 && <p className="text-sm text-content-muted">{t('erp.migration.reading.notBrought', { names: absent.map((p) => t(`erp.migration.kind.${p.rowKind}`)).join(', ') })}</p>}
        </div>
    );
}
