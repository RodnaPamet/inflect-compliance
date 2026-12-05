/**
 * RFC 8414 authorization-server metadata (#6120): the token-exchange endpoint
 * and nothing else. See `src/lib/mcp/oauth-metadata.ts`.
 */
import type { NextRequest } from 'next/server';

import { authorizationServerMetadata } from '@/lib/mcp/oauth-metadata';
import { oauthMetadataResponse } from '@/lib/mcp/oauth-metadata-response';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(req: NextRequest) {
    return oauthMetadataResponse(req, 'oauth-authorization-server-metadata', authorizationServerMetadata);
}
