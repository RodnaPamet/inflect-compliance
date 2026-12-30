'use client';

/**
 * What a comparison says of the whole (Infleqt Audit 7e), by the same rules as a count's
 * results: only when the list is the count's own, and only when every drawn line was
 * compared. Otherwise it says why, and names the lines that keep it from being said. The
 * page concludes nothing.
 */
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Heading } from '@/components/ui/typography';
import type { ComparisonRunView } from '@/app-layer/usecases/audit-inventory-comparison';
import type { ComparisonOutcome } from '@/lib/audit-inventory/count-comparison';
import type { Certainty } from '@/lib/audit-inventory/draw';
import { booksSaid, verdictSaid } from '@/lib/audit-inventory/results-words';

import { useComparisonWords } from '../_components/comparison-ui';

function Fact({ id, label, value, note }: { id: string; label: string; value: string; note: string | null }) {
    return (
        <ShadedRow className="min-w-0 space-y-1" id={id}>
            <dt className="text-xs text-content-muted">{label}</dt>
            <dd className="text-lg font-medium tabular-nums text-content-emphasis wrap-anywhere">{value}</dd>
            {note && <dd className="text-xs text-content-muted">{note}</dd>}
        </ShadedRow>
    );
}

export function ComparisonSays({ run, onOpen, onShow }: { run: ComparisonRunView; onOpen: (at: { outcome: ComparisonOutcome; rank: number }) => void; onShow: (outcome: ComparisonOutcome) => void }) {
    const words = useComparisonWords();
    const { t, tCount, number, cents } = words;
    const { currency } = run.list;
    const said = words.said(currency);
    const { projection, draw, notCompared } = run;
    return (
        <section className="space-y-default" aria-labelledby="comparison-says-heading" id="comparison-says">
            <Heading level={2} id="comparison-says-heading">
                {t('says.title')}
            </Heading>
            {projection === null ? (
                <p className="text-sm text-content-default" id="comparison-says-another-list">
                    {t('says.anotherList')}
                </p>
            ) : projection.why !== null || projection.after === null || projection.before === null ? (
                <InlineNotice variant="info" id="comparison-says-nothing">
                    <div className="space-y-tight">
                        <p>{notCompared.length > 0 ? t('says.notCompared', { count: number(notCompared.length) }) : tCount(`results.noProjection.${projection.why ?? 'NO_LIST'}`)}</p>
                        {notCompared.length > 0 && (
                            <ul className="list-disc space-y-1 pl-5" id="comparison-says-lines">
                                {notCompared.map((line) => (
                                    <li key={`${line.outcome} ${line.rank}`}>
                                        <Button variant="ghost" size="sm" onClick={() => onOpen(line)}>
                                            {[line.code ?? '—', words.place(line.place)].join(', ')}
                                        </Button>{' '}
                                        {t(`why.${line.why}`)}
                                    </li>
                                ))}
                            </ul>
                        )}
                        {run.figures.outcomes.NOT_COMPARED.lines > notCompared.length && (
                            <Button variant="ghost" size="sm" onClick={() => onShow('NOT_COMPARED')}>
                                {t('conclusion.show')}
                            </Button>
                        )}
                    </div>
                </InlineNotice>
            ) : (
                <>
                    {projection.after.verdict !== null && draw?.certainty != null && draw.tolerable !== null && (
                        <InlineNotice variant={projection.after.verdict === 'ENOUGH' ? 'success' : projection.after.verdict === 'NOT_ENOUGH' ? 'warning' : 'error'} id="comparison-verdict">
                            {verdictSaid(projection.after.verdict, { ...projection.after, limit: projection.after.limit && projection.after.limit.amount }, { certainty: draw.certainty as Certainty, tolerable: draw.tolerable }, said)}
                        </InlineNotice>
                    )}
                    <dl className="grid grid-cols-1 gap-compact md:grid-cols-3" id="comparison-figures">
                        <Fact id="comparison-total" label={tCount('results.figure.total')} value={cents(projection.after.total, currency)} note={booksSaid(projection.after, said)} />
                        {draw?.method === 'VALUE' && (
                            <Fact id="comparison-limit" label={tCount('results.figure.limit')} value={projection.after.limit === null ? tCount('results.noLimitTooMany') : cents(projection.after.limit.amount, currency)} note={draw.certainty === null ? null : tCount('results.limitHint', { percent: draw.certainty })} />
                        )}
                        {draw?.tolerable != null && <Fact id="comparison-tolerable" label={tCount('results.tolerable')} value={cents(draw.tolerable, currency)} note={tCount('results.tolerableHint')} />}
                    </dl>
                    <p className="text-sm text-content-muted">{t('says.sameRules')}</p>
                </>
            )}
        </section>
    );
}
