# Effect v4 prerelease surface for `bunq-api`

Status: resolved research for v0.1.0 planning  
Checked: 2026-08-28  
Source baseline: Effect commit [`2600f62`](https://github.com/Effect-TS/effect/tree/2600f62f4532026928454dcea8d1c48557b3f942), published as `effect@4.0.0-rc.112`

## Decision

Build `bunq-api` with Effect v4-native internals and a Promise-only public API. Pin `effect` and `@effect/vitest` to the exact same v4 prerelease version. As of this research, npm's `beta` tag remains `4.0.0-beta.107`, while the active v4 prerelease is `4.0.0-rc.112`; starting new work on `.107` would deliberately start behind the release candidate. The repository should therefore pin `4.0.0-rc.112` exactly, despite the earlier shorthand “v4 beta.” The Effect project publishes ecosystem packages together and requires matching versions. ([npm version registry](https://www.npmjs.com/package/effect?activeTab=versions), [v4 versioning policy](https://github.com/Effect-TS/effect/blob/2600f62f4532026928454dcea8d1c48557b3f942/MIGRATION.md#L14-L38))

Use these exact dependencies for the first implementation:

```json
{
  "dependencies": {
    "effect": "4.0.0-rc.112"
  },
  "devDependencies": {
    "@effect/vitest": "4.0.0-rc.112",
    "vitest": "4.1.11"
  }
}
```

Do not use `^`, `~`, `beta`, or `rc` ranges. Upgrade the two Effect packages together in a dedicated change that runs the full suite. The published `@effect/vitest@4.0.0-rc.112` package peers on the matching Effect RC and Vitest `>=4.1.0 <5.0.0`. ([published package metadata](https://registry.npmjs.org/@effect%2fvitest/4.0.0-rc.112), [source package metadata](https://github.com/Effect-TS/effect/blob/2600f62f4532026928454dcea8d1c48557b3f942/packages/vitest/package.json#L47-L60))

## Stability boundary

There are two independent sources of churn:

1. All of v4 is still prerelease software. The repository's migration guide still warns that v4 APIs can change between prereleases, and the project moved from beta `.107` through five RC builds in fifteen days. Treat every upgrade as potentially breaking until `4.0.0` final. ([migration warning](https://github.com/Effect-TS/effect/blob/2600f62f4532026928454dcea8d1c48557b3f942/MIGRATION.md#L1-L12), [beta-to-RC comparison](https://github.com/Effect-TS/effect/compare/effect%404.0.0-beta.107...effect%404.0.0-rc.112))
2. `effect/unstable/http` has an additional, explicit instability promise: modules below `effect/unstable/*` may break even in minor releases. HTTP is named in that unstable set and exported under that path by the package. Keep every import from it in one internal transport module. ([unstable-module policy](https://github.com/Effect-TS/effect/blob/2600f62f4532026928454dcea8d1c48557b3f942/MIGRATION.md#L40-L50), [package exports](https://github.com/Effect-TS/effect/blob/2600f62f4532026928454dcea8d1c48557b3f942/packages/effect/package.json#L25-L57))

The core primitives below are top-level modules, not `unstable` modules. They are the preferred architectural seams, but prerelease pinning still applies:

| Concern | v4 surface | `bunq-api` use |
| --- | --- | --- |
| Dependency injection | `Context.Service` | Internal service keys only |
| Construction | `Layer.succeed`, `Layer.effect`, `Layer.buildWithScope` | Compose connection-scoped implementations |
| Validation | `Schema.decodeUnknownEffect` | Decode every untrusted bunq response |
| Typed failures | Effect error channel plus tagged `Error` classes | Exhaustive internal recovery and stable public rejection values |
| Resource lifetime | `ManagedRuntime.make`, `Effect.acquireRelease`, `dispose` | Build connection services once and clean them up deterministically |
| Retry | `Effect.retry`, `Schedule.exponential`, `Schedule.jittered` | Retry explicitly classified transient failures |
| Secrets | `Redacted.make` | Prevent routine inspection/logging of credentials |
| Observability | `Effect.withSpan`, `Effect.annotateCurrentSpan`, structured logging | Per-operation spans without secret or payload capture |
| Boundary | `ManagedRuntime.runPromiseExit` and `AbortSignal` | Promise facade, cancellation, and error translation |

## Internal module architecture

Keep Effect types inside `src/internal/**`. The implementation should have these seams:

```text
src/
  index.ts                     Promise-only exports
  client.ts                    public interfaces and plain Error classes
  internal/
    runtime.ts                 ManagedRuntime lifetime and Promise/Exit boundary
    services/
      transport.ts             BunqTransport Context.Service
      credentials.ts           Redacted connection credentials
      session.ts               installation/device/session lifecycle
      clock.ts                 time dependency where bunq signing needs it
    http/
      effect-http-transport.ts the only effect/unstable/http imports
      request.ts               signing and headers
      retry-policy.ts          bunq-aware retry classification
    schema/
      envelope.ts              common response envelope and error schema
      *.ts                     endpoint-specific wire schemas
    errors.ts                  internal error union and public mapping
    telemetry.ts               safe span/log helpers
```

Define services with `Context.Service<Self, Shape>()("fully-qualified-key")`; a service key's string is its runtime identity, so keys must be unique. Construct implementations with `Layer.succeed` for values and `Layer.effect` for effectful/scoped acquisition. Build the application layer once per bunq connection with a `ManagedRuntime`. ([service keys and identity](https://github.com/Effect-TS/effect/blob/2600f62f4532026928454dcea8d1c48557b3f942/packages/effect/src/Context.ts#L98-L258), [layer constructors](https://github.com/Effect-TS/effect/blob/2600f62f4532026928454dcea8d1c48557b3f942/packages/effect/src/Layer.ts#L990-L1065), [`Layer.effect`](https://github.com/Effect-TS/effect/blob/2600f62f4532026928454dcea8d1c48557b3f942/packages/effect/src/Layer.ts#L1325-L1400))

Suggested service shape:

```ts
// internal/services/transport.ts
import { Context, Effect } from "effect"

export interface BunqTransportShape {
  readonly execute: (
    request: SignedBunqRequest,
  ) => Effect.Effect<unknown, TransportError>
}

export class BunqTransport extends Context.Service<
  BunqTransport,
  BunqTransportShape
>()("bunq-api/BunqTransport") {}
```

The bunq authentication/session service should be connection-scoped and serialize state transitions that mutate session tokens or request counters. Endpoint programs depend on that service and the transport; they must not own global singleton state. This lets personal and business connections be separate layer builds while sharing the same SDK process.

### HTTP transport

The Effect v4 fetch client is viable for v0.1: `FetchHttpClient.layer` provides the `HttpClient` service, defaults to `globalThis.fetch`, and forwards the fiber cancellation signal to fetch. `HttpClient` exposes method helpers and an effectful `execute`; incoming bodies can be schema-decoded with `HttpIncomingMessage.schemaBodyJson`. ([fetch implementation and layer](https://github.com/Effect-TS/effect/blob/2600f62f4532026928454dcea8d1c48557b3f942/packages/effect/src/unstable/http/FetchHttpClient.ts#L1-L125), [`HttpClient` service](https://github.com/Effect-TS/effect/blob/2600f62f4532026928454dcea8d1c48557b3f942/packages/effect/src/unstable/http/HttpClient.ts#L46-L183), [schema-decoded JSON bodies](https://github.com/Effect-TS/effect/blob/2600f62f4532026928454dcea8d1c48557b3f942/packages/effect/src/unstable/http/HttpIncomingMessage.ts#L45-L91))

Recommendation: use it, but wrap it completely behind `BunqTransport`. No domain, authentication, or public module may import `effect/unstable/http`. If an RC upgrade breaks that surface, only `effect-http-transport.ts` should change. Do not expose `HttpClientError`; translate its transport, status, and decode reasons into the SDK's own error union. Effect's HTTP client represents those reasons explicitly, but they are part of the unstable module. ([HTTP error reasons](https://github.com/Effect-TS/effect/blob/2600f62f4532026928454dcea8d1c48557b3f942/packages/effect/src/unstable/http/HttpClientError.ts#L275-L323))

### Schema decoding

Treat HTTP JSON as `unknown`. Define schemas for bunq's wire envelopes and endpoint payloads, then call `Schema.decodeUnknownEffect`. It returns decoded domain data or a typed `SchemaError` in the Effect failure channel; this is preferable to `decodeUnknownPromise` inside the implementation because it preserves composition and services. ([Effect decoder](https://github.com/Effect-TS/effect/blob/2600f62f4532026928454dcea8d1c48557b3f942/packages/effect/src/Schema.ts#L1490-L1570), [Promise decoder trade-off](https://github.com/Effect-TS/effect/blob/2600f62f4532026928454dcea8d1c48557b3f942/packages/effect/src/Schema.ts#L1820-L1882))

Keep wire schemas separate from returned public models. Decode and normalize at the endpoint boundary so bunq field naming, envelope structure, optionality, and numeric string representations do not leak into higher-level finance operations. A schema failure becomes an SDK `BunqDecodeError` carrying only safe endpoint/status metadata; never attach the full raw response to the public error or logs.

### Typed errors

Use one closed internal error union, for example:

```ts
type BunqInternalError =
  | BunqConfigurationError
  | BunqAuthenticationError
  | BunqAuthorizationError
  | BunqRateLimitError
  | BunqTransportError
  | BunqProtocolError
  | BunqDecodeError
  | BunqClosedError
```

Each member should be an `Error` with a literal `_tag`. It may be implemented with Effect's tagged-data helpers internally, but exported declarations must extend only the platform `Error` and refer only to SDK-owned fields. Effect also provides `Schema.TaggedError` for schema-backed yieldable errors; it is appropriate for internal serializable failures, not necessary for the public contract. ([`Schema.TaggedError`](https://github.com/Effect-TS/effect/blob/2600f62f4532026928454dcea8d1c48557b3f942/packages/effect/src/Schema.ts#L15170-L15310))

Expected conditions use `Effect.fail`. Defects remain defects until the runtime boundary, where they become a generic `BunqInternalError` after safe internal logging. Never retry defects or interruptions: `Effect.retry` retries typed failures only and explicitly excludes both. ([retry semantics](https://github.com/Effect-TS/effect/blob/2600f62f4532026928454dcea8d1c48557b3f942/packages/effect/src/Effect.ts#L7160-L7250))

### Runtime, scope, and resources

Effect v4 removed `Runtime<R>` and moved context-aware runners onto `Effect`, but it retains `ManagedRuntime` as the higher-level owner for a layer used repeatedly. `ManagedRuntime.make` builds its layer lazily, caches the service context, owns the resource scope, offers `runPromiseExit`, and releases the layer through `dispose`. That is the correct per-connection runtime for this SDK. ([v4 `Runtime<R>` change](https://github.com/Effect-TS/effect/blob/2600f62f4532026928454dcea8d1c48557b3f942/migration/runtime.md#L1-L17), [`ManagedRuntime` contract](https://github.com/Effect-TS/effect/blob/2600f62f4532026928454dcea8d1c48557b3f942/packages/effect/src/ManagedRuntime.ts#L85-L228), [`ManagedRuntime.make`](https://github.com/Effect-TS/effect/blob/2600f62f4532026928454dcea8d1c48557b3f942/packages/effect/src/ManagedRuntime.ts#L230-L365))

The public factory is the only place that creates this lifetime. Force the normally lazy layer build with `runtime.context()` so invalid configuration or authentication setup rejects `createBunqClient`, not the first unrelated read call:

```ts
const runtime = ManagedRuntime.make(connectionLayer)

try {
  await runtime.context()
} catch (error) {
  await runtime.dispose()
  throw mapConstructionError(error)
}

return makePromiseClient(runtime)
```

Within a layer, use `Effect.acquireRelease` for resources that require cleanup; its finalizer is registered after successful acquisition and runs when the owning scope closes. `Layer.buildWithScope` plus explicit `Scope.make`/`Scope.close` remain the lower-level fallback if a future v4 release removes or materially changes `ManagedRuntime`. ([`Effect.acquireRelease`](https://github.com/Effect-TS/effect/blob/2600f62f4532026928454dcea8d1c48557b3f942/packages/effect/src/Effect.ts#L12870-L12945), [`Layer.buildWithScope`](https://github.com/Effect-TS/effect/blob/2600f62f4532026928454dcea8d1c48557b3f942/packages/effect/src/Layer.ts#L835-L965))

`close()` must guard its own state and call `runtime.dispose()` at most once. This makes it idempotent and ensures calls after close fail with `BunqClosedError` instead of exposing the runtime's disposal defect. The MCP container can create one client per configured connection, retain them for the process lifetime, and close all clients during shutdown.

### Retry policy

Build the default schedule from `Schedule.exponential`, add `Schedule.jittered`, and cap both attempts and elapsed time. Exponential delays use `base * factor^n`; the built-in jitter scales each delay randomly between `0.8` and `1.2`. ([exponential schedule](https://github.com/Effect-TS/effect/blob/2600f62f4532026928454dcea8d1c48557b3f942/packages/effect/src/Schedule.ts#L1068-L1110), [jitter](https://github.com/Effect-TS/effect/blob/2600f62f4532026928454dcea8d1c48557b3f942/packages/effect/src/Schedule.ts#L1420-L1460))

Retry only requests known to be safe to repeat and only failures classified as transient: network transport failures, bunq rate limiting, and selected 5xx responses. Do not retry authentication/authorization failures, schema failures, protocol violations, or arbitrary POSTs merely because they are read-oriented. The classification belongs in `retry-policy.ts`, not in endpoint call sites. Respect server-provided retry timing when available; this bunq-specific detail must be settled by the authentication/API research, not inferred from Effect.

### Secrets and redaction

Wrap API keys, private-key material, session tokens, and server tokens with `Redacted.make` immediately after configuration decoding. `Redacted` masks string, JSON, and inspection output, but the value remains recoverable with `Redacted.value`; wiping removes the registry entry without zeroing memory. It reduces accidental disclosure and is not a secure enclave. ([redaction behavior](https://github.com/Effect-TS/effect/blob/2600f62f4532026928454dcea8d1c48557b3f942/packages/effect/src/Redacted.ts#L160-L270))

Never include secrets, signed request headers, raw bodies, full IBANs, payment descriptions, or counterparty data in span attributes or logs. Safe fields are operation name, connection alias, bunq user/monetary-account IDs where policy permits, HTTP status, retry count, duration, and an internal correlation ID. Redact at construction; do not rely on log sinks to scrub later.

### Tracing and logging

Wrap every public SDK operation in `Effect.withSpan("bunq-api.<operation>")` and add safe scalar fields with `Effect.annotateCurrentSpan`. Effect closes a `withSpan` child span with the effect and supplies structured log functions such as `logInfo`, `logWarning`, and `logError`. ([spans and annotations](https://github.com/Effect-TS/effect/blob/2600f62f4532026928454dcea8d1c48557b3f942/packages/effect/src/Effect.ts#L16080-L16155), [`withSpan`](https://github.com/Effect-TS/effect/blob/2600f62f4532026928454dcea8d1c48557b3f942/packages/effect/src/Effect.ts#L16530-L16640), [logging](https://github.com/Effect-TS/effect/blob/2600f62f4532026928454dcea8d1c48557b3f942/packages/effect/src/Effect.ts#L22170-L22340))

Keep telemetry exporter choice outside `bunq-api`. The SDK emits Effect spans/logs; the MCP application may later provide a matching `@effect/opentelemetry` layer. Do not add OpenTelemetry to the SDK's public dependencies for v0.1.

## Promise-only public contract

No exported signature, inferred return type, error property, or declaration file may mention `Effect`, `Layer`, `Context`, `Scope`, `Exit`, `Cause`, `Option`, `Redacted`, or `HttpClient`. The public shape should look like this:

```ts
export interface BunqCallOptions {
  readonly signal?: AbortSignal
}

export interface BunqClient {
  readonly connectionId: string
  readonly listUsers: (
    options?: BunqCallOptions,
  ) => Promise<ReadonlyArray<BunqUser>>
  readonly listMonetaryAccounts: (
    input?: ListMonetaryAccountsInput,
    options?: BunqCallOptions,
  ) => Promise<ReadonlyArray<MonetaryAccount>>
  readonly close: () => Promise<void>
}

export declare const createBunqClient: (
  config: BunqClientConfig,
) => Promise<BunqClient>
```

The internal runner should use `runtime.runPromiseExit` instead of exposing `runtime.runPromise` directly. Both accept `RunOptions`, including an `AbortSignal`; the Exit runner preserves the full failure cause, while the ordinary Promise runner squashes a cause to the first typed error/defect and is therefore lossy. ([managed Promise runners](https://github.com/Effect-TS/effect/blob/2600f62f4532026928454dcea8d1c48557b3f942/packages/effect/src/ManagedRuntime.ts#L150-L210), [runner options](https://github.com/Effect-TS/effect/blob/2600f62f4532026928454dcea8d1c48557b3f942/packages/effect/src/Effect.ts#L17245-L17283), [cause squashing](https://github.com/Effect-TS/effect/blob/2600f62f4532026928454dcea8d1c48557b3f942/packages/effect/src/Cause.ts#L822-L870))

Boundary algorithm:

1. Run the operation through the retained `ManagedRuntime` with the caller's `AbortSignal`.
2. Return `Exit.Success.value`.
3. On failure, extract the first typed SDK error and reject with that same public error object.
4. If the cause contains interruption and the caller signal is aborted, reject with an SDK-owned `BunqAbortError` whose `name` is `"AbortError"`.
5. For defects or otherwise unclassified causes, log a safe internal diagnostic and reject with a generic SDK-owned `BunqInternalError`.

Effect exposes cause helpers for extracting the first typed error and detecting interruption, so this translation need not inspect internal object layouts. This preserves Effect's typed internals without making consumers understand Effect's cause model. It also gives real cancellation: `RunOptions.signal` interrupts the fiber, and the Effect fetch transport supplies its signal to `fetch`. ([cause filtering](https://github.com/Effect-TS/effect/blob/2600f62f4532026928454dcea8d1c48557b3f942/packages/effect/src/Cause.ts#L885-L975), [interruption predicate](https://github.com/Effect-TS/effect/blob/2600f62f4532026928454dcea8d1c48557b3f942/packages/effect/src/Cause.ts#L1035-L1070), [`RunOptions.signal`](https://github.com/Effect-TS/effect/blob/2600f62f4532026928454dcea8d1c48557b3f942/packages/effect/src/Effect.ts#L17257-L17283), [fetch signal propagation](https://github.com/Effect-TS/effect/blob/2600f62f4532026928454dcea8d1c48557b3f942/packages/effect/src/unstable/http/FetchHttpClient.ts#L47-L100))

Add a package-level declaration test that builds the package and asserts a small consumer can import it with no `effect` dependency installed. Also scan emitted declarations for the forbidden type names above. This is the release gate that proves the facade, not just an architectural intention.

## Test surface

Use ordinary Vitest for public Promise contract tests and `@effect/vitest` for internals. Its `it.effect` executes scoped Effect tests, `it.live` opts out of test services, `layer` shares a layer across tests, and property tests accept Effect Schema or fast-check arbitraries. ([v4 Vitest API](https://github.com/Effect-TS/effect/blob/2600f62f4532026928454dcea8d1c48557b3f942/packages/vitest/src/index.ts#L1-L174), [shared-layer helper](https://github.com/Effect-TS/effect/blob/2600f62f4532026928454dcea8d1c48557b3f942/packages/vitest/src/index.ts#L174-L225))

Required test groups:

- schema fixtures for every supported bunq response, including unknown fields, missing optionals, malformed envelopes, and numeric edge cases;
- transport tests with an injected fetch implementation, covering cancellation and safe error translation;
- deterministic retry tests using `TestClock`, which can advance sleeps without wall-clock delay;
- resource tests proving acquisition cleanup, idempotent `close`, and post-close failure;
- public Promise tests proving success, each public error class, abort behavior, and absence of Effect types;
- redaction tests proving secrets do not appear in stringification, JSON, logs, spans, thrown messages, or snapshots;
- layer tests proving two connections have isolated session state and can run concurrently.

Effect's core testing entry point exports `TestClock`, `TestConsole`, `TestSchema`, and FastCheck helpers; `TestClock` explicitly supports manual time advancement. ([testing exports](https://github.com/Effect-TS/effect/blob/2600f62f4532026928454dcea8d1c48557b3f942/packages/effect/src/testing/index.ts#L1-L28), [`TestClock.adjust`](https://github.com/Effect-TS/effect/blob/2600f62f4532026928454dcea8d1c48557b3f942/packages/effect/src/testing/TestClock.ts#L480-L520))

## Upgrade rules and unresolved assumptions

These are implementation constraints, not optional cleanup:

- Pin `effect` and `@effect/vitest` exactly and together.
- Keep `effect/unstable/http` in one file and ban it elsewhere with a static import check.
- Generate and inspect `.d.ts` output in CI; the package's public surface must remain Promise-only.
- Add one characterization test around the runtime boundary and one around the transport adapter before every Effect prerelease upgrade.
- Review the official v4 migration guide and the exact release diff on every upgrade; do not rely on prerelease semver compatibility.
- Revisit the exact pin when `effect@4.0.0` final ships. Moving to final is a deliberate dependency change, not an automatic range update.

Explicitly unstable assumptions:

- **[prerelease]** `Context.Service`, Layer construction/building, `ManagedRuntime`, runners, Scope, Schema, and Cause names/signatures may still change before v4 final.
- **[unstable module]** all Effect HTTP client imports and error shapes may change even after v4 final while they remain below `effect/unstable/http`.
- **[application decision]** the proposed connection-scoped runtime assumes bunq authentication state benefits from a retained lifetime. Confirm its exact state and refresh rules in the bunq authentication research before locking the service shape.
- **[application decision]** retryable bunq statuses and server timing headers must come from bunq's current API contract, not Effect's generic `retryTransient` defaults.

With those assumptions isolated, the rest of `bunq-api` can be implemented Effect-first internally while presenting a conventional, dependency-neutral Promise SDK to `bunq-mcp` and other consumers.
