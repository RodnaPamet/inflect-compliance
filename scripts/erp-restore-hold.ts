/**
 * Place ERP's restore hold in a workspace after a database restore (Inflect
 * Business P27). Run once the restored database is up, before any worker or web
 * process starts on it.
 *
 *   npx tsx scripts/erp-restore-hold.ts --tenant <slug> --restored-from <ISO time> --manifest <file.json> [--confirm]
 *
 * Without `--confirm` it reads the manifest and prints what it names, and
 * neither reads nor writes the database. The manifest (`erp-restore-manifest/1`,
 * see `src/lib/erp/restore-hold.ts`) names ids, numbers and hashes. Only counts
 * and the hold's id are printed, never the workspace, a name or an amount.
 *
 * Releasing is not this script's: the workspace's owner settles what was lost
 * and releases the hold in ERP. See docs/runbooks/erp-cutover.md.
 */
import { readFileSync } from 'node:fs';
import { AppError } from '@/lib/errors/types';
import { ErpRestoreManifestError, manifestCounts, parseErpRestoreManifest } from '@/lib/erp/restore-hold';

const USAGE = 'usage: --tenant <slug> --restored-from <ISO time> --manifest <file> [--confirm]';

function parseArgs(argv: readonly string[]): { tenant: string; restoredFrom: Date; manifestPath: string; confirm: boolean } | string {
    const value = (flag: string): string | undefined => {
        const at = argv.indexOf(flag);
        return at >= 0 ? argv[at + 1] : undefined;
    };
    const [tenant, restoredFrom, manifestPath] = ['--tenant', '--restored-from', '--manifest'].map(value);
    if (!tenant || !restoredFrom || !manifestPath) return USAGE;
    // A time with no zone would be read in the server's own.
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(restoredFrom) || Number.isNaN(new Date(restoredFrom).getTime())) {
        return 'The restore point is not a time with its zone, such as 2026-12-31T02:00:00Z.';
    }
    return { tenant, restoredFrom: new Date(restoredFrom), manifestPath, confirm: argv.includes('--confirm') };
}

export async function main(argv: readonly string[]): Promise<number> {
    const args = parseArgs(argv);
    if (typeof args === 'string') {
        process.stderr.write(`${args}\n`);
        return 2;
    }
    let manifest;
    try {
        manifest = parseErpRestoreManifest(JSON.parse(readFileSync(args.manifestPath, 'utf8')));
    } catch (err) {
        process.stderr.write(`${err instanceof ErpRestoreManifestError ? err.message : 'The manifest could not be read as JSON.'}\n`);
        return 2;
    }
    if (!args.confirm) {
        process.stdout.write(`${JSON.stringify({ preflight: true, manifest: manifestCounts(manifest) })}\n`);
        return 0;
    }
    const { placeErpRestoreHold } = await import('@/app-layer/usecases/erp/restore-hold');
    const { tenantId: _tenantId, ...placed } = await placeErpRestoreHold({ tenantSlug: args.tenant, restoredFromAt: args.restoredFrom, manifest });
    process.stdout.write(`${JSON.stringify({ placed: true, ...placed })}\n`);
    return 0;
}

if (require.main === module) {
    void main(process.argv.slice(2)).then(
        (code) => process.exit(code),
        (err: unknown) => {
            // A database error can carry a row's values, so only its kind is printed.
            const said = err instanceof AppError ? err.message : `The hold was not placed (${err instanceof Error ? err.name : 'unknown error'}).`;
            process.stderr.write(`${said}\n`);
            process.exit(1);
        },
    );
}
