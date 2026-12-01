import { z } from "zod";
const address = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/)
  .refine((s) => !/^0x0{40}$/i.test(s), "Zero address");
const uint = z.string().regex(/^\d+$/);
export const deploymentSchema = z
  .object({
    schemaVersion: z.literal(2),
    deploymentId: z.string().min(1),
    mode: z.literal("LEGACY_4626"),
    environment: z.enum(["local", "testnet"]),
    base: z.object({
      chainId: z.literal(84532),
      asset: address,
      sourceVault: address,
      pool: address,
      target: address,
      signalAdapter: address,
      executor: address,
      callbackProxy: address,
      deploymentBlock: uint,
    }),
    lasna: z.object({
      chainId: z.number().int().positive(),
      system: address,
      engine: address,
      deploymentBlock: uint,
    }),
    parameters: z.object({
      assetDecimals: z.number().int().min(0).max(18),
      shareDecimals: z.number().int().min(6).max(18),
      requestLotShares: uint,
      minAssetPerShareRay: uint,
      maxSharesPerCallback: uint,
    }),
  })
  .passthrough()
  .superRefine((m, ctx) => {
    if (m.environment === "testnet" && m.lasna.chainId !== 5318007)
      ctx.addIssue({
        code: "custom",
        message: "Testnet Lasna chain must be 5318007",
      });
    if (
      BigInt(m.parameters.requestLotShares) !==
      10n ** BigInt(m.parameters.shareDecimals)
    )
      ctx.addIssue({
        code: "custom",
        message: "Request lot differs from share decimals",
      });
    if (
      BigInt(m.parameters.minAssetPerShareRay) === 0n ||
      BigInt(m.parameters.maxSharesPerCallback) < 1_000_000n
    )
      ctx.addIssue({
        code: "custom",
        message: "Invalid floor or callback cap",
      });
  });
export type Deployment = z.infer<typeof deploymentSchema>;
