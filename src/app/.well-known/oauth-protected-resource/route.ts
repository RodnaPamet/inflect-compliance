/**
 * RFC 9728 protected-resource metadata for `/api/mcp` (#6120). Served at the
 * path-inserted location the RFC defines and at the bare well-known path, which
 * some clients try first. See `src/lib/mcp/oauth-metadata.ts`.
 */
import type { NextRequest } from 'next/server';

import { protectedResourceMetadata } from '@/lib/mcp/oauth-metadata';
import { oauthMetadataResponse } from '@/lib/mcp/oauth-metadata-response';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(req: NextRequest) {
    return oauthMetadataResponse(req, 'oauth-protected-resource-metadata', protectedResourceMetadata);
}
