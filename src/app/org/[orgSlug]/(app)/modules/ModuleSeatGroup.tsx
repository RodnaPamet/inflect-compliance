'use client';

/**
 * One module's named seats on the organization's modules page (Inflect
 * Business P12.3a2): how many its plans buy and how many are taken, each
 * live seat with its holder (or the invitation it is held for), and the
 * buttons to give one or release one.
 *
 * "Seat" is offered only where `assignModuleSeat` would take it: the module
 * held in full, and a seat free when the plans count them. The count is what
 * the last write left, so the server still decides; a refusal comes back as
 * its sentence in the dialog.
 */
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Heading } from '@/components/ui/typography';
import { formatDate } from '@inflect/ui/lib/format-date';
import type { OrgModuleSeatRow, OrgModuleSeatSummary } from '@/app-layer/usecases/module-seats';
import { seatsLeft } from './modules-ui';

export function ModuleSeatGroup({
    summary,
    seats,
    busySeatId,
    onAssign,
    onRelease,
}: {
    summary: OrgModuleSeatSummary;
    seats: OrgModuleSeatRow[];
    busySeatId: string | null;
    onAssign: () => void;
    onRelease: (seat: OrgModuleSeatRow) => void;
}) {
    const t = useTranslations('org.modules.seats');
    const tm = useTranslations('modules');
    const m = summary.module;
    const full = summary.access === 'FULL';
    const left = seatsLeft(summary);

    return (
        <div className="space-y-compact" data-testid={`org-module-seats-${m}`} data-access={summary.access}>
            <div className="flex flex-wrap items-center justify-between gap-compact">
                <Heading level={3}>{tm(`names.${m}`)}</Heading>
                {full && left !== 0 && (
                    <Button
                        variant="secondary"
                        size="sm"
                        icon={<Plus />}
                        onClick={onAssign}
                        id={`org-module-seat-assign-${m}`}
                    >
                        {t('assign')}
                    </Button>
                )}
            </div>
            <p className="text-sm text-content-muted" data-testid={`org-module-seats-${m}-count`}>
                {summary.seats === null
                    ? // No number is also what a plan that is not in full use has: only one in full use does not count them.
                      t(full ? 'countUnlimited' : 'countOnly', { claimed: summary.claimed, reserved: summary.reserved })
                    : t('count', { claimed: summary.claimed, reserved: summary.reserved, seats: summary.seats })}
            </p>
            {!full && (
                <p className="text-sm text-content-muted" data-testid={`org-module-seats-${m}-not-full`}>
                    {t('notHeldInFull', { module: tm(`names.${m}`) })}
                </p>
            )}
            {full && left === 0 && (
                <p className="text-sm text-content-muted" data-testid={`org-module-seats-${m}-full`}>
                    {t('allTaken')}
                </p>
            )}
            {seats.length === 0 ? (
                <p className="text-sm text-content-muted" data-testid={`org-module-seats-${m}-empty`}>
                    {t('empty')}
                </p>
            ) : (
                <ul className="space-y-compact">
                    {seats.map((seat) => (
                        <ShadedRow
                            as="li"
                            key={seat.id}
                            data-testid={`org-module-seat-${seat.id}`}
                            data-state={seat.state}
                        >
                            <div className="flex flex-wrap items-center justify-between gap-compact">
                                <div className="min-w-0">
                                    {seat.holder ? (
                                        <>
                                            <p className="font-medium text-content-emphasis">
                                                {seat.holder.name ?? seat.holder.email}
                                            </p>
                                            {seat.holder.name && (
                                                <p className="text-sm text-content-muted">{seat.holder.email}</p>
                                            )}
                                        </>
                                    ) : (
                                        <p className="text-sm text-content-default">
                                            {seat.reservedUntil
                                                ? t('reservedUntil', { date: formatDate(seat.reservedUntil) })
                                                : t('reserved')}
                                        </p>
                                    )}
                                </div>
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    onClick={() => onRelease(seat)}
                                    disabled={busySeatId !== null}
                                    loading={busySeatId === seat.id}
                                    id={`org-module-seat-release-${seat.id}`}
                                >
                                    {t('release')}
                                </Button>
                            </div>
                        </ShadedRow>
                    ))}
                </ul>
            )}
        </div>
    );
}
