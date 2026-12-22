import { describe, expect, it } from "vitest";
import { ADDRESS_RETRY_DELAY_MS, with_one_retry } from "../src/address_lookup";

/** A lookup that fails the first `failures` times, then answers. */
function flaky(failures: number) {
  let calls = 0;
  const lookup = async () => {
    calls += 1;
    if (calls <= failures) {
      throw new Error(`failure ${calls}`);
    }
    return ["suggestion"];
  };
  return { lookup, calls: () => calls };
}

describe("with_one_retry", () => {
  it("answers straight away without waiting when the first lookup works", async () => {
    const waits: number[] = [];
    const { lookup, calls } = flaky(0);
    await expect(with_one_retry(lookup, { sleep: async (ms) => void waits.push(ms) })).resolves.toEqual(["suggestion"]);
    expect(calls()).toBe(1);
    expect(waits).toEqual([]);
  });

  it("retries once, about a second later, after a failure or timeout", async () => {
    const waits: number[] = [];
    const { lookup, calls } = flaky(1);
    await expect(with_one_retry(lookup, { sleep: async (ms) => void waits.push(ms) })).resolves.toEqual(["suggestion"]);
    expect(calls()).toBe(2);
    expect(waits).toEqual([ADDRESS_RETRY_DELAY_MS]);
    expect(ADDRESS_RETRY_DELAY_MS).toBe(1000);
  });

  it("gives up after the one retry, with the second error", async () => {
    const { lookup, calls } = flaky(5);
    await expect(with_one_retry(lookup, { sleep: async () => undefined })).rejects.toThrow("failure 2");
    expect(calls()).toBe(2);
  });

  it("doesn't retry when the text changed while it waited", async () => {
    const { lookup, calls } = flaky(1);
    await expect(with_one_retry(lookup, { sleep: async () => undefined, still_wanted: () => false })).rejects.toThrow("failure 1");
    expect(calls()).toBe(1);
  });

  it("really waits by default", async () => {
    const { lookup } = flaky(1);
    const started = Date.now();
    await with_one_retry(lookup, { delay_ms: 50 });
    expect(Date.now() - started).toBeGreaterThanOrEqual(45);
  });
});
