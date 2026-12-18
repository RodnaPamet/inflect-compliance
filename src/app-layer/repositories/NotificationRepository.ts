import { PrismaTx } from '@/lib/db-context';
import { RequestContext } from '../types';

export class NotificationRepository {
    static async listMine(db: PrismaTx, ctx: RequestContext) {
        return db.notification.findMany({
            // A bell about a module's record is listed only while the
            // workspace holds the module (Inflect Business P02.H), as the
            // record itself is; a context that names no modules holds none.
            where: {
                tenantId: ctx.tenantId,
                userId: ctx.userId,
                // A row the person marked done is off the bell (P9).
                archivedAt: null,
                OR: [{ sourceModule: null }, { sourceModule: { in: [...(ctx.heldModules ?? [])] } }],
            },
            orderBy: { createdAt: 'desc' },
            take: 50,
        });
    }

    static async markAsRead(db: PrismaTx, ctx: RequestContext, id: string) {
        return db.notification.updateMany({
            where: { id, tenantId: ctx.tenantId, userId: ctx.userId },
            // `readAt` is set with it, by trigger for every writer (P9); named
            // here too so the row says when.
            data: { read: true, readAt: new Date() },
        });
    }
}
