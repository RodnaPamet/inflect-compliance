'use client';

/**
 * One customer or supplier beside the list: its facts, its address in the
 * books on screen, and its numbers with the days they are valid, each with
 * what can be done about it.
 */
import { useState } from 'react';
import { useLocale } from 'next-intl';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/hooks';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { formatDate } from '@inflect/ui/lib/format-date';
import {
    PARTY_STATUS_VARIANT, partyOf, partyPath, registrationStateOn, registrationText,
    type PartyDetailWire, type PartyRole, type RegistrationRow, type RegistrationState,
} from '@/lib/erp/parties-ui';
import { countryLabel, saftPartyPath, type SaftPartyWire } from '@/lib/erp/saft/saft-ui';
import { vatChecksPath, type VatChecksWire } from '@/lib/erp/checks/checks-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { addressLine } from '../filings/saft/AddressFields';
import { Facts, RecordSheet, SheetSection } from '../_shared/RecordSheet';
import { useErpT } from '../_shared/use-erp-ui';
import { AddRegistrationModal } from './AddRegistrationModal';
import { EndRegistrationModal } from './EndRegistrationModal';
import { PartyAddressModal } from './PartyAddressModal';
import { PartyEditModal } from './PartyEditModal';
import { PartyStatusModal } from './PartyStatusModal';
import { VatChecks } from './VatChecks';

type Dialog = { kind: 'edit' | 'status' | 'address' | 'add' } | { kind: 'end'; registration: RegistrationRow };
const REGISTRATION_VARIANT: Record<RegistrationState, 'success' | 'info' | 'neutral'> = { LIVE: 'success', LATER: 'info', ENDED: 'neutral' };

export function PartySheet({ role, partyId, bookId, bookFirstDay, today, canManage, canAddress, onClose, onChanged }: {
    role: PartyRole;
    partyId: string;
    bookId: string | null;
    bookFirstDay: string | null;
    today: string;
    canManage: boolean;
    canAddress: boolean;
    onClose: () => void;
    onChanged: () => void;
}) {
    const t = useErpT();
    const locale = useLocale();
    const toast = useToast();
    const read = useTenantSWR<PartyDetailWire>(partyPath(role, partyId));
    const addressRead = useTenantSWR<SaftPartyWire>(bookId ? saftPartyPath(bookId, role, partyId) : null);
    const checksRead = useTenantSWR<VatChecksWire>(bookId ? vatChecksPath(role, partyId) : null);
    const [dialog, setDialog] = useState<Dialog | null>(null);
    const party = partyOf(read.data);
    const registrations = read.data?.registrations ?? [];
    const address = addressRead.data ?? null;
    const id = `erp-${role.toLowerCase()}-sheet`;

    const reload = () => {
        void read.mutate();
        void addressRead.mutate();
        onChanged();
    };
    const done = (key: string) => {
        setDialog(null);
        toast.success(t(key));
        reload();
    };
    const close = () => setDialog(null);
    const day = (value: string) => formatDate(value.slice(0, 10));

    return (
        <>
            <RecordSheet
                id={id}
                title={party?.legalName ?? t(`erp.parties.${role}.one`)}
                description={t(`erp.parties.${role}.sheetDescription`)}
                failed={Boolean(read.error)}
                ready={party !== null}
                onClose={onClose}
            >
                {party && (
                    <>
                        <SheetSection
                            id={`${id}-facts`}
                            title={t('erp.parties.sheet.facts')}
                            actions={
                                canManage && (
                                    <div className="flex flex-wrap gap-compact">
                                        <Button variant="secondary" size="sm" onClick={() => setDialog({ kind: 'edit' })} id={`${id}-edit`}>
                                            {t('erp.parties.edit.action')}
                                        </Button>
                                        <Button variant="secondary" size="sm" onClick={() => setDialog({ kind: 'status' })} id={`${id}-status`}>
                                            {t(party.status === 'ACTIVE' ? 'erp.parties.archive.action' : 'erp.parties.restore.action')}
                                        </Button>
                                    </div>
                                )
                            }
                        >
                            <Facts
                                rows={[
                                    [
                                        t('erp.parties.field.status'),
                                        <StatusBadge key="status" variant={PARTY_STATUS_VARIANT[party.status]} size="sm">
                                            {t(`erp.parties.status.${party.status}`)}
                                        </StatusBadge>,
                                    ],
                                    [t('erp.parties.field.kind'), t(`erp.parties.kind.${party.partyKind}`)],
                                    [t('erp.parties.field.country'), countryLabel(party.countryCode, locale)],
                                    [t('erp.parties.field.currency'), party.currency],
                                    ...(role === 'SUPPLIER' && party.paymentTermsDays !== undefined
                                        ? [[t('erp.parties.field.paymentTerms'), t('erp.parties.days', { count: party.paymentTermsDays })] as const]
                                        : []),
                                ]}
                            />
                        </SheetSection>

                        {bookId && (
                            <SheetSection
                                id={`${id}-address`}
                                title={t('erp.parties.field.address')}
                                actions={
                                    canAddress && address ? (
                                        <Button variant="secondary" size="sm" onClick={() => setDialog({ kind: 'address' })} id={`${id}-address-edit`}>
                                            {t(address.details ? 'erp.parties.address.edit' : 'erp.parties.address.add')}
                                        </Button>
                                    ) : undefined
                                }
                            >
                                {address?.details ? (
                                    <p className="break-words text-sm text-content-default">
                                        {addressLine(address.details.address, countryLabel(address.details.address.country, locale))}
                                    </p>
                                ) : address ? (
                                    <InlineNotice variant={role === 'CUSTOMER' ? 'warning' : 'info'} id={`${id}-no-address`}>
                                        {t(`erp.parties.address.missing.${role}`)}
                                    </InlineNotice>
                                ) : (
                                    <p className="text-sm text-content-muted">{t(addressRead.error ? 'erp.parties.address.unread' : 'erp.inventory.loading')}</p>
                                )}
                            </SheetSection>
                        )}

                        <SheetSection
                            id={`${id}-numbers`}
                            title={t('erp.parties.numbers.title')}
                            hint={t('erp.parties.numbers.hint')}
                            actions={
                                canManage && bookFirstDay ? (
                                    <Button variant="secondary" size="sm" onClick={() => setDialog({ kind: 'add' })} id={`${id}-number-add`}>
                                        {t('erp.parties.numbers.add')}
                                    </Button>
                                ) : undefined
                            }
                        >
                            {registrations.length === 0 ? (
                                <p className="text-sm text-content-muted">{t('erp.parties.numbers.none')}</p>
                            ) : (
                                <ul className="space-y-tight">
                                    {registrations.map((r) => {
                                        const state = registrationStateOn(r, today);
                                        return (
                                            <li key={r.id}>
                                                <ShadedRow className="flex flex-wrap items-center justify-between gap-compact">
                                                    <div className="min-w-0">
                                                        <p className="break-words text-sm text-content-default">
                                                            <span className="text-content-muted">
                                                                {t(r.registrationKind === 'VAT' ? 'erp.parties.field.vatNumber' : 'erp.parties.field.companyNumber')}
                                                            </span>{' '}
                                                            <span className="font-medium tabular-nums">{registrationText(r)}</span>
                                                        </p>
                                                        <p className="text-xs text-content-muted">
                                                            {r.validTo
                                                                ? t('erp.parties.numbers.fromTo', { from: day(r.validFrom), to: day(r.validTo) })
                                                                : t('erp.parties.numbers.from', { from: day(r.validFrom) })}
                                                        </p>
                                                    </div>
                                                    <div className="flex flex-wrap items-center gap-compact">
                                                        <StatusBadge variant={REGISTRATION_VARIANT[state]} size="sm">
                                                            {t(`erp.parties.numbers.state.${state}`)}
                                                        </StatusBadge>
                                                        {canManage && r.validTo === null && (
                                                            <Button
                                                                variant="ghost"
                                                                size="sm"
                                                                onClick={() => setDialog({ kind: 'end', registration: r })}
                                                                id={`${id}-end-${r.id}`}
                                                                aria-label={t('erp.parties.numbers.endLabel', { number: registrationText(r) })}
                                                            >
                                                                {t('erp.parties.numbers.end')}
                                                            </Button>
                                                        )}
                                                    </div>
                                                    {bookId && r.registrationKind === 'VAT' && r.validTo === null && (
                                                        <VatChecks registration={r} bookId={bookId} today={today} read={checksRead.data} onChanged={() => void checksRead.mutate()} />
                                                    )}
                                                </ShadedRow>
                                            </li>
                                        );
                                    })}
                                </ul>
                            )}
                        </SheetSection>
                    </>
                )}
            </RecordSheet>
            {party && dialog?.kind === 'edit' && (
                <PartyEditModal role={role} party={party} onClose={close} onStale={reload} onDone={() => done('erp.parties.edit.done')} />
            )}
            {party && dialog?.kind === 'status' && (
                <PartyStatusModal
                    role={role}
                    party={party}
                    onClose={close}
                    onStale={reload}
                    onDone={() => done(party.status === 'ACTIVE' ? 'erp.parties.archive.done' : 'erp.parties.restore.done')}
                />
            )}
            {address && bookId && dialog?.kind === 'address' && (
                <PartyAddressModal
                    role={role}
                    bookId={bookId}
                    party={address}
                    onClose={close}
                    onStale={() => {
                        close();
                        toast.error(t('erp.parties.refusal.stale'));
                        reload();
                    }}
                    onDone={() => done('erp.parties.address.done')}
                />
            )}
            {party && bookFirstDay && dialog?.kind === 'add' && (
                <AddRegistrationModal
                    role={role}
                    party={party}
                    registrations={registrations}
                    bookFirstDay={bookFirstDay}
                    onClose={close}
                    onDone={() => done('erp.parties.numbers.added')}
                />
            )}
            {dialog?.kind === 'end' && (
                <EndRegistrationModal
                    role={role}
                    registration={dialog.registration}
                    today={today}
                    onClose={close}
                    onDone={() => done('erp.parties.numbers.ended')}
                />
            )}
        </>
    );
}
