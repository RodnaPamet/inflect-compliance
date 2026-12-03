import { apiRefusalMessage } from '@/lib/api-error';

/** The server's reason for a 4xx, or the fallback for anything else. */
export async function refusalOf(res: Response, fallback: string): Promise<string> {
    if (res.status >= 500) return fallback;
    const body: unknown = await res.json().catch(() => null);
    return apiRefusalMessage(body, fallback);
}
