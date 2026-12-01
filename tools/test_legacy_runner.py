"""Disposable encrypted-wallet integration driver. Only connects to owned loopback EVMs."""
import json
from pathlib import Path
import sys
import tempfile
from deploy_ping import Rpc, Signer, hidden_password_command, number
from deploy_legacy import LegacyRunner

directory = Path(sys.argv[1])
clients = {name: Rpc(name) for name in ["base", "lasna"]}
for name, client in clients.items():
    client.url = "http://127.0.0.1:" + ("18545" if name == "base" else "19545")
    client.call("anvil_nodeInfo", [])
policy = json.loads((directory / "policy.json").read_text())
secret = bytearray(b"disposable-local-integration-only")
try:
    with tempfile.TemporaryDirectory() as folder:
        hidden_password_command(["cast", "wallet", "new", folder, "fixture", "--color", "never"], secret, max_prompts=2)
        signer = Signer("fixture", secret, keystore_path=Path(folder) / "fixture")
        owner = signer.cast("wallet", "address", "--color", "never")
        for client in clients.values():
            client.call("anvil_setBalance", [owner, hex(100 * 10**18)])
        kwargs = dict(settings=dict(deployerAddress=owner, guardianAddress=owner, keystoreAccount="fixture"), clients=clients, policy=policy, evidence=directory / "evidence", environment="local", connect_path=directory / "active.json")
        runner = LegacyRunner(directory / "state.json", **kwargs)
        assert runner.preflight()
        runner.signer = signer
        runner.run()
        nonces = {name: number(client.call("eth_getTransactionCount", [owner, "latest"])) for name, client in clients.items()}
        resumed = LegacyRunner(directory / "state.json", **kwargs)
        resumed.policy_checks()
        resumed.verify_completed()
        assert nonces == {name: number(client.call("eth_getTransactionCount", [owner, "latest"])) for name, client in clients.items()}
        print("PASS: all 29 stages, actual claims, encrypted signing, and read-only resume", flush=True)
finally:
    secret[:] = b"\0" * len(secret)
