/**
 * A person's public links and the import sources they connected end with their
 * membership (Platform's `usecases/leaver-access.ts`, owner decision
 * 2026-12-29), on every path that ends one: until then only a removal did.
 *
 * Both through the module's own endings: `endPublicLinks`, which every ending
 * goes through, and the removal of a source, which destroys its credential
 * (decision 722).
 */
import type { LeaverAccessSource } from '@/app-layer/usecases/leaver-access-types';
import { ImportSourceRepository } from '@/app-layer/repositories/pm/ImportRepository';
import { PublicLinkRepository } from '@/app-layer/repositories/pm/PublicLinkRepository';

import { removeImportSourcesOfLeaverInTx } from './import-source';
import { withPmRowsVisible } from './pm-rows-visible';
import { endPublicLinks } from './public-link-end';

const PUBLIC_LINK: LeaverAccessSource = {
    count: (db, scope, now) => withPmRowsVisible(db, () => PublicLinkRepository.countMadeBy(db, scope, now)),
    // No names: a project's or a page's may not be the reader's to see.
    read: (db, scope, now, take) =>
        withPmRowsVisible(db, async () =>
            (await PublicLinkRepository.madeBy(db, scope, now, take)).map((r) => ({
                id: r.id, tenantId: r.tenantId, userId: r.createdByUserId, name: null, createdAt: r.createdAt, lastUsedAt: r.lastOpenedOn,
            }))),
    // One by one: a workspace holds a hundred at most, and each person's end is an entry of the module's own.
    stop: (db, ctx, makers) =>
        withPmRowsVisible(db, async () => {
            const stopped: Array<{ id: string; userId: string }> = [];
            for (const userId of makers) stopped.push(...(await endPublicLinks(db, ctx, { madeBy: userId }, 'MAKER_LEFT')).map((id) => ({ id, userId })));
            return stopped;
        }),
};

const IMPORT_SOURCE: LeaverAccessSource = {
    count: (db, scope) => withPmRowsVisible(db, () => ImportSourceRepository.countConnectedBy(db, scope)),
    read: (db, scope, _now, take) =>
        withPmRowsVisible(db, async () =>
            (await ImportSourceRepository.connectedBy(db, scope, take)).map((r) => ({
                id: r.id, tenantId: r.tenantId, userId: r.connectedByUserId, name: null, createdAt: r.createdAt, lastUsedAt: r.lastUsedAt,
            }))),
    stop: (db, ctx, makers) =>
        withPmRowsVisible(db, async () => {
            const stopped: Array<{ id: string; userId: string }> = [];
            for (const userId of makers) stopped.push(...(await removeImportSourcesOfLeaverInTx(db, ctx, userId)).map((id) => ({ id, userId })));
            return stopped;
        }),
};

export const pmLeaverAccess = { PUBLIC_LINK, IMPORT_SOURCE };
