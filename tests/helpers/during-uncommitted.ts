import type { Prisma, PrismaClient } from '@prisma/client';

/**
 * What `act` answers when somebody else's `change` is written but not yet
 * committed as it begins. The change is committed once `act` waits for one of
 * its rows, or has ended without asking for one.
 */
export async function duringUncommitted<T>(
    prisma: PrismaClient,
    change: (tx: Prisma.TransactionClient) => Promise<unknown>,
    act: () => Promise<T>,
): Promise<T> {
    let answer: Promise<T> | undefined;
    await prisma.$transaction(
        async (tx) => {
            await change(tx);
            let ended = false;
            const end = () => {
                ended = true;
            };
            answer = act();
            answer.then(end, end);
            for (let i = 0; i < 400 && !ended; i += 1) {
                const [row] = await tx.$queryRaw<Array<{ waiting: number }>>`
                    SELECT count(*)::int AS waiting FROM pg_stat_activity
                     WHERE pg_backend_pid() = ANY(pg_blocking_pids(pid))`;
                if (row!.waiting > 0) break;
                await new Promise((resolve) => setTimeout(resolve, 25));
            }
        },
        { timeout: 30_000 },
    );
    return answer!;
}
