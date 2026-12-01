"""Persistent transaction book for the legacy testnet runner; no secret storage."""
import datetime
import json
from pathlib import Path
from deploy_ping import ROOT, ADDRESS, HASH, atomic_json, public_cast, number, same, NETWORKS

# chain, absolute gas limit, deployed field, compiled contract name
STAGES = {
    "faucet": ("base", 200_000, None, None),
    "asset": ("base", 800_000, "asset", "MockAsset"),
    "pool": ("base", 1_000_000, "pool", "CreditPoolFixture"),
    "source": ("base", 2_000_000, "sourceVault", "LegacyVault4626Fixture"),
    "queue": ("base", 3_500_000, "target", "ExitPulseQueue4626"),
    "signal": ("base", 600_000, "signalAdapter", "LiquiditySignalAdapter"),
    "configurePool": ("base", 250_000, None, None),
    "configureSource": ("base", 250_000, None, None),
    "engine": ("lasna", 4_000_000, "engine", "ExitPulseReactive"),
    "executor": ("base", 1_200_000, "executor", "SettlementExecutor"),
    "configureQueue": ("base", 250_000, None, None),
    "fundExecutor": ("base", 150_000, None, None),
    "fundEngine": ("lasna", 150_000, None, None),
    "activate": ("lasna", 500_000, None, None),
    "initialQueue": ("base", 250_000, None, None),
    "initialLiquidity": ("base", 250_000, None, None),
    "demoDriver": ("base", 3_000_000, "demoDriver", "LegacyDemoDriver"),
    "seedDemo": ("base", 1_000_000, None, None),
    "borrowDemo": ("base", 250_000, None, None),
    "approveRepayment": ("base", 100_000, None, None),
    "requestPair": ("base", 1_200_000, None, None),
    "sealDemo": ("base", 400_000, None, None),
    "repay25": ("base", 250_000, None, None),
    "claimAlice15": ("base", 350_000, None, None),
    "repay75": ("base", 250_000, None, None),
    "claimAlice45": ("base", 350_000, None, None),
    "claimBob40": ("base", 350_000, None, None),
    "approveWalletDeposit": ("base", 100_000, None, None),
    "depositWallet": ("base", 500_000, None, None),
    "borrowWallet": ("base", 250_000, None, None),
}
CORE = list(STAGES)[1:16]
DEMO = list(STAGES)[16:]

def artifact(name):
    source = "VariablePrice.t" if name == "PricedSource" else "LegacyDemoDriver" if name == "LegacyDemoActor" else name
    return json.loads((ROOT / f"contracts/out/{source}.sol/{name}.json").read_text())

def computed_address(owner, nonce):
    output = public_cast("compute-address", owner, "--nonce", str(nonce))
    candidates = __import__("re").findall(r"0x[0-9a-fA-F]{40}(?![0-9a-fA-F])", output)
    if len(candidates) != 1:
        raise RuntimeError("Could not compute an unambiguous CREATE address")
    return candidates[0]

def matches_runtime(name, code):
    compiled = artifact(name)["deployedBytecode"]
    actual = bytearray.fromhex(code.removeprefix("0x"))
    expected = bytearray.fromhex(compiled["object"].removeprefix("0x"))
    if len(actual) != len(expected):
        return False
    for references in compiled.get("immutableReferences", {}).values():
        for reference in references:
            start, length = reference["start"], reference["length"]
            actual[start:start + length] = b"\0" * length
            expected[start:start + length] = b"\0" * length
    return actual == expected

class TransactionBook:
    def save(self):
        atomic_json(self.path, self.manifest)

    def done(self, stage):
        return self.manifest.get("stages", {}).get(stage, {}).get("status") in ("confirmed", "satisfied_by_state")

    def check_receipt(self, stage, intent, receipt):
        chain, _, field, contract = STAGES[stage]
        client = self.clients[chain]
        if number(receipt.get("status", 0)) != 1 or not same(receipt.get("from"), self.owner):
            raise RuntimeError("Receipt failed or has a different sender")
        block = client.call("eth_getBlockByNumber", [receipt["blockNumber"], False])
        if not block or not same(block["hash"], receipt["blockHash"]):
            raise RuntimeError("Stage receipt is no longer canonical")
        tx = client.call("eth_getTransactionByHash", [receipt["transactionHash"]])
        if not tx or not same(tx.get("from"), self.owner) or number(tx["nonce"]) != int(intent["nonce"]):
            raise RuntimeError("Stage transaction sender/nonce mismatch")
        if (tx.get("to") is None) != (intent["to"] is None) or (intent["to"] and not same(tx["to"], intent["to"])):
            raise RuntimeError("Stage recipient or creation kind mismatch")
        if number(tx["value"]) != int(intent["valueWei"]) or not same(public_cast("keccak", tx["input"]), intent["dataHash"]):
            raise RuntimeError("Stage value or input differs from the persisted intent")
        chain_id = number(tx["chainId"]) if tx.get("chainId") is not None else (number(tx["v"]) - 35) // 2
        if chain_id != NETWORKS[chain]["id"] or intent["chainId"] != NETWORKS[chain]["id"]:
            raise RuntimeError("Stage transaction chain mismatch")
        if number(tx["gas"]) != int(intent["gasLimit"]) or number(tx["gasPrice"]) > int(intent["gasPriceCapWei"]):
            raise RuntimeError("Stage transaction exceeds recorded gas/price bounds")
        if field:
            address = receipt.get("contractAddress")
            if not ADDRESS.fullmatch(address or "") or not same(address, computed_address(self.owner, int(intent["nonce"]))):
                raise RuntimeError("Created address differs from sender/nonce CREATE address")
            stored = self.manifest[chain].get(field)
            if stored and not same(stored, address):
                raise RuntimeError("Saved deployment field differs from its canonical creation receipt")
            code = client.code(address)
            if not matches_runtime(contract, code):
                raise RuntimeError("Created runtime does not match the compiled contract template")
        return tx

    def apply_receipt(self, stage, intent, receipt):
        self.check_receipt(stage, intent, receipt)
        chain, _, field, _ = STAGES[stage]
        if field:
            address = receipt["contractAddress"]
            self.manifest[chain][field] = address
            self.manifest.setdefault("codeHashes", {})[stage] = public_cast("keccak", self.clients[chain].code(address))
            if stage in ("asset", "engine"):
                self.manifest[chain]["deploymentBlock"] = str(number(receipt["blockNumber"]))
        record = dict(status="confirmed", intent=intent, transactionHash=receipt["transactionHash"], blockNumber=str(number(receipt["blockNumber"])), blockHash=receipt["blockHash"])
        self.manifest["stages"][stage] = record
        self.manifest.pop("pendingOperation", None)
        self.manifest["status"] = "in_progress"
        atomic_json(self.evidence / "receipts" / f"{chain}-{receipt['transactionHash']}.json", receipt)
        self.save()
        return receipt

    def recover_pending(self):
        pending = self.manifest.get("pendingOperation")
        if not pending:
            return
        stage = pending["stage"]
        if stage not in STAGES or pending["chainId"] != NETWORKS[STAGES[stage][0]]["id"]:
            raise RuntimeError("Unknown pending operation or chain")
        if not pending.get("transactionHash"):
            raise RuntimeError("A signing/broadcast attempt has unknown outcome. Inspect the persisted nonce; never delete pending state to force a retry.")
        receipt = self.clients[STAGES[stage][0]].receipt(pending["transactionHash"])
        self.apply_receipt(stage, pending, receipt)

    def transaction(self, stage, to, data, value=0):
        chain, maximum, field, _ = STAGES[stage]
        client = self.clients[chain]
        if self.done(stage):
            record = self.manifest["stages"][stage]
            if record["status"] == "satisfied_by_state":
                return None
            receipt = client.receipt(record["transactionHash"])
            self.check_receipt(stage, record["intent"], receipt)
            return receipt
        if self.manifest.get("pendingOperation"):
            raise RuntimeError("Resolve the existing pending operation before another transaction")
        if not self.signer:
            raise RuntimeError("A locally unlocked signer is required")
        if number(client.call("eth_chainId", [])) != NETWORKS[chain]["id"]:
            raise RuntimeError("RPC chain changed before signing")
        current_price = number(client.call("eth_gasPrice", []))
        if current_price > self.prices[chain]:
            raise RuntimeError("Current gas price exceeds the reviewed price cap; replan before signing")
        request = dict(from_=self.owner, data=data, value=hex(value))
        request["from"] = request.pop("from_")
        if to:
            request["to"] = to
        estimate = number(client.call("eth_estimateGas", [request]))
        gas = (estimate * 130 + 99) // 100
        if gas > maximum:
            raise RuntimeError(f"{stage}: gas estimate exceeds the reviewed operation cap")
        nonce = number(client.call("eth_getTransactionCount", [self.owner, "pending"]))
        intent = dict(stage=stage, chainId=NETWORKS[chain]["id"], nonce=str(nonce), to=to, dataHash=public_cast("keccak", data), valueWei=str(value), gasLimit=str(gas), gasPriceCapWei=str(self.prices[chain]), transactionHash=None)
        self.manifest["pendingOperation"] = intent
        self.save()
        args = ["send", "--rpc-url", client.url, "--chain", str(NETWORKS[chain]["id"]), "--from", self.owner, "--nonce", str(nonce), "--legacy", "--gas-price", str(self.prices[chain]), "--gas-limit", str(gas), "--async", "--color", "never"]
        args += ["--create", data] if field else [to, data, "--value", str(value)]
        print(f"{stage}: signing on {chain} (gas limit {gas}, native value {value} wei)…", flush=True)
        tx_hash = self.signer.cast(*args).strip('"')
        if not HASH.fullmatch(tx_hash):
            raise RuntimeError("Cast returned an ambiguous broadcast result; inspect the pending operation")
        intent["transactionHash"] = tx_hash
        self.save()
        print(f"{stage}: {tx_hash}", flush=True)
        return self.apply_receipt(stage, intent, client.receipt(tx_hash))
