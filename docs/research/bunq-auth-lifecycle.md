# bunq authentication lifecycle

Status: researched 2026-08-28 for the `bunq-api` v0.1.0 design.

## Decision summary

Model authentication as one durable **authentication context per connection**. A context owns one environment, API-key reference, client RSA key pair, installation token, bunq server public key, registered device, current session token, user identity, and session-expiry estimate. Do not share any of those mutable values between connections.

The protocol is a three-step bootstrap: create an installation, register a device, then open a session. Only installation is unauthenticated; device registration and session creation authenticate with the installation token, while normal API calls authenticate with the session token. The session response also identifies the connected `UserPerson`, `UserCompany`, or `UserApiKey`. [Creating the API context](https://doc.bunq.com/tutorials/your-first-payment/creating-the-api-context) documents the handshake, and bunq's current first-party tutorial implements the same sequence in raw HTTP ([source](https://github.com/bunq/hackathon_toolkit/blob/37c64214db98f68dfa28877c2aa44863378fccdf/01_authentication.py)).

`bunq-api` should implement the wire protocol directly. bunq has ended maintenance of its official language SDKs and calls the API documentation the source of truth; old SDK source remains useful only as implementation evidence, not as a current contract. [bunq's maintenance announcement](https://help.bunq.com/en/articles/sdk-deprecation)

## Protocol facts

### Environments and credentials

- Sandbox uses `https://public-api.sandbox.bunq.com/v1`; production uses `https://api.bunq.com/v1`. Moving to production requires a production API key, a fresh authentication handshake, and the production base URL. [Sandbox user tutorial](https://doc.bunq.com/tutorials/your-first-payment/creating-a-sandbox-user-and-getting-an-api-key), [moving to production](https://doc.bunq.com/basics/moving-to-production)
- A production API key is created in the bunq app. A sandbox user and API key can be created with the sandbox-user endpoint. bunq treats the API key as equivalent to sensitive banking access and says it must not be committed to source control. [API keys](https://doc.bunq.com/basics/authentication/api-keys)
- Standard API keys are bound during device registration to permitted IP addresses. Wildcard keys can use `*`, but bunq recommends a standard production key because it is safer. The current device tutorial says only IPv4 is accepted even though its generated schema text says IPv4 or IPv6; treat IPv6 as unverified. [Device registration](https://doc.bunq.com/tutorials/your-first-payment/creating-the-api-context/device-registration), [moving to production](https://doc.bunq.com/basics/moving-to-production)

### Installation

1. Generate a 2048-bit RSA key pair. bunq's signing specification requires SHA-256 with RSA PKCS#1 v1.5 signatures; the private key is represented in PKCS#8 PEM form and the public key is sent as PEM. [Signing](https://doc.bunq.com/basics/signing), [creating the installation](https://doc.bunq.com/tutorials/your-first-payment/creating-the-api-context/creating-the-installation)
2. `POST /installation` with `{ "client_public_key": "<PEM>" }`. This is the only call without `X-Bunq-Client-Authentication` or `X-Bunq-Client-Signature`. [Installation](https://doc.bunq.com/installation)
3. Persist the returned installation token and bunq `ServerPublicKey` together with the client private key. bunq uses the client public key to verify later requests; the client uses the server public key to verify later response signatures. [Installation](https://doc.bunq.com/installation), [signing](https://doc.bunq.com/basics/signing)

The installation response bootstraps trust in the bunq public key, so its authenticity comes from HTTPS and hostname verification. There is no already-trusted bunq application key with which to authenticate that first response. bunq's older source documentation also recommends TLS certificate pinning, but the current v0.1 design should at minimum retain the platform's normal certificate-chain and hostname verification and must never permit an insecure TLS mode. [Official documentation source](https://github.com/bunq/doc/blob/71d692fe22def76f88b0a41c62ac2bc530444f0b/DESCRIPTION.md#L179-L188)

### Device registration

`POST /device-server` with `description`, API key in `secret`, and optional `permitted_ips`. Authenticate with the installation token and sign the exact request body with the client private key. The response supplies the device ID. This step binds the API key, installation/device, and permitted source IPs. [Device registration](https://doc.bunq.com/tutorials/your-first-payment/creating-the-api-context/device-registration)

Device registration is intended as a one-time activation, not a startup operation. bunq's documentation describes installation/device setup as something done once, while sessions are temporary. [Creating the API context](https://doc.bunq.com/tutorials/your-first-payment/creating-the-api-context); the deprecated SDK likewise persists and restores the context rather than registering on every launch ([source](https://github.com/bunq/sdk_python/blob/bbe1b252233d87a441038d0f68fb7066a38d5398/bunq/sdk/context/api_context.py#L53-L68), [persistence source](https://github.com/bunq/sdk_python/blob/bbe1b252233d87a441038d0f68fb7066a38d5398/bunq/sdk/context/api_context.py#L258-L288)).

### Session creation and renewal

`POST /session-server` with `{ "secret": "<API key>" }`. Authenticate with the installation token, sign the exact body, and call from an IP permitted for that API key. Persist the returned session token and connected user object; use the session token in `X-Bunq-Client-Authentication` on ordinary API calls. [Start a session](https://doc.bunq.com/tutorials/your-first-payment/creating-the-api-context/start-a-session), [headers](https://doc.bunq.com/basics/headers)

Sessions expire according to the user's Auto Logout setting; current endpoint documentation says the default is one week. When a session expires, open another with `/session-server` using the existing installation context and API key. [Start a session](https://doc.bunq.com/tutorials/your-first-payment/creating-the-api-context/start-a-session)

For proactive renewal, prefer the `session_timeout` returned in the user object and a conservative local deadline. The deprecated Python SDK calculates an expiry from that returned timeout and renews when fewer than 30 seconds remain ([source](https://github.com/bunq/sdk_python/blob/bbe1b252233d87a441038d0f68fb7066a38d5398/bunq/sdk/context/api_context.py#L146-L189)). The public docs conflict on server-side sliding extension: the current session endpoint says activity in the final **30 seconds** extends the session but by at most five minutes, while the API-key page and older source documentation say **30 minutes**. Do not rely on sliding extension for correctness. [Current session endpoint](https://doc.bunq.com/session), [API keys](https://doc.bunq.com/basics/authentication/api-keys), [older source](https://github.com/bunq/doc/blob/71d692fe22def76f88b0a41c62ac2bc530444f0b/DESCRIPTION.md#L179-L184)

Session creation is rate-limited more tightly than other endpoints: one request per 30 consecutive seconds. Therefore renewal must be single-flight per connection, must reuse a still-valid session, and must not retry immediately in parallel. General documented per-IP, per-endpoint limits are 3 GETs per 3 seconds, 5 POSTs per 3 seconds, and 2 PUTs per 3 seconds; exceeding them returns HTTP 429. [Current errors and rate limits](https://doc.bunq.com/basics/errors), [official `/session-server` limit source](https://github.com/bunq/doc/blob/71d692fe22def76f88b0a41c62ac2bc530444f0b/DESCRIPTION.md#L707-L718)

### Signing and response verification

For a signed request, serialize the body once to bytes, sign those exact bytes with RSA PKCS#1 v1.5 and SHA-256, Base64-encode the signature, and send it in `X-Bunq-Client-Signature`. Never sign one JSON serialization and transmit another. [Signing](https://doc.bunq.com/basics/signing); bunq's current raw-HTTP tutorial demonstrates this exact byte reuse ([source](https://github.com/bunq/hackathon_toolkit/blob/37c64214db98f68dfa28877c2aa44863378fccdf/01_authentication.py#L75-L131)).

Use these authentication tokens:

| Request | Authentication header | Signature |
| --- | --- | --- |
| `POST /installation` | none | none |
| `POST /device-server` | installation token | client signature of body |
| `POST /session-server` | installation token | client signature of body |
| ordinary API call | session token | see compatibility note below |

Every request should carry a fresh `X-Bunq-Client-Request-Id`; reuse on the same `DeviceServer` is rejected. `Cache-Control: no-cache` and `User-Agent` are documented request headers, and bunq also documents language, region, and geolocation headers. [Headers](https://doc.bunq.com/basics/headers)

For responses after installation, obtain the raw response bytes and `X-Bunq-Server-Signature`, then verify RSA PKCS#1 v1.5/SHA-256 with the stored bunq server public key **before** decoding or returning financial data. Current documentation says the signed material is the response body only. [Signing](https://doc.bunq.com/basics/signing), [official verification example](https://doc.bunq.com/basics/signing/python-code-example). The deprecated SDK supports body-only verification as well as the older header-plus-body form, which is evidence for a compatibility fallback but not authority to weaken verification silently ([source](https://github.com/bunq/sdk_python/blob/bbe1b252233d87a441038d0f68fb7066a38d5398/bunq/sdk/security/security.py#L180-L221)).

For v0.1, a missing or invalid server signature on a successful authenticated response should be a hard protocol error. Whether every error and bodyless response is signed is not stated clearly enough; capture its raw status, headers, and body for a redacted diagnostic, but never turn an unverified success body into domain data.

## Required persistence boundary

The following is an implementation recommendation derived from the lifecycle, not a bunq storage format:

| Value | Lifetime | v0.1 storage rule |
| --- | --- | --- |
| API key | connection credential | External secret reference; never embed in manifest, logs, errors, or serialized context |
| Environment/base URL | durable | Non-secret connection manifest; allow only the two known origins unless an explicit test transport is injected |
| Client RSA private key | installation lifetime | Durable secret store/volume, owner-only access; never log or export through public APIs |
| Installation token | installation lifetime | Durable secret store alongside the private key |
| bunq server public key | installation lifetime | Durable context store; bind to connection/environment and use only for response verification |
| Device ID/description and permitted-IP intent | installation lifetime | Durable context metadata |
| Session token, user ID/type, expiry estimate | session lifetime | Replace atomically on renewal; safe to discard and recreate from the durable installation context plus API key |

A serialized authentication context contains credentials capable of accessing the account and therefore belongs inside the same trust boundary as the API key. bunq explicitly treats the API key as sensitive banking access. [API keys](https://doc.bunq.com/basics/authentication/api-keys). The current first-party hackathon client persists the API key, unencrypted private key, and both tokens in one JSON file ([source](https://github.com/bunq/hackathon_toolkit/blob/37c64214db98f68dfa28877c2aa44863378fccdf/bunq_client.py#L208-L249)); that is a teaching example, not an acceptable production storage design.

Writes to the context must be atomic. Losing the private key while retaining the installation token makes the context unusable because signed device/session requests require the corresponding private key. Losing only the session token is recoverable by opening a new session. [Installation](https://doc.bunq.com/installation), [start a session](https://doc.bunq.com/tutorials/your-first-payment/creating-the-api-context/start-a-session)

## Multi-connection implications

Each configured connection must have an independent authentication state machine and persistence namespace, even when two connections happen to resolve to the same person or company. This is a design constraint derived from bunq binding the installation key, API key/device, IP policy, session token, and returned user identity into one API context. [Creating the API context](https://doc.bunq.com/tutorials/your-first-payment/creating-the-api-context), [device registration](https://doc.bunq.com/tutorials/your-first-payment/creating-the-api-context/device-registration)

Recommended state machine:

```text
unconfigured
  -> needs-installation
  -> needs-device-registration
  -> needs-session
  -> ready
       -> needs-session       (expired/invalid session)
       -> needs-installation  (lost/corrupt installation context or replaced API key)
```

- Lock bootstrap and renewal per connection, not globally. Different personal and business connections may authenticate concurrently, but a single connection must never launch duplicate `/session-server` requests.
- Key all cached data and rate-limit state by connection ID plus environment. Never select an authentication context from a returned bunq user ID alone.
- A failed connection must not invalidate other connections. Return connection-scoped authentication failures so the MCP aggregation layer can express partial failure.
- If an API key is changed, treat it as a new credential generation and require explicit reprovisioning; do not guess whether an existing device registration can be reused.

## Implementation-directed v0.1 contract

The SDK internals should expose a connection-scoped service with these capabilities, while later design work chooses the exact Promise API:

1. `provision`: create and persist installation, register device, create session, and return the bunq user identity.
2. `connect`: load a complete stored installation context, open or reuse a session, and validate that the returned user identity matches the stored connection metadata.
3. `request`: attach unique request metadata and the appropriate token, sign the exact transmitted bytes, enforce per-connection concurrency/rate limits, verify the exact received bytes, then decode.
4. `refreshSession`: single-flight renewal using the installation token, client key, and externally supplied API key.
5. `disconnect`: drop only the in-memory/session state. Destructive deletion of the durable installation context must be a separate, explicit operator action.

The transport, clock, request-ID source, key generator/signer, context store, and API-key provider should all be injectable. That makes sandbox contract tests, expiry tests, signature byte-fixtures, and multi-connection isolation deterministic without weakening the production path.

## Uncertainties that later design tickets must resolve or test

1. **Signed GET/DELETE calls.** The current signing page broadly describes signed API calls and the deprecated Python SDK signs an empty body on all authenticated requests ([old SDK source](https://github.com/bunq/sdk_python/blob/bbe1b252233d87a441038d0f68fb7066a38d5398/bunq/sdk/http/api_client.py#L146-L165)), but bunq's 2026 hackathon quick reference labels GET calls as unsigned and its helper only adds a signature when a request has a body ([current toolkit source](https://github.com/bunq/hackathon_toolkit/blob/37c64214db98f68dfa28877c2aa44863378fccdf/bunq_client.py#L150-L206)). Safest v0.1 default: sign the exact empty body for authenticated bodyless requests, then pin the behavior with sandbox contract tests.
2. **Session sliding-extension window.** Current pages disagree between 30 seconds and 30 minutes. Renewal must use the returned timeout/local deadline rather than depend on implicit extension. [Session endpoint](https://doc.bunq.com/session), [API keys](https://doc.bunq.com/basics/authentication/api-keys)
3. **IPv6 permitted addresses.** Narrative says IPv4 only; generated endpoint schema says IPv4 or IPv6. Keep v0.1 validation conservative or pass through only operator-provided strings after a sandbox/production-safe test. [Device registration](https://doc.bunq.com/tutorials/your-first-payment/creating-the-api-context/device-registration)
4. **Error-response signatures and response variants.** Verify current sandbox behavior for 2xx, 4xx, 429, empty bodies, and pagination before fixing the response-verification policy. Do not disable verification globally to accommodate an unsigned error.
5. **Installation-token expiry and API-key re-registration.** Current documentation says device setup is one-time but does not state a durable installation-token expiry or a complete recovery matrix. Treat invalid installation credentials as `reprovision required` and require operator action rather than automatically generating devices in a loop.
6. **API-key issuance grace period.** Older bunq documentation claimed a fresh key had to be assigned to an IP within four hours, but that statement is absent from the current API-key and device-registration pages. Do not encode the four-hour value; surface bunq's error and ask the operator to create/re-enable the key.

## Minimum verification suite implied by this research

- Deterministic PKCS#1 v1.5/SHA-256 request-signature fixture over exact UTF-8 bytes, including empty body and whitespace-sensitive JSON.
- Server-signature verification fixtures for valid, modified-body, wrong-key, missing-header, and malformed-Base64 cases.
- Sandbox handshake for both `UserPerson` and `UserCompany`, recording only redacted response shapes.
- Restore-after-restart test proving device registration is not repeated.
- Expired/401 session test proving exactly one renewal request occurs under concurrent reads.
- 429 test proving `/session-server` honors at least the documented 30-second limit without retry storms.
- Two-connection test proving tokens, keys, users, expiry, request IDs, caches, and failures never cross connection boundaries.
- Production-origin guard test proving sandbox credentials cannot be sent to production and vice versa.
