'use client';

/** The checklist of a move (Inflect Business P27): each line, who answered it and with what, the open ones first. */
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';
import { CUTOVER_ITEM_CODES, ITEM_VARIANT, itemAnswersFor, knownOr, variantIn, type CutoverItem, type CutoverWire } from '@/lib/erp/cutover/cutover-ui';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { Facts } from '../../_shared/RecordSheet';
import type { ClosePersonName } from '../../close/use-people';
import { useLineName } from '../use-cutover-send';

/** Where the record is kept that ERP read a line from: the line itself holds only its id. */
function recordHref(tenantSlug: string, item: CutoverItem, bookId: string): string | null {
    if (!item.system || !item.evidenceReference) return null;
    if (item.itemCode === 'MIGRATION_ACCEPTED') return `/t/${tenantSlug}/erp/migration/${encodeURIComponent(item.evidenceReference)}`;
    if (item.itemCode === 'PARALLEL_CERTIFIED') return `/t/${tenantSlug}/erp/parallel?book=${encodeURIComponent(bookId)}&view=certificates`;
    return item.itemCode === 'DRILL' ? `/t/${tenantSlug}/erp/parallel?book=${encodeURIComponent(bookId)}&view=exercises` : null;
}

export function CutoverChecklist({ cutover, nameOf, onAnswer }: { cutover: CutoverWire; nameOf: ClosePersonName; onAnswer: (item: CutoverItem) => void }) {
    const t = useTranslations('modules');
    const { tenantSlug } = useTenantContext();
    const lineName = useLineName();
    const lines = [...cutover.items.filter((i) => i.itemStatus === 'OPEN'), ...cutover.items.filter((i) => i.itemStatus !== 'OPEN')];
    return (
        <div className="space-y-default">
            {cutover.cutoverStatus === 'PLANNED' && !cutover.can.answer && <p className="text-sm text-content-muted" id="erp-cutover-why-no-answer">{t('erp.cutover.checklist.othersAnswer')}</p>}
            <ul className="space-y-default" id="erp-cutover-checklist">
                {lines.map((item) => {
                    const facts: Array<readonly [string, React.ReactNode]> = [
                        ...(item.ownerUserId ? [[t('erp.cutover.answer.owner'), nameOf(item.ownerUserId)] as const] : []),
                        ...(item.backupUserId ? [[t('erp.cutover.answer.backup'), nameOf(item.backupUserId)] as const] : []),
                        ...(item.evidenceReference && !item.system ? [[t('erp.close.evidence'), item.evidenceReference] as const] : []),
                        ...(item.validUntil ? [[t('erp.cutover.answer.validUntil'), formatDate(item.validUntil)] as const] : []),
                        ...(item.formerLastNumber !== null ? [[t('erp.cutover.answer.lastNumber'), String(item.formerLastNumber)] as const] : []),
                        ...(item.answeredAt && item.answeredByUserId ? [[t('erp.cutover.checklist.answered'), `${nameOf(item.answeredByUserId)}, ${formatDateTime(item.answeredAt)}`] as const] : []),
                    ];
                    const record = recordHref(tenantSlug, item, cutover.bookId);
                    return (
                        <li key={item.id} data-testid={`erp-cutover-item-${item.itemCode}`}>
                            <Card className="space-y-default">
                                <div className="flex flex-wrap items-start justify-between gap-compact">
                                    <div className="min-w-0 flex-1 space-y-tight">
                                        <div className="flex flex-wrap items-center gap-compact">
                                            <Heading level={2}>{lineName(item.itemCode, item.itemSubject)}</Heading>
                                            <StatusBadge variant={variantIn(ITEM_VARIANT, item.itemStatus)}>{t(`erp.cutover.itemStatus.${item.itemStatus as 'OPEN' | 'DONE' | 'NOT_NEEDED'}`)}</StatusBadge>
                                        </div>
                                        <p className="text-sm text-content-muted">
                                            {t(`erp.cutover.itemHint.${knownOr(CUTOVER_ITEM_CODES, item.itemCode)}`)}
                                            {item.system && ` ${t('erp.cutover.checklist.system')}`}
                                        </p>
                                    </div>
                                    {cutover.can.answer && itemAnswersFor(item).length > 0 && (
                                        <Button variant="secondary" size="sm" onClick={() => onAnswer(item)} id={`erp-cutover-answer-${item.id}`}>
                                            {t('erp.cutover.answer.act')}
                                        </Button>
                                    )}
                                </div>
                                {facts.length > 0 && <Facts rows={facts} />}
                                {record && (
                                    <p className="text-sm">
                                        <Link href={record} prefetch={false} className="text-content-emphasis underline">
                                            {t('erp.cutover.checklist.record')}
                                        </Link>
                                    </p>
                                )}
                                {item.taskId && item.itemStatus === 'OPEN' && (
                                    <p className="text-sm">
                                        <Link href={`/t/${tenantSlug}/tasks/${encodeURIComponent(item.taskId)}`} prefetch={false} className="text-content-emphasis underline">
                                            {t('erp.cutover.checklist.task')}
                                        </Link>
                                    </p>
                                )}
                            </Card>
                        </li>
                    );
                })}
            </ul>
        </div>
    );
}
