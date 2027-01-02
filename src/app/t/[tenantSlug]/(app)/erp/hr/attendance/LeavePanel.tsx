'use client';

/** A person's paid leave beside an absence, and the balance they arrived with (Inflect Business P22.3). */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { Heading } from '@/components/ui/typography';
import type { LeaveBalanceView } from '@/lib/erp/hr/wire';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { FormProblem } from '../_time/TimeBits';
import { BalanceFigures } from '../_time/BalanceFigures';
import { hrTimePath } from '../_time/time-ui';
import { useHrSend, useHrTimeT } from '../_time/use-hr-time';
import { LeaveStatementsSection } from './LeaveStatements';

export function LeavePanel({ employmentId, mayRecordOpening }: { employmentId: string; mayRecordOpening: boolean }) {
    const t = useHrTimeT();
    const send = useHrSend();
    const path = hrTimePath.leave(employmentId);
    const { data, error, mutate } = useTenantSWR<LeaveBalanceView>(path);
    const [draft, setDraft] = useState<{ days: string; asOf: string | null } | null>(null);
    const [saving, setSaving] = useState(false);
    const [problem, setProblem] = useState<string | null>(null);

    async function save() {
        if (!draft) return;
        const openingDays = Number(draft.days);
        if (!draft.days.trim() || !Number.isInteger(openingDays) || openingDays < 0) return setProblem(t('erp.hrTime.need.days'));
        if (!draft.asOf) return setProblem(t('erp.hrTime.need.day'));
        setSaving(true);
        setProblem(null);
        const result = await send(path, { openingDays, asOf: draft.asOf }, t('erp.hrTime.balance.openingFailed'));
        setSaving(false);
        void mutate();
        if (!result.ok) return setProblem(result.message);
        setDraft(null);
    }

    return (
        <section className="space-y-default" aria-labelledby="hr-leave-heading">
            <Heading level={3} id="hr-leave-heading">
                {t('erp.hrTime.balance.heading')}
            </Heading>
            {error && !data && <InlineNotice variant="error">{t('erp.hrTime.common.loadFailed')}</InlineNotice>}
            {data && <BalanceFigures balance={data} />}
            {data && !data.openingRecorded && mayRecordOpening && !draft && (
                <Button variant="secondary" size="sm" onClick={() => setDraft({ days: '', asOf: null })} id="hr-leave-opening">
                    {t('erp.hrTime.balance.recordOpening')}
                </Button>
            )}
            {draft && (
                <div className="space-y-default">
                    <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                        <FormField label={t('erp.hrTime.balance.openingDays')} required>
                            <Input id="hr-leave-opening-days" inputMode="numeric" value={draft.days} onChange={(e) => setDraft({ ...draft, days: e.target.value })} />
                        </FormField>
                        <FormField label={t('erp.hrTime.balance.asOf')} required>
                            <DatePicker
                                id="hr-leave-opening-as-of"
                                className="w-full"
                                align="start"
                                value={parseYMD(draft.asOf)}
                                onChange={(next) => setDraft({ ...draft, asOf: toYMD(next) })}
                            />
                        </FormField>
                    </div>
                    <FormProblem text={problem} />
                    <div className="flex flex-wrap justify-end gap-compact">
                        <Button variant="ghost" size="sm" onClick={() => setDraft(null)} disabled={saving}>
                            {t('erp.hrTime.common.cancel')}
                        </Button>
                        <Button variant="secondary" size="sm" onClick={() => void save()} disabled={saving} loading={saving} id="hr-leave-opening-save">
                            {t('erp.hrTime.balance.openingConfirm')}
                        </Button>
                    </div>
                </div>
            )}
            {data && <LeaveStatementsSection employmentId={employmentId} openingRecorded={data.openingRecorded} onChanged={() => void mutate()} />}
        </section>
    );
}
