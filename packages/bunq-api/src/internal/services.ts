import { Context } from "effect";

import type { AuthenticationContext } from "./authentication.js";

export class BunqConnection extends Context.Service<BunqConnection, AuthenticationContext>()(
  "bunq-api/BunqConnection",
) {}
