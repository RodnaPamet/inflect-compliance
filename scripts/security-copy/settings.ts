/** The settings of the copy: secrets of its own, and the least a production server starts with. Pure, so that a test starts the settings check with them. */
import { COPY_BASE, COPY_TARGETS } from './targets';

/** No one signs in to the copy with Google or Microsoft: a production server asks for the four all the same. */
const NOT_USED = 'not-used-in-the-copy';

export function settingsOfCopy(secret: () => string): Record<string, string> {
    const [database, redis, session] = [secret(), secret(), secret()];
    const url = `postgresql://inflect:${database}@postgres:5432/inflect?schema=public`;
    return {
        NODE_ENV: 'production',
        POSTGRES_PASSWORD: database,
        DATABASE_URL: url,
        DIRECT_DATABASE_URL: url,
        REDIS_PASSWORD: redis,
        REDIS_URL: `redis://:${redis}@redis:6379`,
        AUTH_SECRET: session,
        NEXTAUTH_SECRET: session,
        JWT_SECRET: secret(),
        DATA_ENCRYPTION_KEY: secret(),
        AUTH_URL: COPY_BASE,
        NEXTAUTH_URL: COPY_BASE,
        APP_URL: COPY_BASE,
        AUTH_TRUST_HOST: 'true',
        GOOGLE_CLIENT_ID: NOT_USED,
        GOOGLE_CLIENT_SECRET: NOT_USED,
        MICROSOFT_CLIENT_ID: NOT_USED,
        MICROSOFT_CLIENT_SECRET: NOT_USED,
        STORAGE_PROVIDER: 'local',
        UPLOAD_DIR: '/data/uploads',
        FILE_STORAGE_ROOT: '/data/uploads',
        MODULE_PREVIEW_PM_TENANTS: COPY_TARGETS.islestone.workspace,
        SEED_PASSWORD: secret().slice(0, 20),
    };
}
