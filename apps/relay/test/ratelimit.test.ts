import { describe, expect, it } from "vitest";
import { RateLimit } from "../src/ratelimit.js";

describe("rate limit", () => {
  it("limits each key and all keys within the window", () => {
    const limit = new RateLimit(2, 3, 1000);
    limit.hit("a", 0);
    limit.hit("a", 10);
    expect(limit.check("a", 20)).toBe("key");
    expect(limit.check("b", 20)).toBeUndefined();
    limit.hit("b", 20);
    expect(limit.check("c", 30)).toBe("global");
  });

  it("forgets hits once the window passes", () => {
    const limit = new RateLimit(1, 1, 1000);
    limit.hit("a", 0);
    expect(limit.check("a", 999)).toBe("key");
    expect(limit.check("a", 1000)).toBeUndefined();
  });
});
