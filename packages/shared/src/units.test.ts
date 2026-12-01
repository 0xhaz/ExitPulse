import { describe, expect, it } from "vitest";
import { amount, parseAmount, parseRequest } from "./units";
import { deploymentSchema } from "./manifest";
describe("precise on-chain input", () => {
  it("preserves values beyond Number precision", () => {
    expect(parseAmount("9007199254740993.000001", 6)).toBe(
      9007199254740993000001n,
    );
    expect(amount(9007199254740993000001n, 6, 6)).toBe(
      "9,007,199,254,740,993.000001",
    );
  });
  it("rejects excess precision, exponent notation, negatives, zero and non-lot requests", () => {
    for (const value of ["0", "-1", "1e6", "1.0000001", ".1", "NaN"])
      expect(() => parseAmount(value, 6)).toThrow();
    expect(() => parseRequest("1.5", 6, 10n ** 18n)).toThrow();
    expect(() => parseRequest("11", 6, 10_000_000n)).toThrow();
  });
  it("allows one base unit for claims", () =>
    expect(parseAmount("0.000001", 6)).toBe(1n));
  it("rejects incomplete deployment manifests", () =>
    expect(
      deploymentSchema.safeParse({ schemaVersion: 2, base: { target: null } })
        .success,
    ).toBe(false));
});
