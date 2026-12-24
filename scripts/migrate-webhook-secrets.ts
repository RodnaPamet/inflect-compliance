/**
 * Seal WEBHOOK rules written before their credentials were stored encrypted, by
 * hand: the HMAC key (`actionConfigJson.secretRef`), the address and the header
 * values move out of the plain JSON column into
 * `AutomationRule.webhookSecretEncrypted` and `webhookDestinationEncrypted`.
 * The daily `data-lifecycle` job does the same, so this is for a dry run, or
 * for not waiting until its next run.
 *
 * A script and not SQL, because the ciphertext is made by the application under
 * each tenant's own key; a SQL backfill would write plaintext into a column the
 * application then tries to decrypt. The work is `sealWebhookRules`
 * (`src/app-layer/automation/webhook-backfill.ts`).
 *
 * Idempotent and safe to run again. A rule nobody has sealed keeps working
 * meanwhile: it fires from its old values, is masked on every read, and is
 * sealed by its next edit.
 *
 * ROTATE. A value this script moves has been in clear in the database, in its
 * audit rows and in every backup taken since the rule was created. Sealing it
 * does not change those copies, so replace it at the receiving end.
 *
 * Usage:
 *   npx tsx scripts/migrate-webhook-secrets.ts [--dry-run]
 */
import { sealWebhookRules } from '@/app-layer/automation/webhook-backfill';
import { logger } from '@/lib/observability/logger';

const DRY_RUN = process.argv.includes('--dry-run');

async function main() {
    const total = await sealWebhookRules({ dryRun: DRY_RUN });

    logger.info('webhook credential sealing complete', {
        component: 'migrate-webhook-secrets',
        dryRun: DRY_RUN,
        ...total,
    });

    if (total.sealed > 0 && !DRY_RUN) {
        logger.warn(
            'ROTATE THESE CREDENTIALS. Each value moved was stored in clear and is ' +
                'present in the audit rows and backups made since the rule was ' +
                'created; encrypting it in place does not change those copies.',
            { component: 'migrate-webhook-secrets', rotateCount: total.sealed },
        );
    }
    if (total.failedTenants > 0) process.exitCode = 1;
}

main()
    .then(() => process.exit())
    .catch((err) => {
        logger.error('webhook credential sealing failed', {
            component: 'migrate-webhook-secrets',
            error: err instanceof Error ? err.message : String(err),
        });
        process.exit(1);
    });
