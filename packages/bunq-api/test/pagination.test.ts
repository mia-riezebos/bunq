import { describe, expect, it } from "vitest";

import { decodePaginationCursors } from "../src/internal/finance.js";

describe("pagination decoding", () => {
  it("decodes cursors from relative bunq pagination links", () => {
    expect(
      decodePaginationCursors(
        {
          future_url: "/v1/user/42/monetary-account?count=200&newer_id=123",
        },
        "personal",
        "monetaryAccounts.list",
      ),
    ).toEqual({ future: "123" });
  });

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
