import importlib.util
import io
import json
import os
from pathlib import Path
import re
import shutil
import tempfile
import unittest
import urllib.error
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("deploy_ping", Path(__file__).resolve().parents[1] / "tools/deploy_ping.py")
ping = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ping)
OWNER = "0x54812efcB8633224EdC32a268A7D580E0aBfB9Ae"
CHALLENGE = "0x" + "ab" * 32

class PingRunnerTests(unittest.TestCase):
    def test_rpc_http_error_names_chain_method_and_provider_range_limit(self):
        error = urllib.error.HTTPError("https://example.invalid", 413, "Payload Too Large", {}, io.BytesIO(b'{"error":{"code":-32614,"message":"eth_getLogs is limited to a 200 range"}}'))
        with patch.object(ping.urllib.request, "urlopen", side_effect=error):
            with self.assertRaisesRegex(RuntimeError, "base eth_getLogs: HTTP 413: eth_getLogs is limited to a 200 range"):
                ping.Rpc("base").call("eth_getLogs", [{}])

    def test_non_json_http_error_keeps_context_without_dumping_response(self):
        error = urllib.error.HTTPError("https://example.invalid", 502, "Bad Gateway", {}, io.BytesIO(b'<html>gateway response</html>'))
        with patch.object(ping.urllib.request, "urlopen", side_effect=error):
            with self.assertRaisesRegex(RuntimeError, "lasna eth_call: HTTP 502$"):
                ping.Rpc("lasna").call("eth_call", [])

    def settings(self):
        return {"deployerAddress": OWNER, "keystoreAccount": "exitpulse"}

    def manifest(self):
        return {"deployerAddress": OWNER, "base": {"chainId": 84532, "callbackProxy": ping.NETWORKS["base"]["provider"]}, "lasna": {"chainId": 5318007, "system": ping.NETWORKS["lasna"]["provider"]}}

    def test_mainnet_and_wrong_provider_are_rejected_before_signing(self):
        manifest = self.manifest()
        manifest["base"]["chainId"] = 8453
        with self.assertRaisesRegex(RuntimeError, "Only the configured"):
            ping.validated_addresses(self.settings(), manifest)
        manifest = self.manifest()
        manifest["lasna"]["system"] = OWNER
        with self.assertRaisesRegex(RuntimeError, "Only the configured"):
            ping.validated_addresses(self.settings(), manifest)

    def test_signer_cannot_differ_from_reviewed_manifest(self):
        manifest = self.manifest()
        manifest["deployerAddress"] = "0x" + "12" * 20
        with self.assertRaisesRegex(RuntimeError, "differs"):
            ping.validated_addresses(self.settings(), manifest)

    def test_password_uses_native_hidden_prompt_not_file_or_arguments(self):
        secret = bytearray(b"unit-test-only-password")
        def execute(command, supplied_password):
            self.assertNotIn(secret.decode(), command)
            self.assertNotIn("--password-file", command)
            self.assertNotIn("--password", command)
            self.assertLess(command.index("--account"), command.index("--create"))
            self.assertEqual(supplied_password, secret)
            return OWNER
        with patch.object(ping, "hidden_password_command", side_effect=execute):
            self.assertEqual(ping.Signer("exitpulse", secret).cast("send", "--create", "0x00"), OWNER)

    @unittest.skipUnless(shutil.which("cast") and hasattr(os, "fork"), "Requires Cast and a POSIX terminal")
    def test_real_cast_decrypts_disposable_encrypted_keystore_without_password_file(self):
        secret = bytearray(b"exitpulse-disposable-test-password")
        with tempfile.TemporaryDirectory() as folder:
            # Path and account arguments ensure Cast writes only an encrypted test keystore.
            output = ping.hidden_password_command(
                ["cast", "wallet", "new", folder, "fixture", "--color", "never"],
                secret, max_prompts=2, timeout=20,
            )
            addresses = re.findall(r"0x[0-9a-fA-F]{40}(?![0-9a-fA-F])", output)
            self.assertTrue(addresses, "Cast did not report the disposable public address")
            path = Path(folder) / "fixture"
            self.assertTrue(path.is_file())
            self.assertIn("crypto", json.loads(path.read_text()))
            signer = ping.Signer("fixture", secret, keystore_path=path)
            actual = signer.cast("wallet", "address", "--color", "never")
            self.assertTrue(ping.same(actual, addresses[-1]), "Disposable keystore address recovery failed")
            self.assertNotIn(secret.decode(), actual)
            signature = signer.cast("wallet", "sign", "ExitPulse disposable credential regression", "--color", "never")
            self.assertRegex(signature, r"^0x[0-9a-fA-F]{130}$")
            verified = ping.public_cast("wallet", "verify", "--address", actual, "ExitPulse disposable credential regression", signature)
            self.assertIn("validation succeeded", verified.lower())
            with self.assertRaises(RuntimeError) as failed:
                ping.Signer("fixture", bytearray(b"deliberately-wrong-password"), keystore_path=path).cast("wallet", "address", "--color", "never")
            self.assertNotIn("deliberately-wrong-password", str(failed.exception))

    def test_wrong_emitter_nonce_or_challenge_cannot_verify(self):
        with patch.object(ping, "topic", return_value="0xsignature"):
            log = {"address": OWNER, "topics": ["0xsignature", "0x01", CHALLENGE]}
            self.assertEqual(ping.find_event({"logs": [log]}, OWNER, "event", 1, CHALLENGE), log)
            for emitter, nonce, challenge in [("0x" + "11" * 20, 1, CHALLENGE), (OWNER, 2, CHALLENGE), (OWNER, 1, "0x" + "cd" * 32)]:
                with self.assertRaisesRegex(RuntimeError, "not found"):
                    ping.find_event({"logs": [log]}, emitter, "event", nonce, challenge)

    def test_unknown_broadcast_outcome_is_never_retried(self):
        runner = object.__new__(ping.Runner)
        runner.manifest = {"pendingOperation": {"stage": "source", "nonce": "7", "transactionHash": None}}
        with self.assertRaisesRegex(RuntimeError, "unknown outcome"):
            runner.recover_pending()

    def test_receipt_from_another_sender_cannot_be_recorded(self):
        runner = object.__new__(ping.Runner)
        runner.owner = OWNER
        with self.assertRaisesRegex(RuntimeError, "Receipt sender"):
            runner.apply_receipt("source", {"from": "0x" + "11" * 20})

    def test_saved_receipt_is_reused_without_signing(self):
        runner = object.__new__(ping.Runner)
        tx = "0x" + "11" * 32
        runner.manifest = {"evidence": {"sourceDeploymentTx": tx}}
        expected = {"transactionHash": tx}
        class Client:
            def receipt(self, value):
                self_hash = value
                if self_hash != tx:
                    raise AssertionError("Unexpected hash")
                return expected
        runner.clients = {"base": Client()}
        self.assertIs(runner.transaction("source", None, "0x00", creation_tx=True), expected)

    def test_resuming_sent_ping_only_observes_and_never_refunds_or_resends(self):
        runner = object.__new__(ping.Runner)
        tx = "0x" + "34" * 32
        runner.manifest = {"evidence": {"sourcePingTx": tx}}
        receipt = {"transactionHash": tx}
        runner.clients = {"base": type("Client", (), {"receipt": lambda self, value: receipt})()}
        with patch.object(runner, "recover_pending"), patch.object(runner, "wiring"), patch.object(runner, "watch") as watch, patch.object(runner, "fund") as fund, patch.object(runner, "transaction") as send:
            runner.run()
            watch.assert_called_once_with(receipt)
            fund.assert_not_called()
            send.assert_not_called()

    def test_atomic_manifest_round_trip(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "manifest.json"
            ping.atomic_json(path, self.manifest())
            self.assertEqual(json.loads(path.read_text()), self.manifest())
            self.assertFalse(path.with_name("manifest.json.tmp").exists())

if __name__ == "__main__":
    unittest.main()
