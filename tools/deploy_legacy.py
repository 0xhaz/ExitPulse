#!/usr/bin/env python3
"""Plan or run the legacy testnet checkpoint. Keystore unlocking stays in the local terminal."""
import argparse
import datetime
import getpass
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time
from urllib.parse import urlparse
from deploy_ping import ROOT, NETWORKS, Rpc, Signer, ADDRESS, HASH, atomic_json, public_cast, calldata, creation, number, same, topic
from legacy_tx import TransactionBook, STAGES, CORE, DEMO, artifact, computed_address
from legacy_evidence import words, address_topic, decode_event, correlate

PROXY = NETWORKS["base"]["provider"]
SYSTEM = NETWORKS["lasna"]["provider"]
CRON = "0x0000000000000000000000000000000000ffffff"
CRON_TOPIC = "0x04463f7c1651e6b9774d7f85c85bb94654e3c46ca79b0c16fb16d4183307b687"
FAUCET = "0x2afaFD298b23b62760711756088F75B7409f5967"
IMPLEMENTATION_SLOT = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc"
PRICE_LIMITS = {"base": 100_000_000, "lasna": 200_000_000_000}
BASE_L1_CONTINGENCY = 10**15
# Base's public RPC rejects eth_getLogs ranges over 200 blocks (HTTP 413).
LOG_PAGE_BLOCKS = 200

def timestamp():
    return datetime.datetime.now(datetime.timezone.utc).isoformat()

def ceil_div(n, d):
    return (n + d - 1) // d

def reserve_targets(prices, fees, callback_gas):
    bill = lambda chain, gas: ceil_div(prices[chain] * fees[chain]["coefficient"] * gas, 1000)
    return {"base": 100 * bill("base", callback_gas + fees["base"]["extraGas"]), "lasna": 140 * bill("lasna", 900_000 + fees["lasna"]["extraGas"])}

def configuration_hash(policy, owner, guardian, full_demo):
    fields = {k: policy[k] for k in ["callbackGas", "maxSharesPerCallback", "shareDecimals", "sourceBytecodeHashes", "proxy", "proxyCodeHash", "parameters"]}
    fields["dependencies"] = {k: policy["dependencies"][k] for k in ["delegates", "dispatchSlots", "binding"]}
    creations = {name: public_cast("keccak", artifact(name)["bytecode"]["object"]) for name in {v[3] for v in STAGES.values() if v[3]}}
    return public_cast("keccak", "0x" + json.dumps(dict(policy=fields, creations=creations, owner=owner.lower(), guardian=guardian.lower(), fullDemo=full_demo), sort_keys=True, separators=(",", ":")).encode().hex())

class LegacyRunner(TransactionBook):
    def __init__(self, path, *, settings=None, clients=None, policy=None, evidence=None, environment="testnet", full_demo=True, connect_path=None):
        self.path = Path(path)
        self.evidence = Path(evidence) if evidence else ROOT / "evidence/legacy"
        self.environment = environment
        self.settings = settings or json.loads((ROOT / "deployments/testnet-accounts.json").read_text())
        self.owner = self.settings.get("deployerAddress", "")
        self.guardian = self.settings.get("guardianAddress", "")
        self.account = self.settings.get("keystoreAccount", "")
        if not ADDRESS.fullmatch(self.owner) or not ADDRESS.fullmatch(self.guardian) or not re.fullmatch(r"[A-Za-z0-9_.-]+", self.account):
            raise RuntimeError("Configure the public signer, guardian, and saved keystore name")
        if not same(self.owner, self.guardian):
            raise RuntimeError("These frozen constructors require deployer and guardian to match; separate authority before selecting another deployer")
        self.clients = clients or {n: Rpc(n) for n in NETWORKS}
        if environment == "local":
            if any(urlparse(c.url).hostname not in ["localhost", "127.0.0.1", "::1"] for c in self.clients.values()):
                raise RuntimeError("Local tests require loopback RPCs")
        elif environment != "testnet" or any(urlparse(c.url).scheme != "https" for c in self.clients.values()):
            raise RuntimeError("Live deployment requires HTTPS testnet RPCs")
        self.policy = policy or json.loads((ROOT / "deployments/legacy-gas-policy.json").read_text())
        self.full_demo = full_demo
        self.callback_gas = int(self.policy["callbackGas"])
        self.cap = int(self.policy["maxSharesPerCallback"])
        self.digest = configuration_hash(self.policy, self.owner, self.guardian, full_demo)
        self.connect_path = Path(connect_path) if connect_path else ROOT / "apps/web/public/deployment.json"
        if self.path.exists():
            self.manifest = json.loads(self.path.read_text())
            if self.manifest.get("configurationHash") != self.digest or self.manifest.get("environment") != environment:
                raise RuntimeError("Started deployment configuration/mode differs; do not reuse or overwrite its state")
        else:
            self.manifest = dict(kind="legacy-deployment-state", manifestVersion=1, environment=environment, status="not_deployed", configurationHash=self.digest, deployerAddress=self.owner, guardianAddress=self.guardian, keystoreAccount=self.account, fullDemo=full_demo, base=dict(chainId=84532, callbackProxy=PROXY, deploymentBlock=None, **{k: None for k in ["asset", "pool", "sourceVault", "target", "signalAdapter", "executor", "demoDriver"]}), lasna=dict(chainId=5318007, system=SYSTEM, engine=None, deploymentBlock=None), stages={}, controls={})
        self.prices = {}
        self.targets = {}
        self.signer = None
        self.events = {}
        journal = self.evidence / "observations.jsonl"
        if journal.exists():
            for line in journal.read_text().splitlines():
                if line.strip():
                    e = json.loads(line)
                    self.events[e["identity"].lower()] = e
        self.cursors = {n: int(self.manifest[n]["deploymentBlock"] or 0) for n in NETWORKS}

    def sequence(self):
        return CORE + (DEMO if self.full_demo else [])

    def read_uint(self, chain, address, signature, *args):
        return words(self.clients[chain].read(address, signature, *args), 1)[0]

    def read_address(self, chain, address, signature, *args):
        result = self.clients[chain].read(address, signature, *args)
        words(result, 1)
        return address_topic(result)

    def policy_checks(self):
        p = self.policy
        expected = ["ExitPulseQueue4626", "SettlementExecutor", "LiquiditySignalAdapter", "LegacyVault4626Fixture", "PricedSource", "ExitPulseReactive"]
        if p.get("status") != "base_proxy_fork_validated" or p.get("shareDecimals") != 6 or p.get("maxControllersPerCohort") != 8 or p.get("maxActiveCohorts") != 8 or p.get("minimumForwardedHeadroomPercent") != 30 or not 100_000 <= self.callback_gas <= 1_500_000 or self.cap != 1_000_000_000 or not same(p["proxy"], PROXY):
            raise RuntimeError("Invalid or unsupported frozen gas policy")
        if set(p["sourceBytecodeHashes"]) != set(expected):
            raise RuntimeError("Frozen policy does not pin every measured contract")
        for name in expected:
            if not same(public_cast("keccak", artifact(name)["bytecode"]["object"]), p["sourceBytecodeHashes"][name]):
                raise RuntimeError(f"{name} differs from the measured bytecode; rebuild and rerun gas:proxy-fork")
        b = self.clients["base"]
        pins = [dict(address=PROXY, codeHash=p["proxyCodeHash"])] + p["dependencies"]["delegates"]
        if not p["dependencies"]["delegates"] or (p["dependencies"]["binding"] == "storage_slots" and not p["dependencies"]["dispatchSlots"]):
            raise RuntimeError("Missing proxy implementation pins")
        for pin in pins:
            if not same(public_cast("keccak", b.code(pin["address"])), pin["codeHash"]):
                raise RuntimeError("Proxy router/implementation bytecode changed")
        for pin in p["dependencies"]["dispatchSlots"]:
            if not same(b.call("eth_getStorageAt", [PROXY, pin["slot"], "latest"]), pin["value"]):
                raise RuntimeError("Proxy dispatch binding changed")
        for name, expected_value in [("_extraGas()", p["parameters"]["extraGas"]), ("_maxChargeGas()", p["parameters"]["maxChargeGas"]), ("_gasPriceCoeffPer1000()", p["parameters"]["coefficientPer1000"])]:
            if self.read_uint("base", PROXY, name) != int(expected_value):
                raise RuntimeError("Base proxy gas/fee settings changed")

    def verify_ping(self):
        if self.environment == "local":
            for c in self.clients.values():
                c.call("anvil_nodeInfo", [])
            return
        from deploy_ping import Runner as PingRunner
        runner = PingRunner(ROOT / "deployments/ping.base-sepolia-lasna.json")
        if runner.manifest.get("status") != "passed":
            raise RuntimeError("The live authenticated ping has not passed")
        runner.clients = self.clients
        runner.verify_completed()

    def lasna_pins(self):
        client = self.clients["lasna"]
        slot = client.call("eth_getStorageAt", [SYSTEM, IMPLEMENTATION_SLOT, "latest"])
        implementation = address_topic(slot)
        code = client.code(implementation) if number(slot) else "0x"
        if self.environment == "testnet" and code == "0x":
            raise RuntimeError("Lasna system implementation binding has no code")
        pins = dict(systemCodeHash=public_cast("keccak", client.code(SYSTEM)), slot=slot, implementationCodeHash=public_cast("keccak", code), cronCodeHash=public_cast("keccak", client.code(CRON)))
        expected = self.manifest.get("lasnaDependencyPins") or getattr(self, "reviewed_lasna_pins", None)
        if expected and expected != pins:
            raise RuntimeError("Lasna system/implementation/cron changed since review")
        return pins

    def preflight(self, fund_lasna=False):
        for name, c in self.clients.items():
            if number(c.call("eth_chainId", [])) != NETWORKS[name]["id"] or c.code(NETWORKS[name]["provider"]) == "0x":
                raise RuntimeError("Wrong testnet chain or missing provider")
        self.policy_checks()
        self.verify_ping()
        if topic("Cron10(uint256)") != CRON_TOPIC:
            raise RuntimeError("Cron10 topic differs from the documented topic")
        cron_code = self.clients["lasna"].code(CRON)
        if cron_code == "0x":
            raise RuntimeError("The documented Lasna cron emitter has no code")
        self.reviewed_lasna_pins = self.lasna_pins()
        fees, snapshots = {}, {}
        for name, c in self.clients.items():
            provider = NETWORKS[name]["provider"]
            head = c.call("eth_getBlockByNumber", ["latest", False])
            read = lambda sig: words(c.call("eth_call", [{"to": provider, "data": calldata(sig)}, head["number"]]), 1)[0]
            fees[name] = dict(extraGas=read("_extraGas()"), maxChargeGas=read("_maxChargeGas()"), coefficient=read("_gasPriceCoeffPer1000()"))
            price = max(1, 2 * number(c.call("eth_gasPrice", [])))
            if price > PRICE_LIMITS[name]:
                raise RuntimeError("Current price exceeds the runner's absolute reviewed fee ceiling")
            self.prices[name] = price
            snapshots[name] = dict(chainId=NETWORKS[name]["id"], blockNumber=str(number(head["number"])), blockHash=head["hash"], providerCodeHash=public_cast("keccak", c.code(provider)), balanceWei=str(number(c.call("eth_getBalance", [self.owner, "latest"]))), gasPriceCapWei=str(price), providerFees={k: str(v) for k, v in fees[name].items()})
        if self.environment == "testnet":
            prior = json.loads((ROOT / self.policy["evidenceDirectory"] / "verification.json").read_text())["providerFees"]["lasna"]
            if not same(snapshots["lasna"]["providerCodeHash"], prior["providerCodeHash"]):
                raise RuntimeError("Lasna system bytecode changed since gas/funding review")
            if any(fees["lasna"][k] != int(prior[v]) for k, v in [("extraGas", "extraGas"), ("maxChargeGas", "maxChargeGas"), ("coefficient", "coefficientPer1000")]):
                raise RuntimeError("Lasna system fee settings changed since review")
        self.targets = reserve_targets(self.prices, fees, self.callback_gas)
        if self.manifest.get("initialFundingTargets"):
            self.targets = {k: int(v) for k, v in self.manifest["initialFundingTargets"].items()}
        remaining_gas = {n: sum(STAGES[s][1] for s in self.sequence() if STAGES[s][0] == n and not self.done(s)) for n in NETWORKS}
        deposits = {}
        for name, stage, field in [("base", "fundExecutor", "executor"), ("lasna", "fundEngine", "engine")]:
            recipient = self.manifest[name].get(field)
            if self.done(stage):
                deposits[name] = 0
            elif recipient:
                reserve = self.read_uint(name, NETWORKS[name]["provider"], "reserves(address)", recipient)
                debt = self.read_uint(name, NETWORKS[name]["provider"], "debt(address)", recipient)
                deposits[name] = max(0, self.targets[name] + debt - reserve)
            else:
                deposits[name] = self.targets[name]
        required = {n: deposits[n] + remaining_gas[n] * self.prices[n] + (BASE_L1_CONTINGENCY if n == "base" else 0) for n in NETWORKS}
        balances = {n: int(snapshots[n]["balanceWei"]) for n in NETWORKS}
        shortfall = max(0, required["lasna"] - balances["lasna"])
        transfer = 0
        if shortfall and fund_lasna and not self.done("faucet"):
            transfer = (ceil_div(ceil_div(shortfall, 100), 10**16) + 1) * 10**16
            if transfer > 5 * 10**17:
                raise RuntimeError("Faucet transfer exceeds the runner's 0.5 test ETH ceiling")
            if self.clients["base"].code(FAUCET) == "0x":
                raise RuntimeError("Documented Base Sepolia faucet code is missing")
        required["base"] += transfer + (STAGES["faucet"][1] * self.prices["base"] if transfer else 0)
        funded = balances["base"] >= required["base"] and balances["lasna"] + transfer * 100 >= required["lasna"]
        plan = dict(checkedAt=timestamp(), status="funded_plan" if funded else "funding_required", deployer=self.owner, guardian=self.guardian, keystoreAccount=self.account, scope="Full legacy deployment, atomic 60/40 demo, and 100-share connected-wallet preparation" if self.full_demo else "Deploy and activate only", callbackGas=str(self.callback_gas), snapshots=snapshots, initialReserveTargetsWei={k: str(v) for k, v in self.targets.items()}, remainingWalletGasEnvelope={k: dict(gas=str(remaining_gas[k]), maximumCostWei=str(remaining_gas[k] * self.prices[k])) for k in NETWORKS}, requiredWalletBalancesWei={k: str(v) for k, v in required.items()}, lasnaShortfallWei=str(shortfall), plannedBaseFaucetTransferWei=str(transfer), faucetAddress=FAUCET if transfer else None, cron=dict(address=CRON, topic=CRON_TOPIC, codeHash=public_cast("keccak", cron_code)), newStages=self.preview(transfer, deposits), notes=["Reserve targets cover ten declared conservative recovery sequences; deployment/operator gas is separate.", "Base L1 data fees are outside the L2 gas bound; 0.001 test ETH contingency is included.", "Confirmed stages and an already sent faucet request are never blindly repeated."])
        plan["lasnaDependencyPins"] = self.reviewed_lasna_pins
        self.plan = plan
        atomic_json(self.evidence / "deployment-plan.json", plan)
        print(f"Legacy plan: {plan['status']}; callback gas {self.callback_gas}; Base reserve {self.targets['base'] / 10**18:.7f} test ETH; engine reserve {self.targets['lasna'] / 10**18:g} lREACT.")
        print(f"Native balances: Base {balances['base'] / 10**18:.9f} test ETH; Lasna {balances['lasna'] / 10**18:.7f} lREACT.")
        if transfer:
            print(f"Explicit --fund-lasna action: {transfer / 10**18:g} Base Sepolia test ETH → request(address) for {transfer * 100 / 10**18:g} lREACT to {self.owner}.")
        elif shortfall:
            print(f"Lasna shortfall including remaining operator gas: {shortfall / 10**18:.7f} lREACT. Use --fund-lasna to review a bounded testnet faucet transfer.")
        for item in plan["newStages"]:
            print(f"  {item['chain']:5s} nonce {item['predictedNonce']:>3s}  {item['stage']:22s} gas cap {item['maximumGas']}")
        print(f"Reviewable plan: {self.evidence / 'deployment-plan.json'}")
        return funded

    def preview(self, transfer, deposits):
        addresses = {n: dict(self.manifest[n]) for n in NETWORKS}
        nonces = {n: number(c.call("eth_getTransactionCount", [self.owner, "pending"])) for n, c in self.clients.items()}
        output = []
        for stage in (["faucet"] if transfer else []) + self.sequence():
            if self.done(stage):
                continue
            chain, maximum, field, contract = STAGES[stage]
            if field:
                addresses[chain][field] = computed_address(self.owner, nonces[chain])
            if stage == "faucet":
                to, data, value = FAUCET, calldata("request(address)", self.owner), transfer
            elif stage in ["fundEngine", "fundExecutor"]:
                recipient = addresses[chain]["executor" if chain == "base" else "engine"]
                to, data, value = NETWORKS[chain]["provider"], calldata("depositTo(address)", recipient), deposits[chain]
            else:
                to, data, value = self.operation(stage, addresses)
            prefix = len(artifact(contract)["bytecode"]["object"]) if contract else 0
            output.append(dict(stage=stage, chain=chain, predictedNonce=str(nonces[chain]), maximumGas=str(maximum), contract=contract, predictedCreatedAddress=addresses[chain].get(field) if field else None, recipient=to, nativeValueWei=str(value), inputHash=public_cast("keccak", data), calldata=data if not field else None, constructorArgumentsAbiEncoded="0x" + data[prefix:] if field else None))
            nonces[chain] += 1
        return output

    def operation(self, stage, addresses=None):
        current = addresses or self.manifest
        b, l = current["base"], current["lasna"]
        constructors = {
            "asset": ("MockAsset", "constructor()", []),
            "pool": ("CreditPoolFixture", "constructor(address,address)", [b["asset"], self.owner]),
            "source": ("LegacyVault4626Fixture", "constructor(address,address)", [b["asset"], b["pool"]]),
            "queue": ("ExitPulseQueue4626", "constructor(address,uint256,uint256)", [b["sourceVault"], 10**27, self.cap]),
            "signal": ("LiquiditySignalAdapter", "constructor(address,address)", [b["target"], b["sourceVault"]]),
            "engine": ("ExitPulseReactive", "constructor(uint256,address,address,address,uint256,uint64)", [84532, b["target"], b["signalAdapter"], b["asset"], self.cap, self.callback_gas]),
            "executor": ("SettlementExecutor", "constructor(address,address,address,address)", [PROXY, l["engine"], b["target"], b["signalAdapter"]]),
            "demoDriver": ("LegacyDemoDriver", "constructor(address,address)", [b["sourceVault"], b["target"]]),
        }
        if stage in constructors:
            name, signature, args = constructors[stage]
            if any(a is None for a in args):
                raise RuntimeError("Deployment dependency has not been confirmed")
            return None, creation(name, signature, *map(str, args)), 0
        calls = {
            "configurePool": (b["pool"], "configure(address,address)", [b["sourceVault"], b["signalAdapter"]]),
            "configureSource": (b["sourceVault"], "configureSignal(address)", [b["signalAdapter"]]),
            "configureQueue": (b["target"], "configure(address,address)", [b["executor"], b["signalAdapter"]]),
            "activate": (l["engine"], "activate(address)", [b["executor"]]),
            "initialQueue": (b["target"], "publishQueueSnapshot()", []),
            "initialLiquidity": (b["signalAdapter"], "publishSnapshot()", []),
            "seedDemo": (b["demoDriver"], "seed()", []),
            "borrowDemo": (b["pool"], "borrow(uint256)", [100_000_000]),
            "approveRepayment": (b["asset"], "approve(address,uint256)", [b["pool"], 100_000_000]),
            "requestPair": (b["demoDriver"], "requestPair()", []),
            "sealDemo": (b["target"], "sealIfMature(uint256)", [1]),
            "repay25": (b["pool"], "repay(uint256)", [25_000_000]),
            "claimAlice15": (b["demoDriver"], "claimAlice(uint256)", [15_000_000]),
            "repay75": (b["pool"], "repay(uint256)", [75_000_000]),
            "claimAlice45": (b["demoDriver"], "claimAlice(uint256)", [45_000_000]),
            "claimBob40": (b["demoDriver"], "claimBob(uint256)", [40_000_000]),
            "approveWalletDeposit": (b["asset"], "approve(address,uint256)", [b["sourceVault"], 100_000_000]),
            "depositWallet": (b["sourceVault"], "deposit(uint256,address)", [100_000_000, self.owner]),
            "borrowWallet": (b["pool"], "borrow(uint256)", [100_000_000]),
        }
        to, signature, args = calls[stage]
        if to is None or any(a is None for a in args):
            raise RuntimeError("Call dependency has not been confirmed")
        return to, calldata(signature, *map(str, args)), 0

    def fund_provider(self, stage):
        chain = STAGES[stage][0]
        provider = NETWORKS[chain]["provider"]
        recipient = self.manifest[chain]["executor" if chain == "base" else "engine"]
        if self.done(stage):
            return
        reserve = self.read_uint(chain, provider, "reserves(address)", recipient)
        debt = self.read_uint(chain, provider, "debt(address)", recipient)
        amount = max(0, self.targets[chain] + debt - reserve)
        if amount:
            self.transaction(stage, provider, calldata("depositTo(address)", recipient), amount)
        else:
            self.manifest["stages"][stage] = dict(status="satisfied_by_state", recipient=recipient, reserveWei=str(reserve), debtWei=str(debt), checkedAt=timestamp())
            self.save()
        if self.read_uint(chain, provider, "debt(address)", recipient) != 0 or self.read_uint(chain, provider, "reserves(address)", recipient) < self.targets[chain]:
            raise RuntimeError("Provider funding did not reach the reviewed initial reserve")

    def fund_testnet(self, timeout=180):
        value = int(self.plan["plannedBaseFaucetTransferWei"])
        if not self.done("faucet"):
            if not value:
                return
            self.manifest["faucetExpectedCreditWei"] = str(value * 100)
            self.save()
            self.transaction("faucet", FAUCET, calldata("request(address)", self.owner), value)
        needed = int(self.plan["requiredWalletBalancesWei"]["lasna"])
        deadline = time.monotonic() + timeout
        print("Waiting for the recorded testnet faucet credit; no second request will be submitted…", flush=True)
        while time.monotonic() < deadline:
            if number(self.clients["lasna"].call("eth_getBalance", [self.owner, "latest"])) >= needed:
                return
            time.sleep(3)
        raise RuntimeError("Faucet credit not yet sufficient. The transfer is recorded; rerun to observe it without sending another request.")

    def check_wiring(self):
        b, l = self.manifest["base"], self.manifest["lasna"]
        checks = [
            ("base", b["pool"], "guardian()", self.guardian), ("base", b["pool"], "borrower()", self.owner),
            ("base", b["pool"], "provider()", b["sourceVault"]), ("base", b["pool"], "signal()", b["signalAdapter"]),
            ("base", b["sourceVault"], "guardian()", self.guardian), ("base", b["sourceVault"], "asset()", b["asset"]), ("base", b["sourceVault"], "pool()", b["pool"]), ("base", b["sourceVault"], "signal()", b["signalAdapter"]),
            ("base", b["target"], "guardian()", self.guardian), ("base", b["target"], "asset()", b["asset"]), ("base", b["target"], "underlyingVault()", b["sourceVault"]), ("base", b["target"], "executor()", b["executor"]), ("base", b["target"], "signal()", b["signalAdapter"]),
            ("base", b["signalAdapter"], "target()", b["target"]), ("base", b["signalAdapter"], "source()", b["sourceVault"]), ("base", b["signalAdapter"], "asset()", b["asset"]),
            ("base", b["executor"], "target()", b["target"]), ("base", b["executor"], "signal()", b["signalAdapter"]), ("base", b["executor"], "_SERVICE_PROVIDER()", PROXY), ("base", b["executor"], "_CALLBACK_SENDER()", l["engine"]),
            ("lasna", l["engine"], "guardian()", self.guardian), ("lasna", l["engine"], "target()", b["target"]), ("lasna", l["engine"], "signal()", b["signalAdapter"]), ("lasna", l["engine"], "asset()", b["asset"]), ("lasna", l["engine"], "_SERVICE_PROVIDER()", SYSTEM), ("lasna", l["engine"], "CRON()", CRON),
        ]
        for chain, address, signature, expected in checks:
            if not same(self.read_address(chain, address, signature), expected):
                raise RuntimeError(f"Immutable/frozen wiring mismatch: {signature}")
        if self.read_uint("lasna", l["engine"], "originChainId()") != 84532 or self.read_uint("lasna", l["engine"], "callbackGas()") != self.callback_gas or self.read_uint("lasna", l["engine"], "maxSharesPerCallback()") != self.cap:
            raise RuntimeError("Engine chain/gas/share cap mismatch")
        for signature, expected in [("shareDecimals()", 6), ("assetDecimals()", 6), ("requestLot()", 10**6), ("maxSharesPerCallback()", self.cap)]:
            if self.read_uint("base", b["target"], signature) != expected:
                raise RuntimeError("Queue unit/cap mismatch")
        if self.read_uint("base", b["target"], "minAssetPerShareRay(uint8)", "0") != 10**27:
            raise RuntimeError("Queue minimum-price policy mismatch")
        for stage, record in self.manifest["stages"].items():
            if STAGES[stage][2]:
                chain, _, field, _ = STAGES[stage]
                if not same(public_cast("keccak", self.clients[chain].code(self.manifest[chain][field])), self.manifest["codeHashes"][stage]):
                    raise RuntimeError("Previously recorded deployment code changed")

    def capture_receipt(self, chain, receipt):
        client = self.clients[chain]
        canonical = client.call("eth_getBlockByNumber", [receipt["blockNumber"], False])
        if number(receipt["status"]) != 1 or not canonical or not same(canonical["hash"], receipt["blockHash"]):
            raise RuntimeError("Evidence receipt is reverted or noncanonical")
        atomic_json(self.evidence / "receipts" / f"{chain}-{receipt['transactionHash']}.json", receipt)
        for log in receipt["logs"]:
            event = decode_event(self.manifest, chain, log)
            if not event:
                continue
            key = event["identity"].lower()
            if key not in self.events:
                if len(self.events) >= 10_000:
                    raise RuntimeError("Evidence scan limit reached; inspect the observer export")
                self.events[key] = event
                self.evidence.mkdir(parents=True, exist_ok=True)
                with (self.evidence / "observations.jsonl").open("a") as file:
                    file.write(json.dumps(event, separators=(",", ":")) + "\n")

    def scan(self):
        for chain, client in self.clients.items():
            start = self.cursors[chain]
            head = number(client.call("eth_blockNumber", []))
            addresses = [self.manifest["lasna"]["engine"]] if chain == "lasna" else [self.manifest["base"][k] for k in ["target", "signalAdapter", "executor"]]
            if any(a is None for a in addresses):
                continue
            for _ in range(8):
                if start > head:
                    break
                end = min(head, start + LOG_PAGE_BLOCKS - 1)
                logs = client.call("eth_getLogs", [dict(address=addresses[0] if len(addresses) == 1 else addresses, fromBlock=hex(start), toBlock=hex(end))])
                for tx_hash in dict.fromkeys(log["transactionHash"] for log in logs):
                    self.capture_receipt(chain, client.receipt(tx_hash))
                start = end + 1
                self.cursors[chain] = start

    def wait_for(self, label, condition, timeout=180):
        deadline = time.monotonic() + timeout
        print(f"Observing {label}; no synthetic delivery or extra transaction…", flush=True)
        while time.monotonic() < deadline:
            self.scan()
            if condition():
                return
            time.sleep(2)
        self.manifest["status"] = "awaiting_delivery"
        self.save()
        raise RuntimeError(f"Timed out observing {label}. Receipts are retained; rerun to reuse confirmed stages, or use --observe for reads only.")

    def initial_caches(self):
        engine = self.manifest["lasna"]["engine"]
        q = words(self.clients["lasna"].read(engine, "queue()"), 9)
        l = words(self.clients["lasna"].read(engine, "capacity()"), 7)
        qe = self.events.get("0x" + f"{q[6]:064x}")
        le = self.events.get("0x" + f"{l[4]:064x}")
        return bool(qe and le and qe["event"] == "QueueSnapshotV2" and le["event"] == "LiquiditySnapshotV2" and int(qe["args"]["seq"]) == q[0] > 0 and int(le["args"]["seq"]) == l[0] > 0 and q[1] == 0 and q[2] == 0 and l[1] == 0)

    def recheck_observations(self):
        """Journal entries are hints until matched to current canonical receipts."""
        receipts = {}
        for event in self.events.values():
            chain, log = event["chain"], event["log"]
            key = (chain, log["transactionHash"].lower())
            if key not in receipts:
                receipts[key] = self.clients[chain].receipt(log["transactionHash"])
            receipt = receipts[key]
            matched = next((candidate for candidate in receipt["logs"] if number(candidate["logIndex"]) == number(log["logIndex"])), None)
            if not matched or any(matched.get(k) != log.get(k) for k in ["address", "blockHash", "transactionHash", "topics", "data"]):
                raise RuntimeError("Observation changed canonical identity; inspect the journal before resuming")
            if decode_event(self.manifest, chain, matched) != event:
                raise RuntimeError("Saved observation differs from canonical decoding")

    def verify_claim_transfers(self, claims):
        transfer_topic = topic("Transfer(address,address,uint256)")
        for claim in claims:
            receipt = self.clients["base"].receipt(claim["log"]["transactionHash"])
            transfers = [log for log in receipt["logs"] if same(log["address"], self.manifest["base"]["asset"]) and len(log["topics"]) == 3 and same(log["topics"][0], transfer_topic) and same(address_topic(log["topics"][1]), self.manifest["base"]["target"]) and same(address_topic(log["topics"][2]), self.owner)]
            if len(transfers) != 1 or words(transfers[0]["data"], 1)[0] != int(claim["args"]["assets"]):
                raise RuntimeError("Claim event lacks the exact dUSD transfer to its owner")

    def wait_maturity(self):
        request = self.manifest["stages"]["requestPair"]
        client = self.clients["base"]
        block = client.call("eth_getBlockByNumber", [hex(int(request["blockNumber"])), False])
        needed = number(block["timestamp"]) + 5
        deadline = time.monotonic() + 45
        while time.monotonic() < deadline:
            latest = client.call("eth_getBlockByNumber", ["latest", False])
            delta = needed - number(latest["timestamp"])
            if delta <= 0:
                return
            if self.environment == "local":
                client.call("anvil_setBlockTimestampInterval", [delta])
                client.call("evm_mine", [])
                client.call("anvil_setBlockTimestampInterval", [0])
            else:
                time.sleep(2)
        raise RuntimeError("Base has not reached the cohort's on-chain seal time")

    def actor_addresses(self):
        driver = self.manifest["base"]["demoDriver"]
        a = self.read_address("base", driver, "alice()")
        b = self.read_address("base", driver, "bob()")
        for actor in [a, b]:
            if not same(self.read_address("base", actor, "owner()"), driver) or not same(self.read_address("base", actor, "source()"), self.manifest["base"]["sourceVault"]) or not same(self.read_address("base", actor, "queue()"), self.manifest["base"]["target"]):
                raise RuntimeError("Demo actor ownership/target mismatch")
        if same(a, b) or not same(self.read_address("base", driver, "owner()"), self.owner):
            raise RuntimeError("Demo driver/controller identity mismatch")
        self.manifest["demoActors"] = dict(driver=driver, alice=a, bob=b, owner=self.owner)
        self.save()
        return a, b

    def commands(self):
        return correlate(list(self.events.values()), 1)

    def economic_total(self):
        return sum(int(c["fills"][0]["args"]["receivedAssets"]) for c in self.commands())

    def check_commands(self):
        for c in self.commands():
            d, result = c["dispatches"][0]["args"], c["results"][0]["args"]
            outcome = words(self.clients["base"].read(self.manifest["base"]["executor"], "outcomes(bytes32)", c["commandId"]), 8)
            expected = public_cast("keccak", public_cast("abi-encode", "f(uint256,uint256,uint256,uint256)", "1", d["maxShares"], d["queueSeq"], d["liquiditySeq"]))
            if outcome[0] != number(expected) or outcome[1:] != [1, 0, int(result["filledShares"]), int(result["receivedAssets"]), int(result["queueSeqAfter"]), int(result["liquiditySeqAfter"]), 1]:
                raise RuntimeError("Durable executor outcome differs from authenticated command evidence")

    def run(self, fund_lasna=False):
        self.recover_pending()
        if not self.manifest.get("initialFundingTargets"):
            self.manifest["initialFundingTargets"] = {k: str(v) for k, v in self.targets.items()}
            self.manifest["lasnaDependencyPins"] = self.reviewed_lasna_pins
            self.save()
        if fund_lasna or self.done("faucet"):
            self.fund_testnet()
        for stage in CORE:
            if stage in ["fundEngine", "fundExecutor"]:
                self.fund_provider(stage)
                continue
            if stage == "activate":
                self.check_wiring()
                self.policy_checks()
                self.lasna_pins()
            self.capture_receipt(STAGES[stage][0], self.transaction(stage, *self.operation(stage)))
        self.check_wiring()
        if not self.read_uint("lasna", self.manifest["lasna"]["engine"], "activated()") or not same(self.read_address("lasna", self.manifest["lasna"]["engine"], "executor()"), self.manifest["base"]["executor"]):
            raise RuntimeError("Engine was not activated with the expected executor")
        if not self.done("seedDemo"):
            self.wait_for("both authoritative initial caches", self.initial_caches)
            self.manifest["controls"]["initialCachesObserved"] = True
            self.manifest["status"] = "activated"
            self.save()
        if not self.full_demo:
            self.verify_completed()
            return
        for stage in DEMO:
            if stage == "seedDemo":
                self.actor_addresses()
            if stage == "borrowDemo" and not self.done(stage):
                self.wait_for("liquid source with no queued demand", self.no_demand)
                if self.read_uint("base", self.manifest["base"]["pool"], "cash()") != 100_000_000 or self.read_uint("lasna", self.manifest["lasna"]["engine"], "nonce()") != 0:
                    raise RuntimeError("Unexpected demand/economic state before the no-demand control")
                self.manifest["controls"]["noDemandObserved"] = True
                self.save()
            if stage == "sealDemo" and not self.done(stage):
                self.wait_maturity()
            if stage == "repay25" and not self.done(stage):
                self.wait_for("sealed demand with zero source capacity", self.no_capacity)
                self.manifest["controls"]["noCapacityObserved"] = True
                self.save()
            if stage == "claimAlice15" and not self.done(stage):
                self.wait_for("25 dUSD partial fill with exact origin/dispatch/ACK correlation", lambda: self.economic_total() == 25_000_000)
                a, b = self.actor_addresses()
                if self.read_uint("base", self.manifest["base"]["target"], "claimableAssets(uint256,address)", "1", a) != 15_000_000 or self.read_uint("base", self.manifest["base"]["target"], "claimableAssets(uint256,address)", "1", b) != 10_000_000:
                    raise RuntimeError("Actual partial claimability is not 15/10")
                self.check_commands()
            if stage == "claimAlice45" and not self.done(stage):
                self.wait_for("75 dUSD final fill", lambda: self.economic_total() == 100_000_000)
                self.check_commands()
            self.capture_receipt(STAGES[stage][0], self.transaction(stage, *self.operation(stage)))
        self.verify_wallet_preparation()
        self.verify_completed()

    def verify_wallet_preparation(self):
        base = self.manifest["base"]
        values = dict(walletShares=self.read_uint("base", base["sourceVault"], "balanceOf(address)", self.owner), walletAssets=self.read_uint("base", base["asset"], "balanceOf(address)", self.owner), poolCash=self.read_uint("base", base["pool"], "cash()"), escrowShares=self.read_uint("base", base["target"], "trackedEscrowShares()"), reservedAssets=self.read_uint("base", base["target"], "reservedAssets()"))
        if values != dict(walletShares=100_000_000, walletAssets=100_000_000, poolCash=0, escrowShares=0, reservedAssets=0):
            raise RuntimeError("Connected-wallet preparation balances do not reconcile")
        self.manifest["walletPreparation"] = dict(checkedAt=timestamp(), **{k: str(v) for k, v in values.items()})
        self.save()

    def no_demand(self):
        engine = self.manifest["lasna"]["engine"]
        q = words(self.clients["lasna"].read(engine, "queue()"), 9)
        l = words(self.clients["lasna"].read(engine, "capacity()"), 7)
        expected = max((int(e["args"]["seq"]) for e in self.events.values() if e["event"] == "LiquiditySnapshotV2"), default=0)
        # Adapter capacity is custody-limited, so it is zero before requests even
        # while both controllers can synchronously redeem their liquid shares.
        actors = self.manifest["demoActors"]
        source = self.manifest["base"]["sourceVault"]
        return q[1] == 0 and q[2] == 0 and l[0] >= expected > 0 and l[1] == 0 and self.read_uint("lasna", engine, "nonce()") == 0 and self.read_uint("base", source, "maxRedeem(address)", actors["alice"]) == 60_000_000 and self.read_uint("base", source, "maxRedeem(address)", actors["bob"]) == 40_000_000

    def no_capacity(self):
        q = words(self.clients["lasna"].read(self.manifest["lasna"]["engine"], "queue()"), 9)
        l = words(self.clients["lasna"].read(self.manifest["lasna"]["engine"], "capacity()"), 7)
        return q[1] == 1 and q[2] == 100_000_000 and q[4] == 1 and l[1] == 0 and self.read_uint("lasna", self.manifest["lasna"]["engine"], "nonce()") == 0

    def verify_completed(self):
        self.recover_pending()
        if not all(self.done(stage) for stage in self.sequence()) or not self.manifest["controls"].get("initialCachesObserved"):
            raise RuntimeError("The deployment/demo has incomplete stages; verification cannot activate the browser manifest")
        self.check_wiring()
        self.lasna_pins()
        if self.read_uint("lasna", self.manifest["lasna"]["engine"], "activated()") != 1 or not same(self.read_address("lasna", self.manifest["lasna"]["engine"], "executor()"), self.manifest["base"]["executor"]):
            raise RuntimeError("Expected engine activation is not present")
        for stage, record in self.manifest["stages"].items():
            if record["status"] == "confirmed":
                r = self.clients[STAGES[stage][0]].receipt(record["transactionHash"])
                self.check_receipt(stage, record["intent"], r)
                self.capture_receipt(STAGES[stage][0], r)
        self.scan()
        self.recheck_observations()
        if self.full_demo:
            a, b = self.actor_addresses()
            if self.read_uint("base", self.manifest["base"]["demoDriver"], "epoch()") != 1 or len(self.commands()) != 2 or self.economic_total() != 100_000_000:
                raise RuntimeError("Full two-command live demonstration is not verified yet")
            for actor, quantity in [(a, 60_000_000), (b, 40_000_000)]:
                if self.read_uint("base", self.manifest["base"]["target"], "paidAssets(uint256,address)", "1", actor) != quantity or self.read_uint("base", self.manifest["base"]["target"], "pendingShares(uint256,address)", "1", actor) != 0:
                    raise RuntimeError("Historical controller claims do not reconcile")
            claims = [e for e in self.events.values() if e["event"] == "AssetsClaimed" and e["args"]["epoch"] == "1"]
            if sum(int(e["args"]["assets"]) for e in claims) != 100_000_000 or not all(same(e["args"]["receiver"], self.owner) and any(same(e["args"]["controller"], actor) for actor in [a, b]) for e in claims):
                raise RuntimeError("Canonical claim receipts do not reconcile to the recorded owner")
            self.verify_claim_transfers(claims)
            self.check_commands()
        report = dict(checkedAt=timestamp(), status="live_demo_verified" if self.full_demo else "activated", environment=self.environment, commands=self.commands() if self.full_demo else [], controls=self.manifest["controls"], liveDuplicateDrillVerified=False, liveUnderfundingDrillVerified=False, billing={}, limitations=["A successful baseline deployment/demo is not a live latency campaign.", "Forced duplicate delivery and deliberate live underfunding remain separate gates; local/fork evidence is retained."])
        for chain in NETWORKS:
            recipient = self.manifest[chain]["executor" if chain == "base" else "engine"]
            provider = NETWORKS[chain]["provider"]
            client = self.clients[chain]
            head = client.call("eth_getBlockByNumber", ["latest", False])
            read = lambda sig: words(client.call("eth_call", [{"to": provider, "data": calldata(sig, recipient)}, head["number"]]), 1)[0]
            debt, reserve = read("debt(address)"), read("reserves(address)")
            if not same(client.call("eth_getBlockByNumber", [head["number"], False])["hash"], head["hash"]):
                raise RuntimeError("Billing snapshot changed canonical block")
            if debt:
                raise RuntimeError("Provider debt remains; inspect funding and recover before marking this checkpoint verified")
            report["billing"][chain] = dict(recipient=recipient, provider=provider, reserveWei=str(reserve), debtWei=str(debt), blockNumber=str(number(head["number"])), blockHash=head["hash"])
        self.manifest["status"] = report["status"]
        self.manifest["verifiedAt"] = timestamp()
        self.save()
        atomic_json(self.evidence / "verification.json", report)
        self.export()
        print(f"Verified {report['status']}. Canonical evidence: {self.evidence / 'verification.json'}")

    def export(self):
        if self.manifest["status"] not in ["activated", "live_demo_verified"]:
            raise RuntimeError("Incomplete deployments cannot become the active browser manifest")
        b, l = self.manifest["base"], self.manifest["lasna"]
        manifest = dict(schemaVersion=2, deploymentId="legacy-" + b["target"][2:10], mode="LEGACY_4626", environment=self.environment, base={k: b[k] for k in ["chainId", "asset", "sourceVault", "pool", "target", "signalAdapter", "executor", "callbackProxy", "deploymentBlock"]}, lasna={k: l[k] for k in ["chainId", "system", "engine", "deploymentBlock"]}, parameters=dict(assetDecimals=6, shareDecimals=6, requestLotShares="1000000", minAssetPerShareRay=str(10**27), maxSharesPerCallback=str(self.cap)), callbackGasBudget=str(self.callback_gas), guardianAddress=self.guardian, demo=self.manifest.get("demoActors"), evidence=dict(codeHashes=self.manifest["codeHashes"], verificationPath=str(self.evidence / "verification.json")), verificationStatus=self.manifest["status"])
        atomic_json(self.path.with_name("legacy.base-sepolia-lasna.json"), manifest)
        atomic_json(self.connect_path, manifest)

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--broadcast", action="store_true")
    parser.add_argument("--fund-lasna", action="store_true", help="Review/request a bounded Base Sepolia faucet transfer if needed")
    parser.add_argument("--deploy-only", action="store_true", help="Activate without running the controlled 60/40 demo")
    parser.add_argument("--observe", action="store_true", help="Verify completed receipts/state only, with no wallet unlock")
    args = parser.parse_args([a for a in sys.argv[1:] if a != "--"])
    os.chdir(ROOT)
    built = subprocess.run(["forge", "build", "--root", "contracts"], capture_output=True, text=True)
    if built.returncode:
        raise RuntimeError("Compilation failed. Run pnpm contracts:build to inspect it.")
    lock = ROOT / "deployments/.legacy-deploy.lock"
    descriptor = os.open(lock, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    os.close(descriptor)
    secret = None
    try:
        runner = LegacyRunner(ROOT / "deployments/legacy-deployment-state.json", full_demo=not args.deploy_only)
        runner.recover_pending()
        if args.observe or runner.manifest["status"] == "live_demo_verified" or (args.deploy_only and runner.manifest["status"] == "activated"):
            runner.policy_checks()
            runner.verify_completed()
            return
        funded = runner.preflight(args.fund_lasna)
        if not args.broadcast:
            print("Plan only. Run pnpm legacy:deploy -- --broadcast --fund-lasna locally to sign the reviewed full checkpoint.")
            return
        if runner.done("faucet") and not funded:
            runner.fund_testnet()
            funded = runner.preflight(args.fund_lasna)
        if not funded:
            raise RuntimeError("The reviewed plan is not funded. No wallet unlock or transaction was attempted.")
        if not sys.stdin.isatty():
            raise RuntimeError("Broadcast requires your local terminal for hidden keystore entry")
        password = getpass.getpass(f"Unlock {runner.account} locally (password never saved): ")
        secret = bytearray(password.encode()); del password
        if len(secret) > 4096:
            raise RuntimeError("Password exceeds supported terminal input length")
        runner.signer = Signer(runner.account, secret)
        if not same(runner.signer.cast("wallet", "address", "--color", "never"), runner.owner):
            raise RuntimeError("Keystore address differs from the reviewed deployer. Nothing was broadcast.")
        runner.run(args.fund_lasna)
    finally:
        if secret is not None:
            secret[:] = b"\0" * len(secret)
        lock.unlink(missing_ok=True)

if __name__ == "__main__":
    try:
        main()
    except (Exception, KeyboardInterrupt) as error:
        print("Stopped: " + (str(error).splitlines()[0] if str(error) else "interrupted"), file=sys.stderr)
        sys.exit(1)
