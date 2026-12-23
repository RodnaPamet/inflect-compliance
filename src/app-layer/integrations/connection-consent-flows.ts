/**
 * The sealed consent flows of the integrations an administrator authorizes at
 * the provider. The start route prepares one, the callback reads it
 * (`admin-consent-flow.ts` holds the sealing).
 *
 * @module integrations/connection-consent-flows
 */
import { defineAdminConsentFlow } from './admin-consent-flow';

/** Creates the connection, so there is none to name. */
export const sharePointConsentFlow = defineAdminConsentFlow({
    name: 'sharepoint consent flow',
    cookie: 'inflect_sp_flow',
    callbackPath: '/api/integrations/sharepoint/callback',
    keyLabel: 'inflect-sharepoint-consent-flow-v1',
    legacyCookie: 'sp_oauth_state',
    namesConnection: false,
});

export const mcpServerConsentFlow = defineAdminConsentFlow({
    name: 'mcp server consent flow',
    cookie: 'inflect_mcp_flow',
    callbackPath: '/api/integrations/mcp-server/callback',
    keyLabel: 'inflect-mcp-server-consent-flow-v1',
    legacyCookie: 'mcp_oauth_state',
    namesConnection: true,
});

export const workdayConsentFlow = defineAdminConsentFlow({
    name: 'workday consent flow',
    cookie: 'inflect_wd_flow',
    callbackPath: '/api/integrations/workday/callback',
    keyLabel: 'inflect-workday-consent-flow-v1',
    legacyCookie: 'wd_oauth_state',
    namesConnection: true,
});

export const orangeHrmConsentFlow = defineAdminConsentFlow({
    name: 'orangehrm consent flow',
    cookie: 'inflect_ohrm_flow',
    callbackPath: '/api/integrations/orangehrm/callback',
    keyLabel: 'inflect-orangehrm-consent-flow-v1',
    legacyCookie: 'ohrm_oauth_state',
    namesConnection: true,
});
