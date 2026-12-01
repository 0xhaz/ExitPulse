"""Strict receipt/log decoding and exact-fact correlation for the live legacy runner."""
from deploy_ping import number, same, public_cast, topic, HASH, ADDRESS

EVENTS = {
    "QueueSnapshotV2": ("base", "target", "QueueSnapshotV2(address,address,uint256,uint256,uint256,uint256,bool,bool,uint256,uint64,uint32)", 4, 8),
    "LiquiditySnapshotV2": ("base", "signalAdapter", "LiquiditySnapshotV2(address,address,uint256,uint256,uint256,bool,uint64,uint32)", 4, 5),
    "CommandResultV2": ("base", "executor", "CommandResultV2(bytes32,address,uint256,uint8,uint256,uint256,uint256,uint256,uint64,bool)", 4, 7),
    "CohortFulfilled": ("base", "target", "CohortFulfilled(uint256,bytes32,uint256,uint256,uint256,uint256)", 3, 4),
    "AssetsClaimed": ("base", "target", "AssetsClaimed(uint256,address,address,uint256)", 4, 1),
    "CallbackDispatched": ("lasna", "engine", "CallbackDispatched(bytes32,uint256,uint256,uint256,uint256,uint32,bytes32,bytes32)", 3, 6),
}

def words(data, count):
    if not isinstance(data, str) or len(data) != 2 + 64 * count or not data.startswith("0x"):
        raise RuntimeError("Malformed ABI word count")
    try:
        return [int(data[2 + i * 64:2 + (i + 1) * 64], 16) for i in range(count)]
    except ValueError as error:
        raise RuntimeError("Malformed ABI words") from error

def address_topic(value):
    if not HASH.fullmatch(value or "") or number(value) >= 2**160:
        raise RuntimeError("Noncanonical indexed address")
    return "0x" + value[-40:]

def boolean(value):
    if value not in (0, 1):
        raise RuntimeError("Malformed ABI boolean")
    return value == 1

def narrow(value, bits):
    if value >= 2**bits:
        raise RuntimeError("Malformed narrow integer")
    return str(value)

def identity(chain_id, log):
    if not ADDRESS.fullmatch(log.get("address", "")) or not all(HASH.fullmatch(log.get(k, "")) for k in ["blockHash", "transactionHash"]):
        raise RuntimeError("Missing canonical log identity")
    encoded = public_cast("abi-encode", "f(uint256,address,uint256,uint256,uint256)", str(chain_id), log["address"], str(number(log["blockHash"])), str(number(log["transactionHash"])), str(number(log["logIndex"])))
    return public_cast("keccak", encoded)

def decode_event(manifest, chain, log):
    if log.get("removed") or not log.get("topics"):
        return None
    matched = next(((name, spec) for name, spec in EVENTS.items() if spec[0] == chain and same(log["topics"][0], topic(spec[2])) and same(log["address"], manifest[chain].get(spec[1]))), None)
    if not matched:
        return None
    name, spec = matched
    t = log["topics"]
    if len(t) != spec[3] or not all(HASH.fullmatch(v or "") for v in t):
        raise RuntimeError("Malformed event topics")
    d = words(log["data"], spec[4])
    if name == "QueueSnapshotV2":
        a = dict(target=address_topic(t[1]), asset=address_topic(t[2]), seq=str(number(t[3])), headEpoch=str(d[0]), pendingShares=str(d[1]), quantumShares=str(d[2]), isSealed=boolean(d[3]), settlementPaused=boolean(d[4]), totalPendingShares=str(d[5]), observedAt=narrow(d[6], 64), schemaVersion=narrow(d[7], 32))
    elif name == "LiquiditySnapshotV2":
        a = dict(target=address_topic(t[1]), asset=address_topic(t[2]), seq=str(number(t[3])), maxExecutableShares=str(d[0]), indicativeAssetPerShareRay=str(d[1]), sourcePaused=boolean(d[2]), observedAt=narrow(d[3], 64), schemaVersion=narrow(d[4], 32))
    elif name == "CommandResultV2":
        a = dict(commandId=t[1].lower(), target=address_topic(t[2]), epoch=str(number(t[3])), result=narrow(d[0], 8), filledShares=str(d[1]), receivedAssets=str(d[2]), queueSeqAfter=str(d[3]), liquiditySeqAfter=str(d[4]), observedAt=narrow(d[5], 64), duplicate=boolean(d[6]))
        if d[0] > 5:
            raise RuntimeError("Unknown command result code")
    elif name == "CohortFulfilled":
        a = dict(epoch=str(number(t[1])), commandId=t[2].lower(), filledShares=str(d[0]), receivedAssets=str(d[1]), cumulativeFilledShares=str(d[2]), cumulativeProceeds=str(d[3]))
    elif name == "AssetsClaimed":
        a = dict(epoch=str(number(t[1])), controller=address_topic(t[2]), receiver=address_topic(t[3]), assets=str(d[0]))
    else:
        a = dict(commandId=t[1].lower(), epoch=str(number(t[2])), queueSeq=str(d[0]), liquiditySeq=str(d[1]), maxShares=str(d[2]), attempt=narrow(d[3], 32), queueLogId="0x" + f"{d[4]:064x}", liquidityLogId="0x" + f"{d[5]:064x}")
    if name in ["QueueSnapshotV2", "LiquiditySnapshotV2", "CommandResultV2"] and not same(a["target"], manifest["base"]["target"]):
        raise RuntimeError("Event target mismatch")
    if name in ["QueueSnapshotV2", "LiquiditySnapshotV2"] and (not same(a["asset"], manifest["base"]["asset"]) or a["schemaVersion"] != "2"):
        raise RuntimeError("Event asset/schema mismatch")
    return dict(chain=chain, event=name, args=a, identity=identity(manifest[chain]["chainId"], log), log=log)

def correlate(events, epoch):
    unique = {e["identity"].lower(): e for e in events}
    event_list = list(unique.values())
    ids = {e["args"]["commandId"] for e in event_list if e["event"] in ["CallbackDispatched", "CohortFulfilled", "CommandResultV2"] and e["args"].get("epoch") == str(epoch)}
    commands = []
    for command_id in sorted(ids):
        find = lambda name: sorted([e for e in event_list if e["event"] == name and e["args"].get("commandId") == command_id], key=lambda e: (number(e["log"]["blockNumber"]), number(e["log"]["logIndex"])))
        dispatches, fills, results = find("CallbackDispatched"), find("CohortFulfilled"), find("CommandResultV2")
        if not dispatches or not fills or not results:
            continue
        d = dispatches[0]["args"]
        q, l = unique.get(d["queueLogId"].lower()), unique.get(d["liquidityLogId"].lower())
        if not q or not l:
            continue
        if q["event"] != "QueueSnapshotV2" or l["event"] != "LiquiditySnapshotV2" or q["args"]["seq"] != d["queueSeq"] or l["args"]["seq"] != d["liquiditySeq"] or q["args"]["headEpoch"] != str(epoch):
            raise RuntimeError("Dispatched exact origin facts do not match")
        if not q["args"]["isSealed"] or q["args"]["settlementPaused"] or l["args"]["sourcePaused"] or int(l["args"]["maxExecutableShares"]) < int(q["args"]["quantumShares"]) or int(q["args"]["quantumShares"]) == 0:
            raise RuntimeError("Dispatched facts were not economically eligible")
        if len(fills) != 1:
            raise RuntimeError("Multiple economic fills use one command")
        f = fills[0]["args"]
        if f["epoch"] != str(epoch) or not 0 < int(f["filledShares"]) <= min(int(d["maxShares"]), int(q["args"]["pendingShares"]), int(l["args"]["maxExecutableShares"])) or int(f["receivedAssets"]) <= 0:
            raise RuntimeError("Economic fill differs from the dispatched limits")
        for r in results:
            a = r["args"]
            if a["epoch"] != str(epoch) or a["result"] != "0" or a["filledShares"] != f["filledShares"] or a["receivedAssets"] != f["receivedAssets"]:
                raise RuntimeError("Authenticated acknowledgment differs from economic fill")
            if int(a["queueSeqAfter"]) <= int(d["queueSeq"]) or int(a["liquiditySeqAfter"]) <= int(d["liquiditySeq"]):
                raise RuntimeError("Acknowledgment barriers did not advance both origin facts")
            if any(a[k] != results[0]["args"][k] for k in ["queueSeqAfter", "liquiditySeqAfter"]):
                raise RuntimeError("Duplicate acknowledgments disagree")
        for retry in dispatches:
            if any(retry["args"][k] != d[k] for k in ["epoch", "queueSeq", "liquiditySeq", "maxShares", "queueLogId", "liquidityLogId"]):
                raise RuntimeError("A retry changed the economic payload")
        commands.append(dict(commandId=command_id, epoch=str(epoch), queue=q, liquidity=l, dispatches=dispatches, fills=fills, results=results))
    return commands
