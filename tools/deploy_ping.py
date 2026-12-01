#!/usr/bin/env python3
"""Run from the user's terminal. Password stays in memory and hidden terminal prompts."""
import argparse
import datetime
import errno
import functools
import getpass
import json
import os
from pathlib import Path
import pty
import re
import secrets
import select
import signal
import subprocess
import sys
import termios
import time
import urllib.error
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
ADDRESS = re.compile(r"0x[0-9a-fA-F]{40}\Z")
HASH = re.compile(r"0x[0-9a-fA-F]{64}\Z")
NETWORKS = {
    "base": {"id": 84532, "env": "BASE_SEPOLIA_RPC_URL", "rpc": "https://sepolia.base.org", "provider": "0x476F44b11F5C942c58f4c8E3d0300E5710743585", "reserve": 10**15, "gasBudget": 10**16, "maximumGas": 4_500_000},
    "lasna": {"id": 5318007, "env": "LASNA_RPC_URL", "rpc": "https://lasna-rpc.rnk.dev/", "provider": "0x8888888888888888888888888888888888888888", "reserve": 10**17, "gasBudget": 6 * 10**17, "maximumGas": 2_750_000},
}
STAGES = {
    "source": ("base", "sourceDeploymentTx", "source"),
    "engine": ("lasna", "engineDeploymentTx", "engine"),
    "receiver": ("base", "receiverDeploymentTx", "receiver"),
    "engineFunding": ("lasna", "engineFundingTx", None),
    "receiverFunding": ("base", "receiverFundingTx", None),
    "activate": ("lasna", "activationTx", None),
    "ping": ("base", "sourcePingTx", None),
}

def number(value):
    return int(value, 16) if isinstance(value, str) and value.startswith("0x") else int(value)

def same(a, b):
    return isinstance(a, str) and isinstance(b, str) and a.lower() == b.lower()

def public_cast(*args):
    result = subprocess.run(["cast", *map(str, args)], cwd=ROOT, text=True, capture_output=True)
    if result.returncode:
        raise RuntimeError(result.stderr.strip().splitlines()[-1] if result.stderr.strip() else "Cast command failed")
    return result.stdout.strip()

@functools.lru_cache(maxsize=64)
def topic(signature):
    return public_cast("keccak", signature)

def calldata(signature, *args):
    return public_cast("calldata", signature, *args)

def creation(name, signature, *args):
    artifact = json.loads((ROOT / f"contracts/out/{name}.sol/{name}.json").read_text())
    return artifact["bytecode"]["object"] + public_cast("abi-encode", signature, *args)[2:]

def atomic_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + ".tmp")
    temporary.write_text(json.dumps(value, indent=2) + "\n")
    temporary.replace(path)

def validated_addresses(settings, manifest):
    owner = settings.get("deployerAddress")
    account = settings.get("keystoreAccount")
    if not ADDRESS.fullmatch(owner or "") or not re.fullmatch(r"[A-Za-z0-9_.-]+", account or ""):
        raise RuntimeError("Configure the public deployer address and saved keystore name first")
    if not same(owner, manifest.get("deployerAddress")):
        raise RuntimeError("Signer configuration differs from ping manifest")
    for name, network in NETWORKS.items():
        provider = manifest[name].get("callbackProxy" if name == "base" else "system")
        if manifest[name]["chainId"] != network["id"] or not same(provider, network["provider"]):
            raise RuntimeError("Only the configured Base Sepolia / Lasna provider pair is allowed")
    return owner, account

def find_event(receipt, emitter, signature, nonce=None, challenge=None):
    signature_topic = topic(signature)
    for log in receipt.get("logs", []):
        topics = log.get("topics", [])
        if not same(log.get("address"), emitter) or not topics or not same(topics[0], signature_topic):
            continue
        if nonce is not None and (len(topics) < 2 or number(topics[1]) != nonce):
            continue
        if challenge is not None and (len(topics) < 3 or not same(topics[2], challenge)):
            continue
        return log
    raise RuntimeError("Matching authenticated ping event was not found in the receipt")

class Rpc:
    def __init__(self, name):
        self.name = name
        self.url = os.environ.get(NETWORKS[name]["env"], NETWORKS[name]["rpc"])

    def call(self, method, params):
        body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode()
        request = urllib.request.Request(self.url, data=body, headers={"Content-Type": "application/json", "Accept": "application/json", "User-Agent": "ExitPulse/0.1"})
        try:
            with urllib.request.urlopen(request, timeout=20) as response:
                data = json.load(response)
        except urllib.error.HTTPError as error:
            # Some gateways put a useful JSON-RPC range error behind HTTP 413.
            detail = ""
            try:
                payload = json.loads(error.read(4096))
                message = payload.get("error", {}).get("message")
                if isinstance(message, str):
                    detail = ": " + message.splitlines()[0][:300]
            except (ValueError, AttributeError, IndexError):
                pass
            raise RuntimeError(f"{self.name} {method}: HTTP {error.code}{detail}") from error
        if "error" in data:
            raise RuntimeError(f"{self.name} {method}: {data['error'].get('message', 'RPC error')}")
        return data["result"]

    def read(self, address, signature, *args):
        return self.call("eth_call", [{"to": address, "data": calldata(signature, *args)}, "latest"])

    def code(self, address):
        return self.call("eth_getCode", [address, "latest"])

    def receipt(self, tx_hash, timeout=90):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            receipt = self.call("eth_getTransactionReceipt", [tx_hash])
            if receipt:
                if number(receipt["status"]) != 1:
                    raise RuntimeError(f"{self.name} transaction reverted: {tx_hash}")
                block = self.call("eth_getBlockByNumber", [receipt["blockNumber"], False])
                if not block or not same(block["hash"], receipt["blockHash"]):
                    raise RuntimeError("Receipt is not in the current canonical block")
                return receipt
            time.sleep(2)
        raise RuntimeError(f"Receipt still pending: {tx_hash}; do not resubmit this transaction")

class Signer:
    def __init__(self, account, password, keystore_path=None):
        self.account = account
        self.password = password
        self.keystore_path = keystore_path

    def cast(self, *args):
        arguments = list(map(str, args))
        split = arguments.index("--create") if "--create" in arguments else len(arguments)
        wallet = ["--keystore", str(self.keystore_path)] if self.keystore_path else ["--account", self.account]
        return hidden_password_command(
            ["cast", *arguments[:split], *wallet, *arguments[split:]], self.password,
        )

PASSWORD_PROMPT = re.compile(rb"(?:Enter (?:keystore )?password|Confirm password|Enter secret|Confirm secret):[ \t]*", re.IGNORECASE)

def hidden_password_command(command, password, max_prompts=1, timeout=120):
    """Use Cast's actual prompt on a private controlling terminal; never a password file."""
    pid, terminal = pty.fork()
    if pid == 0:
        try:
            # Explicit local prompting must not fall back to an inherited password-file path.
            os.environ.pop("ETH_PASSWORD", None)
            os.environ.pop("CAST_PASSWORD", None)
            os.chdir(ROOT)
            os.execvp(command[0], command)
        except BaseException:
            os._exit(127)
    output = bytearray()
    consumed = 0
    prompts = 0
    status = None
    deadline = time.monotonic() + timeout
    try:
        while time.monotonic() < deadline:
            readable, _, _ = select.select([terminal], [], [], 0.1)
            if not readable:
                ended, exit_status = os.waitpid(pid, os.WNOHANG)
                if ended:
                    status = exit_status
                    break
                continue
            try:
                data = os.read(terminal, 65536)
            except OSError as error:
                if error.errno == errno.EIO:
                    break
                raise
            if not data:
                break
            output.extend(data)
            match = PASSWORD_PROMPT.search(output, consumed)
            if match:
                consumed = match.end()
                if prompts >= max_prompts:
                    raise RuntimeError("Unexpected repeated password prompt; stopped without retrying the password")
                # Never send the password while the child terminal would echo it.
                echo_deadline = time.monotonic() + 2
                while termios.tcgetattr(terminal)[3] & termios.ECHO:
                    if time.monotonic() >= echo_deadline:
                        raise RuntimeError("Cast did not hide terminal input; password was not sent")
                    time.sleep(0.01)
                os.write(terminal, password + b"\n")
                prompts += 1
        else:
            raise RuntimeError("Signing command timed out; inspect any recorded pending transaction before retrying")
        if status is None:
            _, status = os.waitpid(pid, 0)
        clean = PASSWORD_PROMPT.sub(b"", output).decode("utf8", errors="replace").replace("\r", "").strip()
        secret = password.decode("utf8")
        if secret:
            clean = clean.replace(secret, "[redacted]")
        if os.waitstatus_to_exitcode(status) != 0:
            raise RuntimeError(clean or "Cast signing failed")
        return clean
    finally:
        os.close(terminal)
        if status is None:
            try:
                os.kill(pid, signal.SIGKILL)
                os.waitpid(pid, 0)
            except ProcessLookupError:
                pass
            except ChildProcessError:
                pass

class Runner:
    def __init__(self, manifest_path):
        self.path = manifest_path
        self.manifest = json.loads(manifest_path.read_text())
        settings = json.loads((ROOT / "deployments/testnet-accounts.json").read_text())
        self.owner, self.account = validated_addresses(settings, self.manifest)
        self.clients = {name: Rpc(name) for name in NETWORKS}
        self.evidence = ROOT / "evidence/ping"
        self.prices = {}
        self.signer = None

    def save(self):
        atomic_json(self.path, self.manifest)

    def preflight(self):
        plan = {"deployer": self.owner, "keystoreAccount": self.account, "networks": {}, "transactions": "3 deployments, 2 reserve deposits, activation, and one ping (completed stages are reused)"}
        for name, network in NETWORKS.items():
            client = self.clients[name]
            if number(client.call("eth_chainId", [])) != network["id"] or client.code(network["provider"]) == "0x":
                raise RuntimeError(f"{name}: wrong chain or missing provider code")
            price = max(1, number(client.call("eth_gasPrice", [])) * 2)
            self.prices[name] = price
            worst_gas = price * network["maximumGas"]
            if worst_gas > network["gasBudget"]:
                raise RuntimeError(f"{name}: current fee cap exceeds the runner's gas budget; review prices first")
            balance = number(client.call("eth_getBalance", [self.owner, "latest"]))
            if balance < worst_gas + network["reserve"]:
                raise RuntimeError(f"{name}: insufficient native funds for reserved fees plus bounded deployment gas")
            plan["networks"][name] = {"chainId": network["id"], "balanceWei": str(balance), "providerReserveTargetWei": str(network["reserve"]), "gasPriceCapWei": str(price), "maximumL2GasCostWei": str(worst_gas)}
        atomic_json(self.evidence / "deployment-plan.json", plan)
        print(json.dumps(plan, indent=2))
        print("Base reserve target: 0.001 test ETH. Lasna reserve target: 0.1 lREACT. Native gas is additional; Base L1 data fees are separate.")

    def apply_receipt(self, stage, receipt):
        chain, field, address_field = STAGES[stage]
        if not same(receipt.get("from"), self.owner):
            raise RuntimeError("Receipt sender differs from the configured deployer")
        pending = self.manifest.get("pendingOperation")
        if pending and pending.get("stage") == stage:
            if pending.get("to") and not same(receipt.get("to"), pending["to"]):
                raise RuntimeError("Receipt recipient differs from the recorded operation")
            tx = self.clients[chain].call("eth_getTransactionByHash", [receipt["transactionHash"]])
            if number(tx["nonce"]) != int(pending["nonce"]):
                raise RuntimeError("Receipt nonce differs from the recorded operation")
            if pending.get("dataHash") and not same(public_cast("keccak", tx["input"]), pending["dataHash"]):
                raise RuntimeError("Receipt input differs from the recorded operation")
        if address_field:
            address = receipt.get("contractAddress")
            if not ADDRESS.fullmatch(address or "") or self.clients[chain].code(address) == "0x":
                raise RuntimeError("Deployment receipt has no deployed code")
            self.manifest[chain][address_field] = address
            self.manifest.setdefault("deploymentBlocks", {})[stage] = str(number(receipt["blockNumber"]))
        self.manifest["evidence"][field] = receipt["transactionHash"]
        self.manifest.pop("pendingOperation", None)
        self.manifest["status"] = "in_progress"
        atomic_json(self.evidence / "receipts" / f"{receipt['transactionHash']}.json", receipt)
        self.save()
        return receipt

    def recover_pending(self):
        pending = self.manifest.get("pendingOperation")
        if not pending:
            return
        if not pending.get("transactionHash"):
            raise RuntimeError("An earlier signing/broadcast attempt has unknown outcome. Inspect its recorded nonce before any retry.")
        stage = pending["stage"]
        receipt = self.clients[STAGES[stage][0]].receipt(pending["transactionHash"])
        self.apply_receipt(stage, receipt)

    def transaction(self, stage, to, data, value=0, creation_tx=False):
        chain, field, _ = STAGES[stage]
        client = self.clients[chain]
        existing = self.manifest["evidence"].get(field)
        if existing:
            return client.receipt(existing)
        request = {"from": self.owner, "data": data, "value": hex(value)}
        if to:
            request["to"] = to
        estimate = number(client.call("eth_estimateGas", [request]))
        gas = (estimate * 130 + 99) // 100
        maximum = 2_000_000 if creation_tx else (500_000 if stage == "activate" else 250_000)
        if gas > maximum:
            raise RuntimeError(f"{stage}: estimated gas exceeds the reviewed operation cap")
        nonce = number(client.call("eth_getTransactionCount", [self.owner, "pending"]))
        self.manifest["pendingOperation"] = {"stage": stage, "chain": chain, "nonce": str(nonce), "to": to, "dataHash": public_cast("keccak", data), "valueWei": str(value), "gasLimit": str(gas), "gasPriceCapWei": str(self.prices[chain]), "transactionHash": None}
        self.save()
        args = ["send", "--rpc-url", client.url, "--chain", NETWORKS[chain]["id"], "--from", self.owner, "--nonce", nonce, "--legacy", "--gas-price", self.prices[chain], "--gas-limit", gas, "--async", "--color", "never"]
        if creation_tx:
            args += ["--create", data]
        else:
            args += [to, data, "--value", value]
        print(f"{stage}: signing on {chain} (gas limit {gas})…", flush=True)
        tx_hash = self.signer.cast(*args).strip('"')
        if not HASH.fullmatch(tx_hash):
            raise RuntimeError("Cast did not return an unambiguous transaction hash. Inspect the pending operation; do not retry blindly.")
        self.manifest["pendingOperation"]["transactionHash"] = tx_hash
        self.save()
        print(f"{stage}: {tx_hash}", flush=True)
        return self.apply_receipt(stage, client.receipt(tx_hash))

    def deploy(self, stage, name, signature, *args):
        chain, _, field = STAGES[stage]
        if self.manifest[chain].get(field):
            if self.clients[chain].code(self.manifest[chain][field]) == "0x":
                raise RuntimeError(f"Missing code at saved {stage} address; inspect deployment state")
            return self.manifest[chain][field]
        self.transaction(stage, None, creation(name, signature, *args), creation_tx=True)
        return self.manifest[chain][field]

    def fund(self, stage, recipient):
        chain, _, _ = STAGES[stage]
        client = self.clients[chain]
        provider = NETWORKS[chain]["provider"]
        reserve = number(client.read(provider, "reserves(address)", recipient))
        debt = number(client.read(provider, "debt(address)", recipient))
        target = NETWORKS[chain]["reserve"]
        if debt > 0:
            raise RuntimeError(f"{chain}: unexpected provider debt before ping; inspect funding before retry")
        if reserve < target:
            self.transaction(stage, provider, calldata("depositTo(address)", recipient), target - reserve)
        if number(client.read(provider, "debt(address)", recipient)) != 0 or number(client.read(provider, "reserves(address)", recipient)) < target:
            raise RuntimeError(f"{chain}: provider funding did not reach the reserve target")

    def wiring(self):
        base, lasna = self.clients["base"], self.clients["lasna"]
        source, receiver, engine = self.manifest["base"]["source"], self.manifest["base"]["receiver"], self.manifest["lasna"]["engine"]
        checks = [(base, source, "operator()", self.owner), (lasna, engine, "operator()", self.owner), (lasna, engine, "source()", source), (lasna, engine, "_SERVICE_PROVIDER()", NETWORKS["lasna"]["provider"]), (base, receiver, "_SERVICE_PROVIDER()", NETWORKS["base"]["provider"]), (base, receiver, "_CALLBACK_SENDER()", engine)]
        for client, contract, function, expected in checks:
            if not same("0x" + client.read(contract, function)[-40:], expected):
                raise RuntimeError(f"Identity mismatch: {function}")

    def watch(self, source_receipt):
        source = self.manifest["base"]["source"]
        engine = self.manifest["lasna"]["engine"]
        receiver = self.manifest["base"]["receiver"]
        source_log = find_event(source_receipt, source, "PingRequested(uint256,bytes32)")
        nonce, challenge = number(source_log["topics"][1]), source_log["topics"][2]
        if not same(challenge, self.manifest["evidence"]["challenge"]):
            raise RuntimeError("Source challenge differs from the saved run")
        self.manifest["evidence"]["nonce"] = str(nonce)
        self.save()
        nonce_topic = "0x" + f"{nonce:064x}"
        starts = {"base": number(source_receipt["blockNumber"]), "lasna": int(self.manifest["deploymentBlocks"]["engine"])}
        deadline = time.monotonic() + 120
        while time.monotonic() < deadline:
            for chain, contract, signature, field in [
                ("lasna", engine, "PingDispatched(uint256,bytes32,address)", "lasnaDispatchTx"),
                ("base", receiver, "PingAcknowledged(uint256,bytes32,bool)", "baseCallbackTx"),
            ]:
                if self.manifest["evidence"].get(field):
                    continue
                client = self.clients[chain]
                head = number(client.call("eth_blockNumber", []))
                start = max(starts[chain], head - 1999)
                logs = client.call("eth_getLogs", [{"address": contract, "fromBlock": hex(start), "toBlock": hex(head), "topics": [topic(signature), nonce_topic, challenge]}])
                if logs:
                    tx_hash = logs[0]["transactionHash"]
                    receipt = client.receipt(tx_hash)
                    find_event(receipt, contract, signature, nonce, challenge)
                    self.manifest["evidence"][field] = tx_hash
                    atomic_json(self.evidence / "receipts" / f"{tx_hash}.json", receipt)
                    self.save()
                    print(f"{field}: {tx_hash}", flush=True)
            if self.manifest["evidence"].get("lasnaDispatchTx") and self.manifest["evidence"].get("baseCallbackTx"):
                result = self.clients["base"].read(receiver, "challenges(uint256)", nonce)
                if not same(result, challenge):
                    raise RuntimeError("Receiver state did not acknowledge this challenge")
                self.manifest["status"] = "passed"
                self.manifest["verifiedAt"] = datetime.datetime.now(datetime.timezone.utc).isoformat()
                self.manifest["verificationBasis"] = "Canonical source/dispatch/callback receipts and receiver state. No latency SLA claimed."
                self.save()
                print("Authenticated Base → Lasna → Base ping verified. Manifest: deployments/ping.base-sepolia-lasna.json")
                return
            time.sleep(2)
        self.manifest["status"] = "awaiting_delivery"
        self.save()
        raise RuntimeError("No complete round trip observed within 120 seconds. Evidence is saved; no new ping was submitted automatically.")

    def run(self):
        if self.manifest.get("status") == "passed":
            self.verify_completed()
            print("This ping already passed; no new transaction will be sent.")
            return
        self.recover_pending()
        if self.manifest["evidence"].get("sourcePingTx"):
            self.wiring()
            self.watch(self.clients["base"].receipt(self.manifest["evidence"]["sourcePingTx"]))
            return
        source = self.deploy("source", "OmniPingSource", "constructor(address)", self.owner)
        callback_gas = int(self.manifest["callbackGas"])
        if callback_gas < 100_000 or callback_gas > 2_000_000:
            raise RuntimeError("Callback gas is outside the reviewed ping limits")
        engine = self.deploy("engine", "OmniPingReactive", "constructor(address,address,uint64)", source, self.owner, callback_gas)
        receiver = self.deploy("receiver", "OmniPingReceiver", "constructor(address,address)", NETWORKS["base"]["provider"], engine)
        self.wiring()
        self.fund("engineFunding", engine)
        self.fund("receiverFunding", receiver)
        current = "0x" + self.clients["lasna"].read(engine, "receiver()")[-40:]
        if number(current) == 0:
            self.transaction("activate", engine, calldata("activate(address)", receiver))
        if not same("0x" + self.clients["lasna"].read(engine, "receiver()")[-40:], receiver):
            raise RuntimeError("Engine activation did not bind the expected receiver")
        challenge = self.manifest["evidence"].get("challenge") or "0x" + secrets.token_hex(32)
        self.manifest["evidence"]["challenge"] = challenge
        self.save()
        source_receipt = self.transaction("ping", source, calldata("requestPing(bytes32)", challenge))
        self.watch(source_receipt)

    def verify_completed(self):
        for name, client in self.clients.items():
            if number(client.call("eth_chainId", [])) != NETWORKS[name]["id"]:
                raise RuntimeError("RPC chain differs from the completed ping")
        self.wiring()
        evidence = self.manifest["evidence"]
        nonce, challenge = int(evidence["nonce"]), evidence["challenge"]
        for chain, field, emitter, signature in [
            ("base", "sourcePingTx", self.manifest["base"]["source"], "PingRequested(uint256,bytes32)"),
            ("lasna", "lasnaDispatchTx", self.manifest["lasna"]["engine"], "PingDispatched(uint256,bytes32,address)"),
            ("base", "baseCallbackTx", self.manifest["base"]["receiver"], "PingAcknowledged(uint256,bytes32,bool)"),
        ]:
            receipt = self.clients[chain].receipt(evidence[field])
            find_event(receipt, emitter, signature, nonce, challenge)
        if not same(self.clients["base"].read(self.manifest["base"]["receiver"], "challenges(uint256)", nonce), challenge):
            raise RuntimeError("Completed ping no longer matches receiver state")

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--broadcast", action="store_true", help="Unlock locally and broadcast the reviewed testnet ping stages")
    args = parser.parse_args([arg for arg in sys.argv[1:] if arg != "--"])
    os.chdir(ROOT)
    built = subprocess.run(["forge", "build", "--root", "contracts", "--skip", "test"], cwd=ROOT, text=True, capture_output=True)
    if built.returncode:
        raise RuntimeError("Contract compilation failed. Run pnpm contracts:build to inspect the error.")
    runner = Runner(ROOT / "deployments/ping.base-sepolia-lasna.json")
    if runner.manifest.get("status") == "passed":
        runner.verify_completed()
        print("Completed ping reverified without unlocking the keystore or sending a transaction.")
        return
    runner.preflight()
    if not args.broadcast:
        print("Plan only. Run pnpm ping:deploy -- --broadcast from your terminal to proceed.")
        return
    if not sys.stdin.isatty():
        raise RuntimeError("Broadcast needs your local terminal for hidden password entry")
    lock = ROOT / "deployments/.ping-deploy.lock"
    descriptor = os.open(lock, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    os.close(descriptor)
    secret = None
    try:
        password = getpass.getpass(f"Unlock {runner.account} locally (password is never saved): ")
        secret = bytearray(password.encode("utf8"))
        del password
        if len(secret) > 4096:
            raise RuntimeError("Password exceeds the supported terminal-input limit")
        runner.signer = Signer(runner.account, secret)
        actual = runner.signer.cast("wallet", "address", "--color", "never")
        if not same(actual, runner.owner):
            raise RuntimeError("Keystore address differs from the configured deployer; nothing was broadcast")
        runner.run()
    finally:
        if secret is not None:
            secret[:] = b"\0" * len(secret)
        lock.unlink(missing_ok=True)

if __name__ == "__main__":
    try:
        main()
    except (Exception, KeyboardInterrupt) as error:
        print(f"Stopped: {str(error).splitlines()[0] if str(error) else 'interrupted'}", file=sys.stderr)
        sys.exit(1)
