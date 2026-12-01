import { formatUnits, parseUnits } from "viem";
export type SourceShares = bigint & { readonly __unit: "SourceShares" };
export type AssetUnits = bigint & { readonly __unit: "AssetUnits" };
export type RateRay = bigint & { readonly __unit: "RateRay" };
export type EpochId = bigint & { readonly __unit: "EpochId" };
export type ChainId = number & { readonly __unit: "ChainId" };
export type CommandId = `0x${string}`;
export function parseAmount(value: string, decimals: number): bigint {
  if (
    !/^\d+(?:\.\d+)?$/.test(value) ||
    (value.split(".")[1]?.length ?? 0) > decimals
  )
    throw new Error("Enter a positive amount with valid decimal precision.");
  const result = parseUnits(value, decimals);
  if (result <= 0n) throw new Error("Amount must be greater than zero.");
  return result;
}
export function parseRequest(
  value: string,
  decimals: number,
  balance: bigint,
): bigint {
  const shares = parseAmount(value, decimals);
  if (shares % 10n ** BigInt(decimals) !== 0n)
    throw new Error("Requests must use whole shares.");
  if (shares > balance)
    throw new Error("Amount exceeds your available shares.");
  if (shares > 1_000_000n * 10n ** BigInt(decimals))
    throw new Error("Amount exceeds the cohort limit.");
  return shares;
}
export function amount(value: bigint, decimals = 6, precision = 2): string {
  const [whole, fraction = ""] = formatUnits(value, decimals).split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return precision === 0
    ? grouped
    : `${grouped}.${fraction.padEnd(precision, "0").slice(0, precision)}`;
}
export function ratio(part: bigint, total: bigint): number {
  return total === 0n ? 0 : Number((part * 10_000n) / total) / 100;
}
export const stringify = (data: unknown) =>
  JSON.stringify(
    data,
    (_, value: unknown) =>
      typeof value === "bigint" ? value.toString() : value,
    2,
  );
