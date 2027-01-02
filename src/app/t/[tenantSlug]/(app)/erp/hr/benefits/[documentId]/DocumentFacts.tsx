'use client';

/** What was handed over, as it was recorded, with the absence it covers and what is known of the insured service. */
import { Button } from '@/components/ui/button';
import { cardVariants } from '@/components/ui/card';
import { Heading } from '@/components/ui/typography';
import type { ApplicationDetails, SickNoteDetails } from '@/lib/erp/benefits/contract';
import { CAPACITY_WORDS, LEAVE_WORDS, type Words } from '@/lib/erp/benefits/noi-words';
import type { BenefitDocumentDetail } from '@/lib/erp/benefits/wire';
import { cn } from '@inflect/ui/lib/cn';
import { formatDate } from '@inflect/ui/lib/format-date';
import { Facts, type Fact } from '../../Facts';
import { useHrT, type HrTranslate } from '../../use-hr-ui';
import { useNoiWords } from '../use-noi-words';

const range = (t: HrTranslate, from: string, to: string) => t('erp.benefits.absence.option', { from: formatDate(from), to: formatDate(to) });

function noteFacts(t: HrTranslate, d: SickNoteDetails): Fact[] {
    return [
        { label: t('erp.benefits.field.number'), value: d.number },
        { label: t('erp.benefits.field.reason'), value: t(`erp.benefits.reason.${d.reason}`) },
        { label: t('erp.benefits.field.issuedOn'), value: formatDate(d.issuedOn) },
        { label: t('erp.benefits.field.leave'), value: range(t, d.leaveFrom, d.leaveTo) },
        {
            label: t('erp.benefits.field.continuation'),
            value: d.continuesNumber ? t('erp.benefits.continuationOf', { number: d.continuesNumber }) : t(`erp.benefits.continuation.${d.continuation}`),
        },
        { label: t('erp.benefits.field.logNumber'), value: d.logNumber },
    ];
}

type Say = (words: Words) => string;

function applicationFacts(t: HrTranslate, say: Say, d: ApplicationDetails): Fact[] {
    const notStated = t('erp.benefits.service.notStated');
    return [
        { label: t('erp.benefits.field.form'), value: t(`erp.benefits.form.${d.form}`) },
        { label: t('erp.benefits.field.capacity'), value: d.capacity === null ? notStated : say(CAPACITY_WORDS[d.capacity]) },
        ...(d.leaveReason === null ? [] : [{ label: t('erp.benefits.field.leaveReason'), value: say(LEAVE_WORDS[d.leaveReason]) }]),
        { label: t('erp.benefits.field.leave'), value: range(t, d.leaveFrom, d.leaveTo) },
        {
            label: t('erp.benefits.field.order'),
            value: d.leaveOrder ? t('erp.benefits.orderOf', { number: d.leaveOrder.number, date: formatDate(d.leaveOrder.signedOn) }) : t('erp.hr.common.none'),
        },
        ...(d.dischargedOn ? [{ label: t('erp.benefits.field.dischargedOn'), value: formatDate(d.dischargedOn) }] : []),
        ...(d.adoption
            ? [
                  { label: t('erp.benefits.field.handedOverOn'), value: formatDate(d.adoption.handedOverOn) },
                  { label: t('erp.benefits.field.courtOn'), value: formatDate(d.adoption.courtOn) },
              ]
            : []),
        ...d.children.flatMap((c) => [
            { label: t('erp.benefits.field.childName'), value: c.fullName },
            { label: t('erp.benefits.field.childBornOn'), value: formatDate(c.bornOn) },
            ...(c.birthCertificate
                ? [{
                      label: t('erp.benefits.field.birthCertificate'),
                      value: c.birthCertificate.issuedOn ? t('erp.benefits.orderOf', { number: c.birthCertificate.number, date: formatDate(c.birthCertificate.issuedOn) }) : c.birthCertificate.number,
                  }]
                : []),
        ]),
        { label: t('erp.benefits.field.logNumber'), value: d.logNumber },
    ];
}

export function DocumentFacts({ doc, onOpenDetails }: { doc: BenefitDocumentDetail; onOpenDetails: () => void }) {
    const t = useHrT();
    const say = useNoiWords();
    const { details, service } = doc;
    const months = (state: string, on: string | null) => (on ? t('erp.benefits.service.withDay', { state: t(`erp.benefits.serviceState.${state}`), date: formatDate(on) }) : t(`erp.benefits.serviceState.${state}`));
    return (
        <section className={cn(cardVariants(), 'space-y-default')} aria-labelledby="erp-benefit-facts-heading" id="erp-benefit-facts">
            <div className="flex flex-wrap items-center justify-between gap-tight">
                <Heading level={2} id="erp-benefit-facts-heading">
                    {t('erp.benefits.facts.title')}
                </Heading>
                <Button variant="secondary" size="sm" onClick={onOpenDetails} id="erp-benefit-open-details">
                    {t('erp.benefits.details.open')}
                </Button>
            </div>
            <Facts items={details.form === 'SICK_NOTE' ? noteFacts(t, details) : applicationFacts(t, say, details)} />
            <Heading level={3}>{t('erp.benefits.facts.around')}</Heading>
            <Facts
                items={[
                    ...(details.form === 'SICK_NOTE'
                        ? [{ label: t('erp.benefits.field.absence'), value: doc.absence ? range(t, doc.absence.from, doc.absence.to) : t('erp.benefits.absence.notLinked'), id: 'erp-benefit-absence' }]
                        : []),
                    { label: t('erp.benefits.service.sixMonths'), value: service ? months(service.sixMonths, service.sixMonthsReachedOn) : t('erp.benefits.service.notStated') },
                    { label: t('erp.benefits.service.twelveMonths'), value: service ? months(service.twelveMonths, service.twelveMonthsReachedOn) : t('erp.benefits.service.notStated') },
                    ...(service
                        ? [
                              { label: t('erp.benefits.service.evidence'), value: service.evidenceReference },
                              { label: t('erp.benefits.service.statedBy'), value: t('erp.benefits.by', { name: service.statedByName ?? t('erp.hr.common.nameUnknown'), date: formatDate(service.statedAt) }) },
                          ]
                        : []),
                    { label: t('erp.benefits.facts.lastCorrectionOn'), value: formatDate(doc.lastCorrectionOn) },
                    { label: t('erp.benefits.facts.keepUntil'), value: formatDate(doc.keepUntil) },
                ]}
            />
        </section>
    );
}
