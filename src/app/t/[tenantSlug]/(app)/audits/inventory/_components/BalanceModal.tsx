'use client';

/**
 * Record the balance of the inventory accounts, or a correction of it (Infleqt
 * Audit 7a). What was typed is shown as it was understood, with the difference it
 * makes. The same request goes out with the same key until something in it changes,
 * so sending it again after a lost answer records nothing twice.
 */
import { useMemo, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { Textarea } from '@/components/ui/textarea';
import type { StockListView } from '@/app-layer/usecases/audit-inventory';
import type { LedgerBalanceView } from '@/app-layer/usecases/audit-inventory-ledger';
import { apiPost } from '@/lib/api-client';
import { LEDGER_LISTS_MAX, LEDGER_NOTE_MAX, LEDGER_TEXT_MAX, readBalance, sumOf } from '@/lib/audit-inventory/ledger';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

import { refusedBecause } from '../../datasets/_components/dataset-ui';
import { differenceText } from './AgreementPanel';
import { LEDGER_PATH, useInventoryWords } from './inventory-ui';

type Problem = 'lists' | 'accounts' | 'balance' | 'readFrom';

/** Lists one balance can cover together with this one: of its day and currency, each once though it was imported again. */
export function listsBeside(list: StockListView, lists: readonly StockListView[]): StockListView[] {
    const beside = lists.filter((other) => other.total !== null && other.day === list.day && other.currency === list.currency && !other.rowsRemoved?.againId && other.contentHash !== list.contentHash);
    return [list, ...beside];
}

export function BalanceModal({ auditId, list, lists, last, onClose, onRecorded }: { auditId: string; list: StockListView; lists: readonly StockListView[]; last: LedgerBalanceView | null; onClose: () => void; onRecorded: () => void }) {
    const words = useInventoryWords();
    const { t, money, day } = words;
    const tc = useTranslations('common');
    const apiUrl = useTenantApiUrl();
    const choices = useMemo(() => listsBeside(list, lists), [list, lists]);
    const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set(choices.filter((one) => one.id === list.id || last?.lists.some(({ contentHash }) => contentHash === one.contentHash)).map(({ id }) => id)));
    const [accounts, setAccounts] = useState(last?.accounts ?? '');
    const [typed, setTyped] = useState('');
    const [readFrom, setReadFrom] = useState(last?.readFrom ?? '');
    // Written again with the correction, or the reader of the new record would miss it.
    const [note, setNote] = useState(last?.note ?? '');
    const [missing, setMissing] = useState<ReadonlySet<Problem>>(new Set());
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const sent = useRef<{ body: string; key: string } | null>(null);

    const covered = choices.filter(({ id }) => chosen.has(id));
    const balance = typed.trim() === '' ? null : readBalance(typed);
    const total = sumOf(covered.flatMap(({ total: its }) => its ?? []));
    const missingRows = covered.reduce((sum, { linesWithoutValue }) => sum + linesWithoutValue, 0);
    const currency = list.currency!;

    async function save() {
        const lacks = new Set<Problem>([
            ...(covered.length === 0 || covered.length > LEDGER_LISTS_MAX ? (['lists'] as const) : []),
            ...(accounts.trim() === '' ? (['accounts'] as const) : []),
            ...(balance?.ok ? [] : (['balance'] as const)),
            ...(readFrom.trim() === '' ? (['readFrom'] as const) : []),
        ]);
        setMissing(lacks);
        if (lacks.size > 0 || !balance?.ok) return;
        const asked = { auditId, datasetIds: covered.map(({ id }) => id), balance: balance.value, accounts: accounts.trim(), readFrom: readFrom.trim(), note: note.trim() || null };
        const body = JSON.stringify(asked);
        if (sent.current?.body !== body) sent.current = { body, key: crypto.randomUUID() };
        setSaving(true);
        setError(null);
        try {
            await apiPost(apiUrl(LEDGER_PATH), { ...asked, commandKey: sent.current.key });
            onRecorded();
        } catch (err) {
            const reason = refusedBecause(err)?.reason;
            setError(reason && t.has(`refused.${reason}`) ? t(`refused.${reason}`) : t('refused.OTHER'));
            setSaving(false);
        }
    }

    const title = last ? t('ledger.correctTitle') : t('ledger.recordTitle');
    // The leva went out with 2025, and a trial balance of that time may be in either.
    const hint = currency === 'BGN' ? t('ledger.euroHint') : currency === 'EUR' && list.day < '2026-01-01' ? t('ledger.levaHint') : t('ledger.balanceHint');
    const understood = balance === null ? hint : balance.ok ? t('ledger.understood', { amount: money(balance.value, currency), difference: differenceText(words, { listTotal: total, balance: balance.value, currency, missing: missingRows }) }) : undefined;
    return (
        <Modal showModal setShowModal={(next) => !next && !saving && onClose()} title={title} description={t('ledger.recordDesc')}>
            <Modal.Header title={title} description={t('ledger.recordDesc')} />
            <Modal.Body>
                <div className="space-y-default">
                    {choices.length > 1 ? (
                        <div role="group" aria-labelledby="inventory-balance-lists-label" className="space-y-tight" id="inventory-balance-lists">
                            <p id="inventory-balance-lists-label" className="text-sm font-medium text-content-emphasis">{t('ledger.whichLists', { day: day(list.day) })}</p>
                            {choices.map((one) => (
                                // The whole row is the target, a thumb high.
                                <label key={one.id} className="flex min-h-11 cursor-pointer items-center gap-compact rounded-md py-1 text-sm text-content-default hover:bg-bg-muted/50">
                                    <Checkbox
                                        id={`inventory-balance-list-${one.id}`}
                                        checked={chosen.has(one.id)}
                                        onCheckedChange={(on) =>
                                            setChosen((known) => {
                                                const next = new Set(known);
                                                if (on === true) next.add(one.id);
                                                else next.delete(one.id);
                                                return next;
                                            })
                                        }
                                    />
                                    <span className="min-w-0 wrap-anywhere">
                                        {one.label}: {money(one.total!, currency)}
                                        {one.linesWithoutValue > 0 && <span className="block text-xs text-content-warning">{t('ledger.rowsMissing', { count: one.linesWithoutValue })}</span>}
                                    </span>
                                </label>
                            ))}
                            {missing.has('lists') && (
                                <p className="text-sm text-content-error" role="alert">
                                    {t('ledger.need.lists')}
                                </p>
                            )}
                        </div>
                    ) : (
                        <p className="text-sm text-content-muted wrap-anywhere" id="inventory-balance-lists">
                            {t('ledger.oneList', { name: list.label, day: day(list.day), total: money(list.total!, currency) })}
                            {list.linesWithoutValue > 0 && <span className="block text-content-warning">{t('ledger.notWhole', { count: list.linesWithoutValue })}</span>}
                        </p>
                    )}
                    <FormField label={t('ledger.accounts')} required description={t('ledger.accountsHint')} error={missing.has('accounts') ? t('ledger.need.accounts') : undefined}>
                        <Input id="inventory-balance-accounts" value={accounts} onChange={(e) => setAccounts(e.target.value)} maxLength={LEDGER_TEXT_MAX} />
                    </FormField>
                    <FormField label={t('ledger.balanceLabel', { currency })} required description={understood} error={balance?.ok === false ? t('ledger.need.amount') : missing.has('balance') ? t('ledger.need.balance') : undefined}>
                        <Input id="inventory-balance-amount" inputMode="decimal" value={typed} onChange={(e) => setTyped(e.target.value)} maxLength={40} autoComplete="off" />
                    </FormField>
                    <FormField label={t('ledger.readFrom')} required description={t('ledger.readFromHint')} error={missing.has('readFrom') ? t('ledger.need.readFrom') : undefined}>
                        <Input id="inventory-balance-source" value={readFrom} onChange={(e) => setReadFrom(e.target.value)} maxLength={LEDGER_TEXT_MAX} />
                    </FormField>
                    <FormField label={t('ledger.note')} description={t('ledger.noteHint')}>
                        <Textarea id="inventory-balance-note" value={note} onChange={(e) => setNote(e.target.value)} rows={3} maxLength={LEDGER_NOTE_MAX} />
                    </FormField>
                    {last && <p className="text-sm text-content-muted">{t('ledger.correctHint')}</p>}
                    {error && (
                        <InlineNotice variant="error" id="inventory-balance-error">
                            {error}
                        </InlineNotice>
                    )}
                </div>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {tc('cancel')}
                    </Button>
                    <Button variant="primary" onClick={() => void save()} disabled={saving} loading={saving} id="inventory-balance-save">
                        {t('ledger.save')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
