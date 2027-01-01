'use client';

/**
 * The opening balances (Inflect Business): what the company owned and owed on
 * the day its books start, as its accountant gives it. Debits and credits must
 * agree, and an account kept by customer or supplier must add up to the whole
 * balance given for it. It is saved as a draft that another person posts.
 */
import { useMemo, useRef, useState } from 'react';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { journalFormTotals } from '@/lib/erp/ledger-ui';
import {
    blankOpeningLine, bookPath, OPENING_MAX_LINES, openingBody, partyAccountsOf, partyKindOf, typedAmount,
    type OpeningLine, type SetupAccounts,
} from '@/lib/erp/setup-ui';
import { ActModal } from '../_shared/ActModal';
import { useDocAct, type DocRefusal } from '../_shared/use-doc-act';
import { useErpT } from '../_shared/use-erp-ui';
import { DateField } from './fields';
import { OpeningLines } from './OpeningLines';

const REFUSALS = Object.fromEntries(
    [
        'ERP_BOOK_ARCHIVED', 'ERP_OPENING_EXISTS', 'ERP_OPENING_IN_REVIEW', 'ERP_ACCOUNT_UNKNOWN', 'ERP_ACCOUNT_NOT_POSTABLE', 'ERP_ACCOUNT_CURRENCY',
        'ERP_AMOUNT_PRECISION', 'ERP_JOURNAL_UNBALANCED', 'ERP_DIMENSION_REQUIRED', 'ERP_PARTY_MISMATCH', 'ERP_PERIOD_CLOSED',
    ].map((reason) => [reason, `erp.setup.refusal.${reason}`]),
);

export function OpeningModal({ bookId, firstDay, accounts, onClose, onDone }: {
    bookId: string;
    /** The day the form starts with: the first day of the first open month. */
    firstDay: string;
    accounts: SetupAccounts;
    onClose: () => void;
    onDone: (message: string) => void;
}) {
    const t = useErpT();
    const [entryDate, setEntryDate] = useState(firstDay);
    const [lines, setLines] = useState<OpeningLine[]>([blankOpeningLine('1', 'DEBIT'), blankOpeningLine('2', 'CREDIT')]);
    const [totals, setTotals] = useState<Record<string, string>>({});
    const [badDate, setBadDate] = useState(false);
    const nextKey = useRef(3);
    const byCode = useMemo(() => new Map(accounts.items.map((a) => [a.code, a])), [accounts]);
    // A day outside an open month is about the day, whichever way the server says it.
    const explain = (refusal: DocRefusal) => {
        const day = refusal.reason === 'ERP_PERIOD_NOT_OPEN' || (refusal.reason === 'ERP_FIELD_INVALID' && refusal.details?.field === 'entryDate');
        setBadDate(day);
        return day ? t('erp.setup.checkField') : null;
    };
    const act = useDocAct('erp-opening', REFUSALS, { explain });
    const sums = journalFormTotals(lines.map((l) => ({ ...l, amount: typedAmount(l.amount), memo: '' })));

    async function save() {
        const built = openingBody({ entryDate, lines, totals }, byCode);
        setBadDate(!built.ok && built.problem === 'entryDate');
        if (!built.ok) {
            act.setError(built.problem === 'entryDate' ? t('erp.setup.checkField') : t(`erp.setup.opening.need.${built.problem}`, { account: built.account ?? '' }));
            return;
        }
        if (await act.send(`${bookPath(bookId)}/opening`, built.body)) onDone(t('erp.setup.opening.done'));
    }

    return (
        <ActModal
            id="erp-setup-opening-form"
            title={t('erp.setup.opening.title')}
            description={t('erp.setup.opening.formDescription')}
            confirm={t('erp.setup.opening.confirm')}
            size="lg"
            act={act}
            onConfirm={() => void save()}
            onClose={onClose}
        >
            <DateField
                id="erp-setup-opening-date"
                label={t('erp.setup.opening.entryDate')}
                description={t('erp.setup.opening.entryDateHint')}
                error={badDate ? t('erp.setup.opening.need.entryDate') : undefined}
                value={entryDate}
                onChange={(day) => {
                    setBadDate(false);
                    setEntryDate(day);
                }}
            />
            <OpeningLines
                lines={lines}
                accounts={byCode}
                onChange={(key, patch) => setLines((current) => current.map((l) => (l.key === key ? { ...l, ...patch } : l)))}
                onRemove={(key) => setLines((current) => current.filter((l) => l.key !== key))}
            />
            <div className="flex flex-wrap items-center justify-between gap-compact">
                <Button
                    variant="secondary"
                    icon={<Plus />}
                    onClick={() => {
                        const key = String(nextKey.current);
                        nextKey.current += 1;
                        setLines((current) => [...current, blankOpeningLine(key, 'DEBIT')]);
                    }}
                    disabled={lines.length >= OPENING_MAX_LINES}
                    id="erp-setup-opening-add"
                >
                    {t('erp.setup.opening.line')}
                </Button>
                <p className="text-sm tabular-nums text-content-muted" id="erp-setup-opening-totals" aria-live="polite">
                    {sums ? t(sums.balanced ? 'erp.setup.opening.balanced' : 'erp.setup.opening.sums', { debit: sums.debit, credit: sums.credit }) : t('erp.setup.opening.need.amount')}
                </p>
            </div>
            {partyAccountsOf(lines, byCode).map((account) => (
                <FormField
                    key={account.code}
                    label={t(`erp.setup.opening.whole_${partyKindOf(account) ?? 'customer'}`, { account: account.code })}
                    description={t('erp.setup.opening.wholeHint')}
                    required
                >
                    <Input
                        id={`erp-setup-opening-whole-${account.code}`}
                        inputMode="decimal"
                        autoComplete="off"
                        value={totals[account.code] ?? ''}
                        onChange={(e) => setTotals((current) => ({ ...current, [account.code]: e.target.value }))}
                        maxLength={20}
                    />
                </FormField>
            ))}
        </ActModal>
    );
}
