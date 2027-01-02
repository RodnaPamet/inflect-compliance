'use client';

/**
 * The figures the accounts do not hold (Inflect Business P35.1), such as land
 * apart from buildings: a person states them by the survey's own codes, in
 * whole thousands, and the form says what is still missing from each total.
 * Only what the year needs is asked; what the statements answer is filled in.
 */
import { useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Input } from '@/components/ui/input';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Heading } from '@/components/ui/typography';
import { activityFormFor } from '@/lib/erp/activity-report/form-2026';
import { ACTIVITY_COLUMNS, type ActivityColumn, type ActivityDetails } from '@/lib/erp/activity-report/worksheet';
import { newErpCommandId } from '@/lib/erp/ledger-ui';
import { statementLabel, statementThousands } from '@/lib/erp/statements/statements-ui';
import { typedThousands, yearEndRoot } from '@/lib/erp/year-end/year-end-ui';
import { StatementFormModal } from '../financial-statements/StatementFormModal';
import { activityGroups, groupLeft } from './activity-groups';
import { useYearEndSend } from './use-year-end-send';
import type { DialogProps } from './YearEndDialogs';

type Typed = Record<string, string>;
const key = (code: string, column: ActivityColumn) => `${code}.${column}`;

function startFrom(details: ActivityDetails): Typed {
    return Object.fromEntries(Object.entries(details).flatMap(([code, d]) => ACTIVITY_COLUMNS.flatMap((c) => (d[c] === undefined ? [] : [[key(code, c), d[c]]]))));
}

export function ActivityFiguresModal({ bookId, year, data, onClose, onDone, onStale, onReread }: DialogProps) {
    const t = useTranslations('modules.erp.yearEnd');
    const locale = useLocale();
    const { proposal, items } = data.activityReport;
    const [commandId] = useState(() => newErpCommandId('activity-report'));
    const [typed, setTyped] = useState<Typed>(() => startFrom(proposal?.details ?? {}));
    const { saving, error, send } = useYearEndSend({ onStale, onReread });
    const groups = useMemo(() => {
        const form = activityFormFor(Number(year));
        return form && proposal ? activityGroups(form, proposal.empty) : [];
    }, [year, proposal]);
    const columns = useMemo(() => ACTIVITY_COLUMNS.filter((c) => c === 'now' || (proposal?.empty ?? []).some((f) => f.before !== '0')), [proposal]);
    const filed = items.find((i) => i.reportStatus === 'FILED') ?? null;
    const wrong = Object.values(typed).some((v) => v.trim() !== '' && typedThousands(v) === null);
    const yearOf = (c: ActivityColumn) => String(c === 'now' ? Number(year) : Number(year) - 1);

    const save = async () => {
        const details: Record<string, { now?: string; before?: string }> = {};
        for (const g of groups) {
            for (const r of g.rows) {
                for (const c of columns) {
                    const value = typedThousands(typed[key(r.code, c)] ?? '');
                    if (value !== null) details[r.code] = { ...details[r.code], [c]: value };
                }
            }
        }
        const answer = await send(`${yearEndRoot(bookId)}/activity-reports`, { commandId, fiscalYear: Number(year), details, ...(filed ? { corrects: filed.id } : {}) });
        if (answer) onDone(t('activity.prepared'));
    };
    return (
        <StatementFormModal
            id="erp-year-end-figures-form"
            title={t('activity.formTitle', { year })}
            description={t('activity.formDesc')}
            confirmLabel={t('activity.confirm')}
            disabled={wrong || !proposal}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void save()}
        >
            {filed && <InlineNotice variant="info">{t('activity.numberCorrects', { number: filed.incomingNumber ?? '' })}</InlineNotice>}
            {groups.length === 0 && <p className="text-sm text-content-muted">{t('activity.nothingToState')}</p>}
            {groups.map((g) => (
                <section key={g.parent.code} className="space-y-compact" data-testid={`erp-year-end-group-${g.parent.code}`}>
                    <Heading level={3}>{`${g.parent.code} · ${statementLabel(g.parent.label, locale)}`}</Heading>
                    {columns.map((c) => {
                        const left = g.adds ? groupLeft(g, c, (code) => typedThousands(typed[key(code, c)] ?? '')) : null;
                        return (
                            <p key={c} className={left !== null && left !== '0' ? 'text-sm text-content-warning' : 'text-sm text-content-muted'}>
                                {left !== null && left !== '0'
                                    ? t('activity.left', { year: yearOf(c), total: statementThousands(g.parent[c], locale), left: statementThousands(left, locale) })
                                    : t(g.adds ? 'activity.adds' : 'activity.within', { year: yearOf(c), total: statementThousands(g.parent[c], locale) })}
                            </p>
                        );
                    })}
                    <ul className="space-y-compact">
                        {g.rows.map((r) => {
                            const label = `${r.code} · ${statementLabel(r.label, locale)}`;
                            return (
                                <li key={r.code} className="space-y-tight">
                                    <p className="text-sm text-content-default">{label}</p>
                                    <div className="grid grid-cols-2 gap-compact">
                                        {columns.map((c) => {
                                            const text = typed[key(r.code, c)] ?? '';
                                            const bad = text.trim() !== '' && typedThousands(text) === null;
                                            return (
                                                <Input
                                                    key={c}
                                                    id={`erp-year-end-figure-${r.code}-${c}`}
                                                    inputMode="numeric"
                                                    placeholder={yearOf(c)}
                                                    aria-label={t('activity.figureFor', { label, year: yearOf(c) })}
                                                    aria-invalid={bad || undefined}
                                                    error={bad ? t('badThousands') : undefined}
                                                    value={text}
                                                    maxLength={13}
                                                    onChange={(e) => setTyped((had) => ({ ...had, [key(r.code, c)]: e.target.value }))}
                                                />
                                            );
                                        })}
                                    </div>
                                </li>
                            );
                        })}
                    </ul>
                </section>
            ))}
        </StatementFormModal>
    );
}
