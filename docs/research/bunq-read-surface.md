# bunq read-only finance surface

Status: resolved research for v0.1.0 planning  
Source snapshot: 2026-08-28

## Decision summary

The smallest useful, defensible v0.1 surface is:

1. discover the bunq user represented by each configured connection;
2. list that user's monetary accounts, balances, status, currency, and aliases;
3. page through executed payments per monetary account and fetch one payment by ID;
4. optionally fetch card-transaction detail (`MasterCardAction`) and receipt metadata on demand;
5. derive finance views from those records without presenting derived totals, transfers, or categories as bunq resources.

`Payment` should be the ledger record for v0.1. It represents incoming and outgoing payments, its signed amount is relative to the selected monetary account, and bunq says card payments also appear as regular payments. `MasterCardAction` is a separate card-specific view with merchant, MCC, authorization, local-currency, and billing-currency detail; it must not become a second ledger mutation. ([Payment object](https://doc.bunq.com/basics/bunq-api-objects/payment.md), [Card object](https://doc.bunq.com/basics/bunq-api-objects/card.md), [current OpenAPI](https://raw.githubusercontent.com/bunq/doc/71d692fe22def76f88b0a41c62ac2bc530444f0b/swagger.json))

This surface works for personal and business connections without separate client designs. `GET /user` is a tagged union including `UserPerson` and `UserCompany`; both then use the same user-scoped monetary-account and payment paths. A typical API-key session identifies one user, but the wire response is still an array of tagged objects, so the SDK should decode a list and avoid a hard exactly-one invariant. ([User object](https://doc.bunq.com/basics/bunq-api-objects/user.md), [response format](https://doc.bunq.com/basics/response-body-formatting.md), [first-party authentication example](https://github.com/bunq/hackathon_toolkit/blob/37c64214db98f68dfa28877c2aa44863378fccdf/01_authentication.py))

## Raw bunq resources

These are bunq-owned records. The SDK should preserve their identity and source variant even when it also returns a smaller canonical shape.

| Capability | Stable read endpoint | Required response variants | v0.1 assessment |
| --- | --- | --- | --- |
| Discover user | `GET /user` and `GET /user/{userID}` | `UserPerson`, `UserCompany`, `UserApiKey`, `UserPaymentServiceProvider` | Core. Canonicalize person and company; retain an unknown/unsupported variant path. [Docs](https://doc.bunq.com/basics/bunq-api-objects/user.md) · [OpenAPI](https://raw.githubusercontent.com/bunq/doc/71d692fe22def76f88b0a41c62ac2bc530444f0b/swagger.json) |
| List monetary accounts | `GET /user/{userID}/monetary-account` | `MonetaryAccountBank`, `Joint`, `Savings`, `External`, `ExternalSavings`, `Card`; the OpenAPI union additionally declares `Light`, `Investment`, and `SwitchService` | Core. Use the generic endpoint and an open tagged union. [Docs](https://doc.bunq.com/monetary-account.md) · [first-party example](https://github.com/bunq/hackathon_toolkit/blob/37c64214db98f68dfa28877c2aa44863378fccdf/03_list_monetary_accounts.py) |
| Get monetary account | `GET /user/{userID}/monetary-account/{itemId}` | Same open union | Core for refresh/detail. [OpenAPI](https://raw.githubusercontent.com/bunq/doc/71d692fe22def76f88b0a41c62ac2bc530444f0b/swagger.json) |
| List executed payments | `GET /user/{userID}/monetary-account/{monetary-accountID}/payment` | `Payment` plus top-level `Pagination` | Core ledger history. [Docs](https://doc.bunq.com/payment/payment.md) · [query guidance](https://doc.bunq.com/basics/querying-payments.md) |
| Get executed payment | `GET /user/{userID}/monetary-account/{monetary-accountID}/payment/{itemId}` | `Payment` | Core detail. [Docs](https://doc.bunq.com/payment/payment.md) |
| List/get card action | `GET /user/{userID}/monetary-account/{monetary-accountID}/mastercard-action[/{itemId}]` | `MasterCardAction` | Optional enrichment. Do not merge its identity with `Payment`. [Docs](https://doc.bunq.com/mastercard-action.md) |
| Resolve a card action's payment | `GET /user/{userID}/monetary-account/{monetary-accountID}/mastercard-action/{mastercard-actionID}/payment` | Documented only as an effectively empty `MasterCardPaymentListing` schema | Experimental until a sandbox fixture proves the payload. [OpenAPI](https://raw.githubusercontent.com/bunq/doc/71d692fe22def76f88b0a41c62ac2bc530444f0b/swagger.json) |
| List cards | `GET /user/{userID}/card` | `Card`, `CardDebit`, `CardCredit` wrappers depending on endpoint | Defer or return a curated safe summary only. `MasterCardAction` already carries `card_id` and `label_card`; the full Card schema is much broader than finance analysis. [Card docs](https://doc.bunq.com/basics/bunq-api-objects/card.md) · [OpenAPI](https://raw.githubusercontent.com/bunq/doc/71d692fe22def76f88b0a41c62ac2bc530444f0b/swagger.json) |
| Payment receipt metadata | `GET .../payment/{paymentID}/note-attachment` and the equivalent MasterCardAction path | `NoteAttachmentPayment` or `NoteAttachmentMasterCardAction` | Optional, on demand. Useful for business bookkeeping but not required for balances or cash flow. [Attachment model](https://doc.bunq.com/basics/bunq-api-objects/attachment-and-note-attachment.md) · [Payment note endpoints](https://doc.bunq.com/note-text-and-attachment/payment.md) |
| Download receipt content | `GET /user/{userID}/attachment/{attachmentID}/content` | Binary content | Defer from the initial MCP tool set, or require an explicit download tool with size/content-type limits. [OpenAPI](https://raw.githubusercontent.com/bunq/doc/71d692fe22def76f88b0a41c62ac2bc530444f0b/swagger.json) |
| bunq-generated invoices | `GET /user/{userID}/invoice` and monetary-account-scoped variant | `Invoice` | Defer. These endpoints expose bunq invoices, not a general business accounts-receivable ledger. [Invoice reference](https://doc.bunq.com/invoice.md) · [first-party collection](https://github.com/bunq/postman/blob/e186517bc00e54e14d4d3168531bff54227e2b67/collections/bunq_public_API_collection.postman_collection.json) |

### Fields needed by canonical schemas

Keep the v0.1 normalized projection deliberately small, while retaining the raw decoded object internally for diagnostics and future expansion.

**User summary**

- source discriminator (`UserPerson` or `UserCompany`), bunq `id`, public UUID, display/legal name, status;
- connection ID as an SDK-owned namespace;
- do not return addresses, tax residences, dates of birth, director details, or other unrelated identity fields through the MCP finance surface. The source resources contain substantially more personal data. ([User schemas](https://raw.githubusercontent.com/bunq/doc/71d692fe22def76f88b0a41c62ac2bc530444f0b/swagger.json))

**Monetary-account summary**

- source discriminator and bunq `id`, owner `user_id`, public UUID, description, status/sub-status;
- `currency`, current available `balance`, and aliases;
- normalize aliases as an array of `{ type, value, name? }`; `Pointer.type` currently documents `EMAIL`, `PHONE_NUMBER`, and `IBAN`;
- expose IBANs from account aliases, not by assuming every account has one;
- retain subtype-only fields separately, especially a savings goal, goal progress, co-owners, external-service metadata, and `balance_real` for a card account. ([Monetary-account docs](https://doc.bunq.com/monetary-account.md), [OpenAPI schemas](https://raw.githubusercontent.com/bunq/doc/71d692fe22def76f88b0a41c62ac2bc530444f0b/swagger.json))

**Payment record**

- composite source identity: `connectionId + userId + monetaryAccountId + "Payment" + paymentId`;
- `created`, `updated`, signed `amount`, `balance_after_mutation`, description, `type`, `sub_type`, arrival/status fields, and optional fee;
- own-side and counterparty `LabelMonetaryAccount` projections: display name, IBAN when present, country, public user UUID, and merchant-category code when present;
- preserve attachment references, `merchant_reference`, batch/schedule IDs, and optional geolocation as optional detail fields;
- direction comes from the amount sign: negative is outgoing and positive is incoming relative to `monetary_account_id`. ([Payment schema](https://doc.bunq.com/payment/payment.md), [OpenAPI schemas](https://raw.githubusercontent.com/bunq/doc/71d692fe22def76f88b0a41c62ac2bc530444f0b/swagger.json))

**Card-action detail**

- keep its distinct `MasterCardAction` identity and `card_id`;
- preserve local, converted, billing, original, and fee amounts separately—never collapse them into one number;
- expose merchant ID, MCC, city, card label, counterparty label, decision, authorization, settlement, clearing, and payment statuses;
- treat it as authorization/merchant detail, not a settled mutation. The documented schema has no `created` or `updated` field, so it cannot independently support a reliable chronological ledger. ([Mastercard Action reference](https://doc.bunq.com/mastercard-action.md), [OpenAPI schemas](https://raw.githubusercontent.com/bunq/doc/71d692fe22def76f88b0a41c62ac2bc530444f0b/swagger.json))

### Wire decoding rules

All JSON successes have a top-level `Response` array, even for one record. When an endpoint can return multiple object types, bunq uses a one-key wrapper such as `{ "UserPerson": {...} }` or `{ "MonetaryAccountSavings": {...} }`. Errors use a top-level `Error` array. Preserve and exhaustively inspect the wrapper key rather than guessing a shape from common fields. ([Response format](https://doc.bunq.com/basics/response-body-formatting.md))

Use an open decoder:

```ts
type BunqTagged<TType extends string, TValue> = {
  readonly bunqType: TType
  readonly value: TValue
}

type UnknownBunqTagged = BunqTagged<string, unknown>
```

Known variants get strict schemas. An unknown single-key wrapper becomes `UnknownBunqTagged` with its raw value, rather than failing the entire account or user listing. A malformed envelope still fails decoding.

`Pagination` is a top-level sibling of `Response`, not an item in it. Parse `future_url`, `newer_url`, and `older_url` into opaque cursor values and keep the requested `count`; do not expose bunq URLs as the public cursor contract. The official SDK follows the same sibling-envelope model and extracts IDs from the returned URLs. ([Pagination docs](https://doc.bunq.com/basics/pagination.md), [official SDK response parser](https://github.com/bunq/sdk_python/blob/bbe1b252233d87a441038d0f68fb7066a38d5398/bunq/sdk/model/core/bunq_model.py), [official pagination adapter](https://github.com/bunq/sdk_python/blob/bbe1b252233d87a441038d0f68fb7066a38d5398/bunq/sdk/json/pagination_adapter.py))

## Money, time, and paging semantics

`Amount.value` is a decimal string and `Amount.currency` is an ISO 4217 code. Keep the decimal as a string in the public SDK and use an exact decimal representation internally; never pass through a JavaScript `number`. Sum only amounts with the same currency unless a caller explicitly supplies an exchange-rate policy. ([OpenAPI `Amount`](https://raw.githubusercontent.com/bunq/doc/71d692fe22def76f88b0a41c62ac2bc530444f0b/swagger.json))

bunq documents times as UTC strings in `YYYY-MM-DD hh:mm:ss.ssssss` form. Parse that exact form and expose a normalized ISO instant only after successful validation; retain the raw value for compatibility. It is not RFC 3339 on the wire because it uses a space and carries no explicit zone suffix. ([API time convention](https://github.com/bunq/doc/blob/71d692fe22def76f88b0a41c62ac2bc530444f0b/DESCRIPTION.md#time-formats))

List calls default to 10 items and accept at most 200. Pagination is ID-based through `count`, `older_id`, and `newer_id`; the response provides `older_url`, `newer_url`, and `future_url`. The endpoint does not offer a documented server-side date, description, amount, counterparty, or metadata filter, so date ranges and search are client-side operations over fetched pages. ([Pagination docs](https://doc.bunq.com/basics/pagination.md), [query guidance](https://doc.bunq.com/basics/querying-payments.md), [first-party list example](https://github.com/bunq/hackathon_toolkit/blob/37c64214db98f68dfa28877c2aa44863378fccdf/06_list_transactions.py))

Consequences for the SDK contract:

- expose `Page<T>` with `items`, opaque `older`, `newer`, and `future` cursors;
- let callers page explicitly; convenience iteration must accept page/item limits and cancellation;
- a client-side date-range result needs completeness metadata such as `complete`, `pagesRead`, and `truncatedReason`;
- deduplicate refreshes by the composite resource identity, not timestamp;
- do not promise that bunq IDs encode time beyond the navigation semantics documented for pagination.

Rate limits are per endpoint and the exact window may vary; bunq instructs clients to use the limit reported in a `429` response. This favors bounded concurrency, retry/backoff, caching, and avoiding an automatic per-payment card/attachment fan-out. ([Rate limits](https://doc.bunq.com/basics/rate-limits.md))

## Raw resources versus derived finance analytics

The following are derived views owned by `bunq-api`/`bunq-mcp`, not bunq records:

- total current balance across selected accounts;
- income, expenses, and net cash flow for a period;
- spending grouped by counterparty, description rule, MCC, or an application category;
- savings-rate or savings-goal progress;
- detection and exclusion of internal transfers;
- recurring-payment detection and forecasts.

Derived records must retain provenance: selected connections/accounts, period, currencies, source payment IDs, fetch completeness, and calculation timestamp.

### Safe v0.1 derivations

- **Balance snapshot:** sum current account balances per currency. Never emit one cross-currency total without an explicit FX input.
- **Cash flow:** sum positive and negative `Payment.amount` values per currency over a fully or partially fetched period, with completeness reported.
- **Counterparty summary:** group by a stable available alias such as IBAN or public UUID, falling back to normalized display name; include the grouping key and method.
- **Savings account status:** expose bunq's savings goal/progress as account subtype data, while any broader goal projection remains application-derived.

### Derivations that need explicit uncertainty

Because `Payment.amount` is defined relative to the selected monetary account, aggregation must treat a counterparty that matches another selected account as a possible internal transfer. bunq does not document a universal transfer-link field on `Payment`, nor whether both sides are always emitted, so matching own IBANs/public UUIDs is a heuristic that needs fixture validation. Mark matches with a method/confidence and retain every underlying payment; do not silently delete one. ([Payment schema](https://doc.bunq.com/payment/payment.md))

The `additional-transaction-information-category` endpoint lists available category definitions, while `insights` returns category aggregates. The documented `Payment` record has no transaction-category field, and the `Insights` OpenAPI description mentions a time range without documenting its query parameters. Therefore v0.1 must not label an individual payment with a bunq category or treat Insights as the canonical transaction source without sandbox contract tests. ([Category endpoint](https://doc.bunq.com/api-reference/additional-transaction-information-category.md), [Insights reference](https://doc.bunq.com/insights.md), [OpenAPI schemas](https://raw.githubusercontent.com/bunq/doc/71d692fe22def76f88b0a41c62ac2bc530444f0b/swagger.json))

## Cards, receipts, and business-specific data

Card details are materially useful only as enrichment: identifying the card used, merchant/MCC, original local amount, billed amount, and authorization state. The `MasterCardAction` record already supplies those fields. A full `GET /card` payload includes operational fields unrelated to finance analysis, including PAN metadata, PIN assignments, limits, permissions, and shipment information, so an MCP tool must not pass the raw Card object through. If card listing is added, return only a safe `CardSummary` containing ID/public UUID, type/product, status, expiry, last four digits where provided, and linked monetary-account IDs. ([Card docs](https://doc.bunq.com/basics/bunq-api-objects/card.md), [OpenAPI Card schemas](https://raw.githubusercontent.com/bunq/doc/71d692fe22def76f88b0a41c62ac2bc530444f0b/swagger.json))

Receipts and invoices attached after a transaction are `NoteAttachment` resources. Payment records can also contain direct attachment references. This is valuable for a business connection, but binary retrieval multiplies privacy, payload-size, and content-handling concerns. Keep metadata and content as separate, explicit operations; do not download attachments during transaction listing. ([Attachment model](https://doc.bunq.com/basics/bunq-api-objects/attachment-and-note-attachment.md), [Payment note endpoints](https://doc.bunq.com/note-text-and-attachment/payment.md))

`UserCompany` needs no separate transaction API. Preserve its company discriminator and user ID on every result so personal and business records can coexist without being accidentally aggregated. Any combined finance view must require or report its selected connection/user/account scope.

## Proposed v0.1 boundary

### `bunq-api` Promise surface supported by this evidence

- `listUsers(connection, options?)`
- `getUser(connection, userId)`
- `listMonetaryAccounts(connection, userId, page?)`
- `getMonetaryAccount(connection, userId, monetaryAccountId)`
- `listPayments(connection, userId, monetaryAccountId, page?)`
- `getPayment(connection, userId, monetaryAccountId, paymentId)`
- `listMasterCardActions(connection, userId, monetaryAccountId, page?)` as optional enrichment
- `getMasterCardAction(connection, userId, monetaryAccountId, actionId)` as optional enrichment
- `listPaymentAttachmentNotes(...)` and `getAttachmentContent(...)` only if receipts are accepted into v0.1 scope

Every list export should return one page. Higher-level client-side iteration and filtering can be separate helpers so callers cannot accidentally trigger an unbounded account-history download.

### MCP finance capabilities supported by this evidence

- discover connection/user/account scope;
- list account balances and savings-account goal data;
- list/search payments using explicit connection/account selection, client-side filters, bounded page budgets, and completeness metadata;
- fetch one payment with source detail;
- calculate balance and cash-flow summaries per currency with provenance;
- optionally inspect card-action or receipt metadata for one selected transaction.

The evidence does **not** yet justify per-transaction bunq categories, automatic complete-history claims, a single cross-currency net-worth number, automatic internal-transfer deletion, bulk attachment download, or raw Card objects in MCP output.

## Contract tests required before implementation is called stable

Record scrubbed sandbox fixtures for:

1. `GET /user` with `UserPerson` and `UserCompany` connections;
2. generic monetary-account listing with bank, savings, and at least one non-bank subtype;
3. incoming, outgoing, internal-transfer, direct-debit, iDEAL, and card-backed Payment variants;
4. a Payment page with all three pagination URL fields across newest, middle, and oldest positions;
5. `MasterCardAction` plus its `/payment` relation, verifying whether a usable timestamp/link exists at runtime;
6. direct payment attachments and post-transaction NoteAttachments;
7. a `429`, an unknown tagged response variant, and absent optional fields;
8. multi-currency amounts and an account without an IBAN alias.

Sanitize names, IBANs, UUIDs, attachment URLs/content, addresses, geolocation, card data, and API metadata before committing fixtures.

## Source quality and unresolved API gaps

The live bunq documentation and its generated OpenAPI are authoritative for this note. The current first-party hackathon toolkit corroborates the generic account and Payment paths and pagination count, while the official Python SDK was used only to confirm response-envelope pagination behavior. The SDK repository is marked legacy by bunq, so it does not override the current docs. ([bunq organization](https://github.com/bunq), [documentation source](https://github.com/bunq/doc/tree/71d692fe22def76f88b0a41c62ac2bc530444f0b), [hackathon toolkit](https://github.com/bunq/hackathon_toolkit/tree/37c64214db98f68dfa28877c2aa44863378fccdf), [Python SDK](https://github.com/bunq/sdk_python/tree/bbe1b252233d87a441038d0f68fb7066a38d5398))

Remaining gaps to resolve with sandbox observations rather than assumptions:

- the actual body of `MasterCardAction/{id}/payment`;
- whether `MasterCardAction` carries undocumented timestamp fields at runtime;
- exact Insights query parameters and whether its categories are useful/stable enough for a later derived adapter;
- the complete set of generic monetary-account variants available to personal and company users;
- which optional Payment fields are present for every important transaction rail.
