# 2026-12-10 — Product edition on the organization (Infleqt Audit 0b)

## Design

Infleqt Audit is Inflect Compliance narrowed for one organization's people, in
the same app and database (`docs/infleqt-audit-roadmap.md`, owner decisions of
2026-12-10). This step adds the setting and the gates; nothing uses the audit
edition until the platform operator sets it on an organization.

```
Organization.productEdition   COMPLIANCE (default) | AUDIT
        │
        ├─ sign-in claims: memberships[].edition = 'AUDIT' (absent otherwise)
        │       └─ edge middleware: a tenant path outside the allowlist is a
        │          403 (API) or a 303 to the workspace dashboard (page)
        │
        └─ database read (the authority):
                ├─ getTenantCtx / getLegacyCtx, session or API key: 403 NOT_IN_EDITION
                └─ the (app) layout: redirect to the workspace dashboard
```

The allowlist is one pure module, `src/lib/edition/edition.ts`, asked by the
edge, the server gates and (in 0c) the navigation. It lists first path segments
under `/t/[slug]/` and `/api/t/[slug]/`, second segments under `admin`, and the
flat `/api/<root>` routes.

## Files

| File | Role |
| --- | --- |
| `prisma/schema/enums.prisma`, `auth.prisma`, migration `20261210120000_org_product_edition` | The `ProductEdition` type, the column, the audit action |
| `src/lib/edition/edition.ts` | The allowlists and the pure admit and refusal functions |
| `src/lib/edition/tenant-edition.ts` | The server's one reader and the API and page gates |
| `src/app-layer/usecases/org-product-edition.ts` | The one writer, audited |
| `src/app/api/admin/organizations/[slug]/edition/route.ts` | The platform operator's route |
| `src/auth.ts`, `src/middleware.ts`, `src/app-layer/context.ts`, the `(app)` layout | The claim and the three gates |

## Decisions

- **The platform operator sets the edition, never the organization.** A firm
  that could set it could give itself the whole product. The route takes the
  platform key; there is no session path to the writer.
- **An allowlist, not a hide list.** A page or route added to the product is
  outside the audit edition until somebody lists it.
- **No organization is COMPLIANCE; an unknown stored value is AUDIT.** A
  workspace with no organization is the product as it always was. A value a
  build does not know must not widen what is reachable, so it reads as the
  narrower product.
- **The claim carries the edition only when it is not COMPLIANCE**, so no
  existing session cookie grows. A session minted before the edition was set
  has no claim for it, and the server gates, which read the database, refuse
  what the edge let through.
- **The database read is not cached.** It is one indexed read per API request
  of a workspace that has an organization. A cache would make a change of
  edition take effect late, and the gate is the authority.
- **A call to the context builder with no request is not judged there.** That
  is a server component, whose page the `(app)` layout has already judged from
  the path the middleware stamps. A missing path is refused for an audit
  workspace, since nothing shows the page is in the edition.
- **What is deliberately not here.** Navigation, the command palette and
  notifications still list everything (0c). Branding, AI refusal as features
  and sign-up on the product's host are 0d. The test that walks every route on
  disk as every role is 0H.
