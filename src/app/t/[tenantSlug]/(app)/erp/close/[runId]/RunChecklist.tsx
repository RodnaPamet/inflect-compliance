'use client';

/**
 * The checklist of a month's close (Inflect Business P18): every source and
 * step with its figures, what holds it, and who signed it. A line is signed
 * only while it agrees, and a line that moved after its signature is shown as
 * changed until somebody signs it again. A warning is shown apart from what
 * holds a line, because it holds nothing.
 */
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { CLOSE_ITEM_VARIANT, closeItemStanding, closeSourceStated, isWorkingClose, maySignItem, type CloseItemWire, type CloseRights, type CloseRunWire } from '@/lib/erp/close/close-ui';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { BlockerList } from './BlockerList';
import { ExplainedList } from './ExplainedList';
import { FigureList } from './FigureList';
import type { ClosePersonName } from '../use-people';

export function RunChecklist({
    run,
    rights,
    nameOf,
    onSign,
    onTab,
}: {
    run: CloseRunWire;
    rights: CloseRights;
    nameOf: ClosePersonName;
    onSign: (item: CloseItemWire) => void;
    onTab: (tab: 'balances' | 'entries') => void;
}) {
    const t = useTranslations('modules');
    const { tenantSlug } = useTenantContext();
    const working = isWorkingClose(run.closeStatus);
    return (
        <ul className="space-y-default" id="erp-close-checklist">
            {run.items.map((item) => {
                const standing = closeItemStanding(item);
                const { reading } = item;
                return (
                    <li key={item.itemCode} data-testid={`erp-close-item-${item.itemCode}`}>
                        <Card className="space-y-default">
                            <div className="flex flex-wrap items-start justify-between gap-compact">
                                <div className="min-w-0 space-y-tight">
                                    <div className="flex flex-wrap items-center gap-compact">
                                        <Heading level={2}>{t(`erp.close.item.${item.itemCode}`)}</Heading>
                                        <StatusBadge variant={CLOSE_ITEM_VARIANT[standing]}>{t(`erp.close.standing.${standing}`)}</StatusBadge>
                                    </div>
                                    <p className="text-sm text-content-muted">{t(standing === 'NOTHING' ? 'erp.close.nothingThisMonth' : `erp.close.itemHint.${item.itemCode}`)}</p>
                                </div>
                                {maySignItem(run, item, rights) && (
                                    <Button variant="secondary" size="sm" onClick={() => onSign(item)} id={`erp-close-sign-${item.itemCode}`}>
                                        {t(standing === 'CHANGED' ? 'erp.close.run.signAgain' : 'erp.close.run.sign')}
                                    </Button>
                                )}
                            </div>
                            {working && reading?.applies && reading.blockers.length > 0 && (
                                <BlockerList blockers={reading.blockers} bookId={run.bookId} periodCode={run.periodCode} currency={run.currency} onTab={onTab} />
                            )}
                            {working && reading?.applies && (reading.warnings ?? []).length > 0 && (
                                <InlineNotice variant="warning" title={t('erp.close.warnings')}>
                                    <BlockerList blockers={reading.warnings ?? []} bookId={run.bookId} periodCode={run.periodCode} currency={run.currency} onTab={onTab} />
                                </InlineNotice>
                            )}
                            {working && standing === 'HELD' && reading?.blockers.length === 0 && (
                                <p className="text-sm text-content-default">{t('erp.close.differs')}</p>
                            )}
                            {working && standing === 'CHANGED' && <p className="text-sm text-content-default">{t('erp.close.changedSinceSigned')}</p>}
                            {reading?.applies && <FigureList figures={reading.figures} itemCode={item.itemCode} sourceStated={closeSourceStated(reading)} />}
                            {reading?.explained && <ExplainedList explained={reading.explained} itemCode={item.itemCode} currency={run.currency} />}
                            {item.itemCode === 'INVENTORY' && (
                                <Link
                                    href={`/t/${tenantSlug}/erp/stock-reconciliation?book=${encodeURIComponent(run.bookId)}&period=${run.periodCode}`}
                                    prefetch={false}
                                    className="text-sm text-content-emphasis underline"
                                    id="erp-close-stock-check"
                                >
                                    {t('erp.close.place.stock')}
                                </Link>
                            )}
                            {(item.signedAt || (item.task && standing !== 'NOTHING')) && (
                                <p className="flex flex-wrap items-center gap-x-compact gap-y-tight text-xs text-content-muted">
                                    {item.signedAt && <span>{t('erp.close.signedBy', { name: nameOf(item.signedByUserId, 'by'), when: formatDateTime(item.signedAt) })}</span>}
                                    {item.task && standing !== 'NOTHING' && (
                                        <Link href={`/t/${tenantSlug}/tasks/${item.task.id}`} prefetch={false} className="underline">
                                            {t('erp.close.task', { name: nameOf(item.task.assigneeUserId) })}
                                        </Link>
                                    )}
                                </p>
                            )}
                        </Card>
                    </li>
                );
            })}
        </ul>
    );
}
