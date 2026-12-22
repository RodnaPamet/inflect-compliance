/**
 * What a provider accepts as "one tenant's objects": `tenants/<one segment>/`.
 *
 * Its own module so that each provider can ask it without importing the
 * factory that builds the providers.
 */
const TENANT_PREFIX = /^tenants\/([^/\\\0]+)\/$/;

export function isTenantPrefix(prefix: string): boolean {
    const segment = TENANT_PREFIX.exec(prefix)?.[1];
    return segment !== undefined && segment !== '.' && segment !== '..';
}

export function assertTenantPrefix(prefix: string): void {
    if (!isTenantPrefix(prefix)) {
        throw new Error('A prefix delete takes one tenant prefix');
    }
}
