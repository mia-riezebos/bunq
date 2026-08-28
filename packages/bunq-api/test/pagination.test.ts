import { describe, expect, it } from "vitest";

import { decodePaginationCursors } from "../src/internal/finance.js";

describe("pagination decoding", () => {
  it("rejects malformed pagination links instead of claiming the page is complete", () => {
    expect(() =>
      decodePaginationCursors({ older_url: "not a URL" }, "personal", "payments.list"),
    ).toThrow("invalid pagination older_url");
    expect(() =>
      decodePaginationCursors(
        { older_url: "https://api.bunq.com/v1/payment?count=50" },
        "personal",
        "payments.list",
      ),
    ).toThrow("invalid pagination older_url");
  });
});
