# Security Summary

**Reviewed Files**: 22
**Issues Resolved**: 8

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| IP Allowlist Prefix & Token Scope | `src/server/ipAllowlist.ts` | 76 | Prefix checks (`172.2`, `172.3`, `100.`) treated public internet ranges (`172.200.x.x`, `100.0.0.0/8`) as private networks, allowlist entries lacked CIDR support, and the staff Bearer fallback did not explicitly screen out customer account metadata. | High | Fixed | Replaced prefix checks with exact binary IPv4 bitmask CIDR validation (`172.16.0.0/12`, `100.64.0.0/10`, `10.0.0.0/8`, `192.168.0.0/16`, `127.0.0.0/8`), normalized `::ffff:` addresses, added IPv4 CIDR allowlist matching, and rejected customer tokens in Bearer fallback. |
| Quotation Table Permissions & Schema | `supabase/migrations/0034_quotation_security_and_restore_fixes.sql` | 14 | `store_quotation_requests` granted direct `INSERT`/`SELECT` to `anon` with an unrestricted `WITH CHECK (true)` insert policy and lacked the `admin_notes` column used by ERP updates. | High | Fixed | Added `admin_notes text`, revoked direct `anon` table privileges so submissions flow through the validated backend route, and restricted authenticated inserts to `status = 'pending'` matching `current_customer_id()`. |
| Quotation Catalog View & Pricing | `src/server/routes/storefront.ts` | 1867 | `POST /api/store/quotations` queried `item_catalog_view` (blocked when `auth.uid()` is null), skipped variant/tile box conversions, omitted `customer_id`, and lacked rate limiting and `YYYY-MM-DD` date validation. | Medium | Fixed | Switched to `published_store_items_view`, resolved variants and tile `computeTileOrderQty` totals, attached signed-in customer IDs, validated 10-digit phone numbers and ISO dates, and applied `storeCheckoutLimiter`. |
| Backup Restore Data Integrity | `supabase/migrations/0034_quotation_security_and_restore_fixes.sql` | 124 | `restore_workspace_backup` omitted required `product_line` columns on categories/brands, risked inserting `NULL` into `store_orders.customer_id`, and deleted 8 optional Step 2/4 tables without restoring their exported data. | Medium | Fixed | Included `product_line` defaults, filtered `store_orders` on existing `customers`, added export/restore blocks for all optional tables (`breakage_returns`, `sample_issues`, rate cards, commissions, price lists, delivery trips, wishlists, reviews, quotations), and registered `0033`/`0034` in `scripts/setup.mjs`. |
| AI Product Photo Upload Validation | `src/server/routes/ai.ts` | 1906 | `POST /api/ai/suggest-item` forwarded uploaded base64 strings and declared MIME types to the AI provider without checking image type allowlists, byte bounds, or file headers. | Medium | Fixed | Restricted product photos to JPG/PNG/WebP, enforced `32 B–6 MB` decoded byte limits, and checked file signatures with `verifyMagicBytes`. |
| Messaging Recipient Validation | `src/server/routes/messaging.ts` | 39 | `POST /api/messaging/send` forwarded unvalidated strings to email and SMS/WhatsApp gateways. | Low | Fixed | Added email address format validation for `email` channel and 7–15 digit phone validation for `sms`/`whatsapp`. |
| Stale 401 Session Recovery | `src/core/erpFetch.ts`, `src/app/AppProvider.tsx` | 122 | When the server returned `401`, `erpFetch` did not inform the refresher which token failed, so unexpired client-cached tokens were returned unchanged and skipped retry. | Medium | Fixed | Passed `failedToken` into `registerSessionRefresher` so matching rejected tokens always trigger `supabase.auth.refreshSession()`. |
| Storefront Collection Counts & Quotation UX | `src/StorefrontApp.tsx`, `src/modules/storefront/StoreCheckoutDrawer.tsx`, `src/modules/store/OnlineStoreAdminScreen.tsx` | 316 | Storefront category counters used legacy keys (`adhesives_grout`/`accessories_services`), quotation checkout sent `'9999999999'` fallback phone and hid confirmation after clearing cart, and ERP admin quotations lacked strict typing and internal notes editing. | Low | Fixed | Aligned `lineCounts` to `tile_adhesive`/`other_general`, added validated phone input and persistent confirmation banner in `StoreCheckoutDrawer`, and added `StoreQuotationRequestRecord` typing and `admin_notes` saving in `OnlineStoreAdminScreen`. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| API Keys & Secrets | `src/server/config.ts`, `src/server/crypto.ts` | Private credentials (`SUPABASE_SERVICE_ROLE_KEY`, encryption keys, AI provider keys) stay server-side in `process.env` and encrypted DB slots, never bundled into client assets. |
| Customer & Staff Isolation | `src/server/middleware.ts`, `src/server/customerAuth.ts` | Staff ERP routes enforce `requireActiveStaff` + role/module checks and block customer tokens; storefront customer routes verify customer ownership cleanly. |
| Database Queries & RPC Access | `supabase/migrations/0030_phase6_security_hardening.sql`, `0034_quotation_security_and_restore_fixes.sql` | Parameterized Supabase/SQL queries and explicit `REVOKE`/`GRANT` rules prevent anonymous RPC execution and direct table tampering. |
| File Uploads & Restores | `src/server/routes/files.ts`, `src/server/routes/googleDrive.ts`, `src/server/routes/ai.ts` | File paths, MIME allowlists, size bounds, and magic-byte signatures are verified on the server before storing or forwarding uploads. |

## PoC Verification

### Public IP Spoofing via Prefix Match in IP Allowlist

#### Summary
| Field | Value |
|---|---|
| Issue Type | Improper IP Range Validation & Access Bypass |
| Impact | High |
| Affected File | `src/server/ipAllowlist.ts:56-160` |
| Test Scenario | Send `/api/erp/items` request from public IP `172.200.1.1` or `100.63.255.254` while `business.allowed_ips` is configured to `['203.0.113.0/24']`. |

#### How It Was Fixed
Replaced loose string prefix checks (`172.2`, `172.3`, `100.`) with exact binary IPv4 CIDR bitmask evaluation covering only RFC1918 (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`), loopback (`127.0.0.0/8`), and CGNAT (`100.64.0.0/10`) ranges, alongside IPv4-mapped IPv6 normalization and customer-token exclusion in the Bearer fallback.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Request with client IP `172.200.1.1` arrives at `requireIpAllowlist` (`src/server/ipAllowlist.ts:183`) | Enters allowlist middleware |
| 2 | `normalizeIp` + `isLoopbackOrPrivateIp` parses `172.200.1.1` to uint32 and tests `isIpv4InCidr(..., 0xac100000, 12)` (`src/server/ipAllowlist.ts:87-105`) | Returns `false` (not in `172.16.0.0/12`) |
| 3 | `matchesAllowlistEntry` tests against `['203.0.113.0/24']` (`src/server/ipAllowlist.ts:110-130`) | Returns `false`; HTTP `403` returned |

#### Conclusion
**Fix Verified** - Public IPs starting with `172.2`, `172.3`, or `100.` outside RFC1918/CGNAT can no longer bypass the IP allowlist.

### Anonymous Direct Table Tampering on Store Quotation Requests

#### Summary
| Field | Value |
|---|---|
| Issue Type | Overly Permissive Anonymous Database Policy |
| Impact | High |
| Affected File | `supabase/migrations/0034_quotation_security_and_restore_fixes.sql:14-27` |
| Test Scenario | Anonymous Supabase REST `INSERT` into `public.store_quotation_requests` attempting to set `status = 'converted'`. |

#### How It Was Fixed
Revoked all `PUBLIC` and `anon` table privileges on `public.store_quotation_requests` and replaced the `WITH CHECK (true)` insert policy with an `authenticated` customer-only policy enforcing `status = 'pending'` and `customer_id = public.current_customer_id()`. Public/storefront submissions go through `/api/store/quotations`, which validates prices and status server-side.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Direct REST client sends `INSERT` using the public `anon` role (`supabase/migrations/0034_quotation_security_and_restore_fixes.sql:16`) | Denied by missing `anon` `INSERT` privilege |
| 2 | Authenticated customer submits `POST /api/store/quotations` (`src/server/routes/storefront.ts:1867`) | Rate-limited and schema-validated |
| 3 | Server queries `published_store_items_view`, computes variant/tile pricing, and sets `status: 'pending'` (`src/server/routes/storefront.ts:1931-1988`) | **Handled Safely** |

#### Conclusion
**Fix Verified** - Anonymous REST callers cannot insert or forge statuses on `store_quotation_requests`, and storefront submissions compute pricing server-side from published items.

### Unvalidated Base64 Payload in AI Product Suggestion Route

#### Summary
| Field | Value |
|---|---|
| Issue Type | Unvalidated File Upload / Signature Mismatch |
| Impact | Medium |
| Affected File | `src/server/routes/ai.ts:1906-1923` |
| Test Scenario | Authenticated staff sends non-image HTML/script payload disguised with `mimeType: 'image/jpeg'` to `POST /api/ai/suggest-item`. |

#### How It Was Fixed
Added strict MIME allowlisting (`image/jpeg`, `image/png`, `image/webp`), decoded buffer bounds (`32 B–6 MB`), and `verifyMagicBytes(fileBuffer, mimeType)` validation matching the purchase bill scanner route.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Request arrives at `POST /api/ai/suggest-item` (`src/server/routes/ai.ts:1886`) | Auth & role validated |
| 2 | Decoded buffer checked against `allowedImageMimes`, size bounds, and `verifyMagicBytes(fileBuffer, mimeType)` (`src/server/routes/ai.ts:1907-1922`) | Signature mismatch detected |
| 3 | Handler rejects request before calling `callAiStructuredJson` (`src/server/routes/ai.ts:1919-1922`) | HTTP `400` returned |

#### Conclusion
**Fix Verified** - Spoofed or oversized non-image uploads are rejected before reaching external AI providers.
