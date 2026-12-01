export interface Position {
  epoch: bigint;
  requested: bigint;
  pending: bigint;
  claimable: bigint;
  claimed: bigint;
  total: bigint;
  isSealed: boolean;
  openedAt: bigint;
}
export interface Activity {
  id: string;
  title: string;
  detail: string;
  state: "pending" | "success" | "info";
  amount?: bigint;
  unit?: string;
  transactionHash?: `0x${string}`;
}
export interface Demo {
  balance: bigint;
  capacity: bigint;
  positions: Position[];
  activities: Activity[];
  repaid: bigint;
  next: bigint;
}
export const unit = 1_000_000n;
export const initialDemo = (): Demo => ({
  balance: 600n * unit,
  capacity: 0n,
  repaid: 0n,
  next: 2n,
  positions: [
    {
      epoch: 1n,
      requested: 60n * unit,
      pending: 60n * unit,
      claimable: 0n,
      claimed: 0n,
      total: 100n * unit,
      isSealed: true,
      openedAt: 0n,
    },
  ],
  activities: [
    {
      id: "demo-queued",
      title: "Exit request queued",
      detail: "Demo cohort #1 · 60 / 40 share allocation",
      state: "pending",
      amount: 60n * unit,
      unit: "shares",
    },
  ],
});
export function demoRequest(s: Demo, shares: bigint): Demo {
  if (s.positions.length >= 8) throw new Error("Queue capacity reached.");
  return {
    ...s,
    balance: s.balance - shares,
    next: s.next + 1n,
    positions: [
      ...s.positions,
      {
        epoch: s.next,
        requested: shares,
        pending: shares,
        claimable: 0n,
        claimed: 0n,
        total: shares,
        isSealed: false,
        openedAt: BigInt(Math.floor(Date.now() / 1000)),
      },
    ],
    activities: [
      {
        id: `demo-request-${s.next}`,
        title: "Exit request queued",
        detail: `Demo cohort #${s.next} · awaiting seal`,
        state: "pending",
        amount: shares,
        unit: "shares",
      },
      ...s.activities,
    ],
  };
}
export function demoRepay(s: Demo, assets: bigint): Demo {
  if (s.repaid + assets > 100n * unit)
    throw new Error("Demo borrower has repaid all 100 dUSD.");
  const head = s.positions.find((p) => p.pending > 0n);
  const allocation = head?.epoch === 1n ? (assets * 3n) / 5n : 0n;
  return {
    ...s,
    repaid: s.repaid + assets,
    positions: s.positions.map((p) =>
      p === head
        ? {
            ...p,
            pending: p.pending - allocation,
            claimable: p.claimable + allocation,
          }
        : p,
    ),
    activities: [
      {
        id: `demo-fill-${s.repaid + assets}`,
        title: "Assets reserved",
        detail: "Simulated liquidity → join → proportional fill",
        state: "success",
        amount: assets,
        unit: "dUSD",
      },
      ...s.activities,
    ],
  };
}
export function demoClaim(s: Demo, epoch: bigint): Demo {
  const p = s.positions.find((p) => p.epoch === epoch)!;
  return {
    ...s,
    positions: s.positions.map((p) =>
      p.epoch === epoch
        ? { ...p, claimed: p.claimed + p.claimable, claimable: 0n }
        : p,
    ),
    activities: [
      {
        id: `demo-claim-${epoch}-${p.claimed}`,
        title: "Assets claimed",
        detail: `Demo cohort #${epoch}`,
        state: "success",
        amount: p.claimable,
        unit: "dUSD",
      },
      ...s.activities,
    ],
  };
}
