import { useQuery } from "@tanstack/react-query";
import type { Address } from "viem";
import { decodeEventLog } from "viem";
import {
  deploymentSchema,
  LOG_PAGE_BLOCKS,
  ExitPulseQueue4626Abi as queueAbi,
  LegacyVault4626FixtureAbi as vaultAbi,
  LiquiditySignalAdapterAbi as signalAbi,
  SettlementExecutorAbi as executorAbi,
} from "@exitpulse/shared";
import type { Deployment } from "@exitpulse/shared";
import { baseClient } from "./clients";
import type { Position, Activity } from "./demo";
export function useDeployment() {
  return useQuery({
    queryKey: ["deployment"],
    queryFn: async () => {
      const response = await fetch("/deployment.json");
      if (
        !response.ok ||
        !response.headers.get("content-type")?.includes("application/json")
      )
        return null;
      const manifest = deploymentSchema.parse(await response.json());
      const b = manifest.base;
      if ((await baseClient.getChainId()) !== b.chainId)
        throw new Error(
          "RPC chain does not match the deployment. Writes disabled.",
        );
      const addresses = [
        b.asset,
        b.sourceVault,
        b.pool,
        b.target,
        b.signalAdapter,
        b.executor,
        b.callbackProxy,
      ];
      for (const address of addresses)
        if (
          (await baseClient.getCode({ address: address as Address })) ===
          undefined
        )
          throw new Error("Deployment bytecode is missing. Writes disabled.");
      const source = await baseClient.readContract({
        address: b.target as Address,
        abi: queueAbi,
        functionName: "underlyingVault",
      });
      const asset = await baseClient.readContract({
        address: b.target as Address,
        abi: queueAbi,
        functionName: "asset",
      });
      const executor = await baseClient.readContract({
        address: b.target as Address,
        abi: queueAbi,
        functionName: "executor",
      });
      const engine = await baseClient.readContract({
        address: b.executor as Address,
        abi: executorAbi,
        functionName: "_CALLBACK_SENDER",
      });
      const proxy = await baseClient.readContract({
        address: b.executor as Address,
        abi: executorAbi,
        functionName: "_SERVICE_PROVIDER",
      });
      if (
        source.toLowerCase() !== b.sourceVault.toLowerCase() ||
        asset.toLowerCase() !== b.asset.toLowerCase() ||
        executor.toLowerCase() !== b.executor.toLowerCase() ||
        engine.toLowerCase() !== manifest.lasna.engine.toLowerCase() ||
        proxy.toLowerCase() !== b.callbackProxy.toLowerCase()
      )
        throw new Error("Deployment identities do not match. Writes disabled.");
      const [
        shareDecimals,
        assetDecimals,
        lot,
        floor,
        cap,
        signalTarget,
        signalSource,
        signalAsset,
        executorTarget,
        executorSignal,
      ] = await Promise.all([
        baseClient.readContract({
          address: b.sourceVault as Address,
          abi: vaultAbi,
          functionName: "decimals",
        }),
        baseClient.readContract({
          address: b.target as Address,
          abi: queueAbi,
          functionName: "assetDecimals",
        }),
        baseClient.readContract({
          address: b.target as Address,
          abi: queueAbi,
          functionName: "requestLot",
        }),
        baseClient.readContract({
          address: b.target as Address,
          abi: queueAbi,
          functionName: "minAssetPerShareRay",
          args: [0],
        }),
        baseClient.readContract({
          address: b.target as Address,
          abi: queueAbi,
          functionName: "maxSharesPerCallback",
        }),
        baseClient.readContract({
          address: b.signalAdapter as Address,
          abi: signalAbi,
          functionName: "target",
        }),
        baseClient.readContract({
          address: b.signalAdapter as Address,
          abi: signalAbi,
          functionName: "source",
        }),
        baseClient.readContract({
          address: b.signalAdapter as Address,
          abi: signalAbi,
          functionName: "asset",
        }),
        baseClient.readContract({
          address: b.executor as Address,
          abi: executorAbi,
          functionName: "target",
        }),
        baseClient.readContract({
          address: b.executor as Address,
          abi: executorAbi,
          functionName: "signal",
        }),
      ]);
      if (
        shareDecimals !== manifest.parameters.shareDecimals ||
        assetDecimals !== manifest.parameters.assetDecimals ||
        lot !== BigInt(manifest.parameters.requestLotShares) ||
        floor !== BigInt(manifest.parameters.minAssetPerShareRay) ||
        cap !== BigInt(manifest.parameters.maxSharesPerCallback) ||
        signalTarget.toLowerCase() !== b.target.toLowerCase() ||
        signalSource.toLowerCase() !== b.sourceVault.toLowerCase() ||
        signalAsset.toLowerCase() !== b.asset.toLowerCase() ||
        executorTarget.toLowerCase() !== b.target.toLowerCase() ||
        executorSignal.toLowerCase() !== b.signalAdapter.toLowerCase()
      ) {
        throw new Error(
          "Deployment units, policies, or target relationships do not match. Writes disabled.",
        );
      }
      return manifest;
    },
    retry: false,
    staleTime: 60_000,
  });
}
export function useChainState(
  manifest: Deployment | null | undefined,
  controller: Address | undefined,
) {
  return useQuery({
    queryKey: [
      "chain-state",
      manifest?.deploymentId,
      manifest?.base.chainId,
      manifest?.base.target,
      controller,
    ],
    enabled: !!manifest,
    refetchInterval: 4000,
    queryFn: async () => {
      const b = manifest!.base;
      const target = b.target as Address;
      const source = b.sourceVault as Address;
      const read = <
        T extends
          | "activeEpochs"
          | "reservedAssets"
          | "trackedEscrowShares"
          | "requestsPaused"
          | "settlementPaused"
          | "guardian",
      >(
        functionName: T,
      ) =>
        baseClient.readContract({
          address: target,
          abi: queueAbi,
          functionName,
        });
      const [
        epochs,
        reserved,
        escrow,
        paused,
        settlementPaused,
        guardian,
        capacity,
        head,
        block,
      ] = await Promise.all([
        read("activeEpochs"),
        read("reservedAssets"),
        read("trackedEscrowShares"),
        read("requestsPaused"),
        read("settlementPaused"),
        read("guardian"),
        baseClient.readContract({
          address: b.signalAdapter as Address,
          abi: signalAbi,
          functionName: "maxExecutableShares",
        }),
        baseClient.readContract({
          address: target,
          abi: queueAbi,
          functionName: "headEpoch",
        }),
        baseClient.getBlockNumber(),
      ]);
      const balance = controller
        ? await baseClient.readContract({
            address: source,
            abi: vaultAbi,
            functionName: "balanceOf",
            args: [controller],
          })
        : 0n;
      const allowance = controller
        ? await baseClient.readContract({
            address: source,
            abi: vaultAbi,
            functionName: "allowance",
            args: [controller, target],
          })
        : 0n;
      const positions: Position[] = await Promise.all(
        epochs.map(async (epoch) => {
          const c = await baseClient.readContract({
            address: target,
            abi: queueAbi,
            functionName: "cohort",
            args: [epoch],
          });
          const requested = controller
            ? await baseClient.readContract({
                address: target,
                abi: queueAbi,
                functionName: "requestedShares",
                args: [epoch, controller],
              })
            : 0n;
          const pending = controller
            ? await baseClient.readContract({
                address: target,
                abi: queueAbi,
                functionName: "pendingShares",
                args: [epoch, controller],
              })
            : 0n;
          const claimable = controller
            ? await baseClient.readContract({
                address: target,
                abi: queueAbi,
                functionName: "claimableAssets",
                args: [epoch, controller],
              })
            : 0n;
          const claimed = controller
            ? await baseClient.readContract({
                address: target,
                abi: queueAbi,
                functionName: "paidAssets",
                args: [epoch, controller],
              })
            : 0n;
          return {
            epoch,
            requested,
            pending,
            claimable,
            claimed,
            total: c.totalShares,
            isSealed: c.isSealed,
            openedAt: c.openedAt,
          };
        }),
      );
      // Recent activity uses one RPC-sized page; Trace retains paged history.
      const from = block >= LOG_PAGE_BLOCKS
        ? block - LOG_PAGE_BLOCKS + 1n
        : BigInt(b.deploymentBlock);
      const logs = await baseClient.getLogs({
        address: target,
        fromBlock:
          from > BigInt(b.deploymentBlock) ? from : BigInt(b.deploymentBlock),
        toBlock: block,
      });
      const activities: Activity[] = [];
      for (const l of logs.reverse()) {
        try {
          const e = decodeEventLog({
            abi: queueAbi,
            data: l.data,
            topics: l.topics,
          });
          const detail = `Block ${l.blockNumber} · ${l.transactionHash.slice(0, 10)}…`;
          if (e.eventName === "ExitRequested")
            activities.push({
              id: l.transactionHash,
              title: "Exit request queued",
              detail,
              transactionHash: l.transactionHash,
              state: "pending",
              amount: e.args.shares,
              unit: "shares",
            });
          if (e.eventName === "CohortFulfilled")
            activities.push({
              id: e.args.commandId,
              title: "Assets reserved",
              detail,
              transactionHash: l.transactionHash,
              state: "success",
              amount: e.args.receivedAssets,
              unit: "dUSD",
            });
          if (e.eventName === "AssetsClaimed")
            activities.push({
              id: l.transactionHash,
              title: "Assets claimed",
              detail,
              transactionHash: l.transactionHash,
              state: "success",
              amount: e.args.assets,
              unit: "dUSD",
            });
        } catch {
          /* Unrelated standard or unknown event. */
        }
        if (activities.length === 20) break;
      }
      return {
        balance,
        allowance,
        positions,
        reserved,
        escrow,
        paused,
        settlementPaused,
        guardian,
        capacity,
        head,
        block,
        activities,
      };
    },
  });
}
