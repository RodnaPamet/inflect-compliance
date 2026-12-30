'use client';

/**
 * What the auditor concludes from the count, in their own words, and the review by
 * another person (Infleqt Audit 7b-2). Neither is ever changed: whatever is recorded
 * afterwards makes both "given before the last change", with what it was. What is open is
 * said to whoever reads and to whoever reviews, not only to the one who writes. Nothing
 * here is required.
 */
import { useEffect, useRef, useState } from 'react';

import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { Textarea } from '@/components/ui/textarea';
import { Heading } from '@/components/ui/typography';
import type { ConclusionView, CountResultsView } from '@/app-layer/usecases/audit-inventory-count-results';
import { CONCLUSION_MAX } from '@/lib/audit-inventory/results';
import { openSaid, otherwiseSaid, thenSaid, verdictSaid } from '@/lib/audit-inventory/results-words';
import { useUnsavedChangesWarning, useUnsavedNavigationGuard } from '@/lib/hooks/use-unsaved-changes-warning';

import { useCountWords } from '../../_components/count-ui';
import { useAct, type ResultsAt } from './use-act';

type Draw = CountResultsView['draw'];

function Said({ conclusion, draw, currency, badge }: { conclusion: ConclusionView; draw: Draw; currency: string | null; badge?: React.ReactNode }) {
    const words = useCountWords();
    const { t, tData, moment } = words;
    const { text, by, at, review } = conclusion;
    return (
        <div className="space-y-tight text-sm">
            {badge}
            <p className="whitespace-pre-line text-content-emphasis wrap-anywhere">{text}</p>
            <p className="text-xs text-content-muted">
                {t('conclusion.by', { name: by.name ?? tData('someone'), at: moment(at) })} {review && t('conclusion.reviewedBy', { name: review.by.name ?? tData('someone'), at: moment(review.at) })}
            </p>
            <Accordion type="single" collapsible>
                <AccordionItem value="then" density="compact">
                    <AccordionTrigger size="sm" className="min-h-11">
                        <span className="text-left">{t('conclusion.givenOn')}</span>
                    </AccordionTrigger>
                    <AccordionContent size="sm">
                        <div className="space-y-1 text-sm text-content-default">
                            {thenSaid(conclusion.figures, draw, words.said(currency)).map((one) => (
                                <p key={one}>{one}</p>
                            ))}
                            {conclusion.rulesChanged && <p>{t('conclusion.rulesChanged')}</p>}
                        </div>
                    </AccordionContent>
                </AccordionItem>
            </Accordion>
        </div>
    );
}

const NAMED_AT_ONCE = 10;

/** What was recorded after the last conclusion; each line opens. */
function Since({ since, onOpen }: { since: NonNullable<CountResultsView['since']>; onOpen: (lineId: string) => void }) {
    const { t, number, place } = useCountWords();
    const lines = (['numbers', 'decisions', 'lines'] as const).filter((kind) => since[kind].length > 0);
    if (lines.length === 0 && since.places.length === 0) return null;
    const more = (all: number) => all > NAMED_AT_ONCE && t('conclusion.since.more', { count: number(all - NAMED_AT_ONCE) });
    return (
        <div className="text-sm text-content-default" id="count-conclusion-since">
            <p>{t('conclusion.since.title')}</p>
            <ul className="list-disc space-y-1 pl-5">
                {lines.map((kind) => {
                    const its = [...new Map(since[kind].map((one) => [one.lineId, one])).values()];
                    return (
                        <li key={kind}>
                            {t(`conclusion.since.${kind}`, { count: number(since[kind].length) })}{' '}
                            {its.slice(0, NAMED_AT_ONCE).map(({ lineId, name }) => (
                                <Button key={lineId} variant="ghost" size="sm" className="max-w-full" onClick={() => onOpen(lineId)}>
                                    <span className="truncate">{name}</span>
                                </Button>
                            ))}{' '}
                            {more(its.length)}
                        </li>
                    );
                })}
                {since.places.length > 0 && (
                    <li>
                        {t('conclusion.since.places', { count: number(since.places.length) })} ({[...new Set(since.places)].slice(0, NAMED_AT_ONCE).map(place).join(', ')}) {more(new Set(since.places).size)}
                    </li>
                )}
            </ul>
        </div>
    );
}

/** `counted`: nothing is left to count, so what is done here comes next. */
export function ConclusionSection({ at, counted, currency, onOpen }: { at: ResultsAt; counted: boolean; currency: string | null; onOpen: (lineId: string) => void }) {
    const words = useCountWords();
    const { t, tData, number } = words;
    const { results } = at;
    const { act, busy, error, clear } = useAct(at);
    const [last, ...earlier] = results.conclusions;
    const outOfDate = results.conclusionOutOfDate;
    const [writing, setWriting] = useState(false);
    const [text, setText] = useState('');
    const [missing, setMissing] = useState(false);
    const [reviewing, setReviewing] = useState(false);
    /** The results as they were when this person began to write. */
    const [began, setBegan] = useState<{ standsOn: string; lastSignOff: number } | null>(null);
    const field = useRef<HTMLTextAreaElement>(null);
    const typed = text.trim() !== '';
    useUnsavedChangesWarning(typed && !busy);
    useUnsavedNavigationGuard(typed && !busy, t('enter.leaveConfirm'));
    useEffect(() => {
        if (writing) field.current?.focus();
    }, [writing]);

    const { draw, projection, since, evidenceSince } = results;
    const said = words.said(currency);
    const { after } = projection;
    /** What whoever concludes, reviews or reads should know: what is open, what the sample says when it is not enough, and what went without a decision. */
    const open = [
        ...openSaid(results.open, said),
        ...(after?.verdict != null && after.verdict !== 'ENOUGH' && draw?.certainty != null && draw.tolerable !== null ? [verdictSaid(after.verdict, { ...after, limit: after.limit && after.limit.amount }, { certainty: draw.certainty, tolerable: draw.tolerable }, said)] : []),
        ...otherwiseSaid(projection.lines, said).map(({ text }) => text),
    ];
    const mayWrite = results.can.record;
    // What was typed stays on the screen, also when somebody else concluded or the audit was completed meanwhile.
    const shown = (mayWrite && (writing || last === undefined)) || (typed && began !== null);
    const signedWhile = began !== null && began.lastSignOff !== results.lastSignOff;

    async function conclude() {
        setMissing(!typed);
        if (!typed) return;
        if (!(await act('conclusion', { conclusion: text.trim(), standsOn: results.standsOn, after: results.lastSignOff }))) return;
        setText('');
        setWriting(false);
        setBegan(null);
    }
    return (
        <section className="space-y-default" aria-labelledby="count-conclusion-heading" id="count-conclusion">
            <Heading level={2} id="count-conclusion-heading">
                {t('conclusion.title')}
            </Heading>
            {last && (
                <ShadedRow id="count-conclusion-last" className="space-y-tight">
                    <Said
                        conclusion={last}
                        draw={draw}
                        currency={currency}
                        badge={
                            <div className="flex flex-wrap gap-tight">
                                {outOfDate && (
                                    <StatusBadge size="sm" variant="warning">
                                        {t('conclusion.outOfDate')}
                                    </StatusBadge>
                                )}
                                <StatusBadge size="sm" variant={last.review === null ? 'neutral' : outOfDate ? 'warning' : 'success'}>
                                    {t(last.review === null ? 'conclusion.notReviewed' : 'conclusion.reviewed')}
                                </StatusBadge>
                            </div>
                        }
                    />
                    {outOfDate && <p className="text-sm text-content-default">{t(!mayWrite ? 'conclusion.outOfDateClosed' : last.review === null ? 'conclusion.outOfDateText' : 'conclusion.outOfDateReviewedText')}</p>}
                    {since && <Since since={since} onOpen={onOpen} />}
                    {evidenceSince.takenOff > 0 && (
                        <p className="text-sm text-content-default" id="count-evidence-taken-off">
                            {t('conclusion.evidenceTakenOff', { count: number(evidenceSince.takenOff) })}
                        </p>
                    )}
                    {evidenceSince.attached > 0 && <p className="text-xs text-content-muted">{t('conclusion.evidenceAttached', { count: number(evidenceSince.attached) })}</p>}
                    {last.review === null && !outOfDate && !results.can.review && !results.closed && <p className="text-xs text-content-muted">{t('conclusion.whoReviews')}</p>}
                </ShadedRow>
            )}
            {open.length > 0 && (
                <div className="text-sm text-content-default" id="count-conclusion-open">
                    <p>{t('conclusion.nowOpen')}</p>
                    <ul className="list-disc space-y-1 pl-5">
                        {open.map((one) => (
                            <li key={one}>{one}</li>
                        ))}
                    </ul>
                    {shown && mayWrite && <p>{t('conclusion.allTheSame')}</p>}
                </div>
            )}
            {!last && !mayWrite && <p className="text-sm text-content-muted">{t('conclusion.noneYet')}</p>}
            {error && (
                <InlineNotice variant="error" id="count-conclusion-error">
                    {error}
                </InlineNotice>
            )}
            {!shown && (
                <div className="flex flex-wrap gap-tight">
                    {results.can.review && (
                        <Button variant={counted ? 'primary' : 'secondary'} onClick={() => (clear(), setReviewing(true))} id="count-review">
                            {t('conclusion.review')}
                        </Button>
                    )}
                    {mayWrite && (
                        <Button variant="secondary" onClick={() => (clear(), setWriting(true))} id="count-conclude-again">
                            {t('conclusion.again')}
                        </Button>
                    )}
                </div>
            )}
            {shown && (
                <form
                    className="space-y-default"
                    id="count-conclusion-form"
                    noValidate
                    onSubmit={(e) => {
                        e.preventDefault();
                        void conclude();
                    }}
                >
                    <FormField label={t('conclusion.yours')} description={t('conclusion.yoursHint')} required error={missing ? t('refused.CONCLUSION_NEEDED') : undefined}>
                        <Textarea
                            id="count-conclusion-text"
                            ref={field}
                            rows={5}
                            maxLength={CONCLUSION_MAX}
                            value={text}
                            onChange={(e) => {
                                setText(e.target.value);
                                setMissing(false);
                                if (began === null) setBegan({ standsOn: results.standsOn, lastSignOff: results.lastSignOff });
                            }}
                        />
                    </FormField>
                    {!mayWrite ? (
                        <InlineNotice variant="warning" id="count-conclusion-ended">
                            {t(results.closed ? 'refused.AUDIT_CLOSED' : results.count.setAside ? 'refused.COUNT_SET_ASIDE' : 'refused.NOT_FIELDWORK')} {t('conclusion.cannotSave')}
                        </InlineNotice>
                    ) : (
                        !busy &&
                        (signedWhile || (began !== null && began.standsOn !== results.standsOn)) && (
                            <InlineNotice variant="warning" id="count-conclusion-changed">
                                {signedWhile && last
                                    ? t(last.review ? 'conclusion.reviewedWhile' : 'conclusion.concludedWhile', { name: (last.review?.by ?? last.by).name ?? tData('someone') })
                                    : t('conclusion.changedWhile')}
                            </InlineNotice>
                        )
                    )}
                    <div className="flex flex-wrap gap-tight">
                        <Button type="submit" variant={counted ? 'primary' : 'secondary'} loading={busy} disabled={busy || !mayWrite} id="count-conclude">
                            {t('conclusion.save')}
                        </Button>
                        {last && (
                            <Button
                                variant="ghost"
                                disabled={busy}
                                onClick={() => {
                                    setWriting(false);
                                    setText('');
                                    setBegan(null);
                                    clear();
                                }}
                            >
                                {t('enter.cancel')}
                            </Button>
                        )}
                    </div>
                </form>
            )}
            {earlier.length > 0 && (
                <Accordion type="single" collapsible className="rounded-lg border border-border-subtle px-4">
                    <AccordionItem value="earlier" density="compact">
                        <AccordionTrigger size="sm" className="min-h-11" id="count-conclusions-earlier">
                            <span className="text-left">{t('conclusion.earlier', { count: number(earlier.length) })}</span>
                        </AccordionTrigger>
                        <AccordionContent size="sm">
                            <ul className="space-y-tight pt-1">
                                {earlier.map((conclusion) => (
                                    <ShadedRow as="li" key={conclusion.ordinal}>
                                        <Said conclusion={conclusion} draw={draw} currency={currency} />
                                    </ShadedRow>
                                ))}
                            </ul>
                        </AccordionContent>
                    </AccordionItem>
                </Accordion>
            )}
            {last && (
                <ConfirmDialog
                    showModal={reviewing}
                    setShowModal={setReviewing}
                    tone="info"
                    title={t('conclusion.reviewTitle')}
                    description={
                        <span id="count-review-text" className="block space-y-tight">
                            {[t('conclusion.reviewText', { name: last.by.name ?? tData('someone') }), ...(open.length > 0 ? [t('conclusion.nowOpen'), ...open] : [])].map((one) => (
                                <span key={one} className="block">
                                    {one}
                                </span>
                            ))}
                        </span>
                    }
                    confirmLabel={t('conclusion.reviewConfirm')}
                    cancelLabel={t('enter.cancel')}
                    onConfirm={async () => void (await act('review', { conclusion: last.ordinal }))}
                />
            )}
        </section>
    );
}
