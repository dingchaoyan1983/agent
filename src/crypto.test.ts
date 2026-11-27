import { describe, it, expect } from "vitest";
import { randomBytes } from "node:crypto";
import { encrypt, decrypt } from "./crypto.ts";

const key = randomBytes(32);

describe("crypto", () => {
  it("round-trips plaintext", () => {
    expect(decrypt(key, encrypt(key, "secret-token"))).toBe("secret-token");
  });

  it("rejects tampered ciphertext", () => {
    const payload = encrypt(key, "secret-token");
    const tampered = payload.slice(0, -2) + (payload.endsWith("AA") ? "BB" : "AA");
    expect(() => decrypt(key, tampered)).toThrow();
  });

  it("uses a fresh IV for each call", () => {
    expect(encrypt(key, "x")).not.toBe(encrypt(key, "x"));
  });
});
