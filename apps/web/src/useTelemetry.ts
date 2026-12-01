import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { HistoryReader, readFunding } from "@exitpulse/shared";
import type { Deployment, HistoryChain } from "@exitpulse/shared";
import { baseClient, baseRpc, lasnaClient, lasnaRpc } from "./clients";

export function engineClient(m: Deployment) {
  return m.environment === "local" && m.lasna.chainId === m.base.chainId
    ? baseClient
    : lasnaClient;
}
export function telemetryKey(m: Deployment | null | undefined) {
  return [
    m?.deploymentId,
    m?.base.chainId,
    m?.base.target,
    m?.base.signalAdapter,
    m?.base.executor,
    m?.base.callbackProxy,
    m?.lasna.chainId,
    m?.lasna.system,
    m?.lasna.engine,
    baseRpc,
    lasnaRpc,
  ];
}
export function useHistory(m: Deployment, chain: HistoryChain) {
  const client = chain === "base" ? baseClient : engineClient(m);
  const reader = useMemo(
    () => new HistoryReader(m, chain, client),
    [m, chain, client],
  );
  return useQuery({
    queryKey: ["history", ...telemetryKey(m), chain],
    queryFn: () => reader.scan(),
    // Catch up in bounded pages; use a slower cadence once history is current.
    refetchInterval: (query) => (query.state.data?.complete ? 4000 : 1000),
    retry: false,
  });
}
export function useBaseFunding(m: Deployment) {
  return useQuery({
    queryKey: ["funding", ...telemetryKey(m), "base"],
    queryFn: () => readFunding(baseClient, m, "base"),
    refetchInterval: 10_000,
    retry: false,
  });
}
export function useEngineFunding(m: Deployment) {
  return useQuery({
    queryKey: ["funding", ...telemetryKey(m), "lasna"],
    queryFn: () => readFunding(engineClient(m), m, "lasna"),
    refetchInterval: 10_000,
    retry: false,
  });
}
