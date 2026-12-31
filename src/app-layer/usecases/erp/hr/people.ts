/** The HR directory's people, offered when an employment is opened (Inflect Business P22.1). */
import { runInTenantReadContext } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import type { HrPersonOption } from '@/lib/erp/hr/wire';
import { assertErpHr, openEmploymentWhere } from './policy';
import { escapeLike } from '@/lib/db/like-text';

const PEOPLE_TAKE = 20;

/** The first people by name whose name holds `q`. Read from `Employee`, never written. */
export async function searchHrPeople(ctx: RequestContext, q = ''): Promise<HrPersonOption[]> {
    await assertErpHr(ctx, 'manage', 'Employee');
    const text = q.trim();
    return runInTenantReadContext(ctx, async (db) => {
        const people = await db.employee.findMany({
            where: { tenantId: ctx.tenantId, ...(text ? { fullName: { contains: escapeLike(text), mode: 'insensitive' as const } } : {}) },
            select: { id: true, fullName: true },
            orderBy: [{ fullName: 'asc' }, { id: 'asc' }],
            take: PEOPLE_TAKE,
        });
        const live = await db.erpEmployment.findMany({
            where: {
                tenantId: ctx.tenantId, employeeId: { in: people.map((p) => p.id) }, status: { notIn: ['ENDED', 'CANCELLED'] },
                ...openEmploymentWhere(ctx),
            },
            select: { employeeId: true },
            take: PEOPLE_TAKE,
        });
        const employed = new Set(live.map((e) => e.employeeId));
        return people.map((p) => ({ employeeId: p.id, name: p.fullName, hasLiveEmployment: employed.has(p.id) }));
    });
}
