'use client';

/**
 * Sign a set (Inflect Business P27.1). The proof is read with the accounts
 * the person chose, and the signature names that proof's version and
 * fingerprint, so what is signed is what was on screen.
 */
import { useEffect, useState } from 'react';
import { useLocale } from 'next-intl';
import { InlineNotice } from '@/components/ui/inline-notice';
import { migrationManifestPath, migrationMoney, migrationPackPath, type MigrationPackWire, type MigrationPreviewWire } from '@/lib/erp/cutover/migration-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { ActModal } from '../../_shared/ActModal';
import { SelectField } from '../../_shared/SelectField';
import { useErpT } from '../../_shared/use-erp-ui';
import { accountOption, useCloseAccounts } from '../../close/[runId]/use-close-accounts';
import { useMigrationSend } from '../use-migration-send';
import type { PackActs } from './PackClient';
import { FindingList } from './PackOverview';

export function SignModal({ pack, acts, onClose }: { pack: MigrationPackWire; acts: PackActs; onClose: () => void }) {
    const t = useErpT();
    const locale = useLocale();
    const act = useMigrationSend(acts.stale);
    const [rounding, setRounding] = useState('');
    const [stockCounter, setStockCounter] = useState('');
    // Each stays asked once it was needed: choosing the account is what makes the finding go.
    const [asked, setAsked] = useState({ rounding: false, stock: false });
    const read = useTenantSWR<MigrationPreviewWire>(migrationManifestPath(pack.id, { rounding, stockCounter }));
    const { mutate } = read;
    useEffect(() => void mutate(), [mutate]);
    const accounts = useCloseAccounts(pack.bookId, 'NONE');
    const options = accounts.accounts.map(accountOption);
    const proof = read.data;
    const cents = Object.entries(proof?.manifest.standingCents ?? {});
    const has = (code: string) => proof?.findings.some((f) => f.code === code) ?? false;
    const needs = { rounding: has('ERP_MIGRATION_ROUNDING_ACCOUNT'), stock: has('ERP_MIGRATION_STOCK_COUNTER_ACCOUNT') };
    if ((needs.rounding && !asked.rounding) || (needs.stock && !asked.stock)) setAsked({ rounding: asked.rounding || needs.rounding, stock: asked.stock || needs.stock });

    const [changed, setChanged] = useState(false);
    async function sign() {
        if (!proof) return;
        setChanged(false);
        const done = await act.send(`${migrationPackPath(pack.id)}/sign`, {
            expectedVersion: proof.version, manifestHash: proof.manifestHash,
            ...(rounding ? { roundingAccountCode: rounding } : {}), ...(stockCounter ? { stockCounterAccountCode: stockCounter } : {}),
        });
        if (done.ok) acts.done(t('erp.migration.pack.signedDone'));
        else if (done.reason === 'ERP_MIGRATION_MANIFEST_CHANGED' || done.reason === 'ERP_MIGRATION_NOT_PROVEN') {
            // Read the new proof and let the person look at it before signing again.
            act.setError(null);
            setChanged(true);
            void mutate();
            acts.reread();
        }
    }
    return (
        <ActModal
            id="erp-migration-sign-dialog" size="lg" title={t('erp.migration.sign.title')} description={t('erp.migration.sign.description')} confirm={t('erp.migration.sign.confirm')}
            dismiss={t('erp.migration.action.cancel')} act={act} onConfirm={() => void sign()} onClose={onClose} disabled={!proof || proof.findings.length > 0 || read.isValidating}
        >
            {changed && <InlineNotice variant="warning" id="erp-migration-sign-changed">{t('erp.migration.sign.changed')}</InlineNotice>}
            {asked.rounding && <SelectField id="erp-migration-sign-rounding" label={t('erp.migration.sign.rounding')} hint={t('erp.migration.sign.roundingHint')} required search value={rounding} options={options} onChange={setRounding} />}
            {asked.stock && <SelectField id="erp-migration-sign-stock" label={t('erp.migration.sign.stockCounter')} hint={t('erp.migration.sign.stockCounterHint')} required search value={stockCounter} options={options} onChange={setStockCounter} />}
            {proof ? (
                <>
                    {proof.findings.length > 0 ? (
                        <FindingList findings={proof.findings} currency={pack.sourceCurrency} />
                    ) : (
                        <InlineNotice variant="success" id="erp-migration-sign-ready">{t('erp.migration.findings.none')}</InlineNotice>
                    )}
                    {cents.length > 0 && (
                        <InlineNotice variant="info" id="erp-migration-sign-cents">
                            <p>{t('erp.migration.sign.cents')}</p>
                            {cents.map(([name, amount]) => <p key={name} className="tabular-nums">{t('erp.migration.figure.account', { name, amount: migrationMoney(amount, 'EUR', locale) })}</p>)}
                        </InlineNotice>
                    )}
                    <div className="text-sm">
                        <p className="text-xs text-content-muted">{t('erp.migration.overview.fingerprint')}</p>
                        <p className="break-all font-mono text-xs text-content-default">{proof.manifestHash}</p>
                    </div>
                    <p className="text-sm text-content-muted">{t('erp.migration.sign.alone')}</p>
                </>
            ) : read.error ? (
                <InlineNotice variant="error" id="erp-migration-sign-error">{t('erp.migration.overview.proofFailed')}</InlineNotice>
            ) : (
                <p className="text-sm text-content-muted">{t('erp.migration.sign.reading')}</p>
            )}
        </ActModal>
    );
}
