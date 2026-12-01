import copy
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
import deploy_legacy as legacy
import legacy_tx as tx
import legacy_evidence as evidence

OWNER = "0x54812efcB8633224EdC32a268A7D580E0aBfB9Ae"
H = "0x" + "11" * 32
OTHER = "0x" + "22" * 20

class LegacyRunnerTests(unittest.TestCase):
    def runner(self):
        r = object.__new__(legacy.LegacyRunner)
        r.owner = OWNER
        r.manifest = dict(base={}, lasna={}, stages={}, controls={})
        r.full_demo = True
        r.signer = None
        return r

    def test_reserve_math_is_ceiled_and_keeps_operator_gas_separate(self):
        fees = dict(base=dict(extraGas=80000, coefficient=1100), lasna=dict(extraGas=100000, coefficient=1000))
        targets = legacy.reserve_targets(dict(base=12000000, lasna=200000000000), fees, 1000000)
        self.assertEqual(targets, dict(base=1425600000000000, lasna=28 * 10**18))
        self.assertEqual(legacy.ceil_div(1001, 1000), 2)

    def test_distinct_guardian_rejected_before_any_rpc_or_signing(self):
        with tempfile.TemporaryDirectory() as folder, self.assertRaisesRegex(RuntimeError, "require deployer and guardian"):
            legacy.LegacyRunner(Path(folder) / "state.json", settings=dict(deployerAddress=OWNER, guardianAddress=OTHER, keystoreAccount="fixture"))

    def test_local_mode_cannot_point_to_public_network(self):
        clients = {name: Mock(url="https://sepolia.base.org") for name in ["base", "lasna"]}
        with tempfile.TemporaryDirectory() as folder, self.assertRaisesRegex(RuntimeError, "loopback"):
            legacy.LegacyRunner(Path(folder) / "state.json", settings=dict(deployerAddress=OWNER, guardianAddress=OWNER, keystoreAccount="fixture"), clients=clients, environment="local")

    def test_unknown_pending_outcome_cannot_be_retried(self):
        r = self.runner()
        r.manifest["pendingOperation"] = dict(stage="repay25", chainId=84532, transactionHash=None)
        with self.assertRaisesRegex(RuntimeError, "unknown outcome"):
            r.recover_pending()

    def test_mainnet_rpc_is_rejected_before_policy_reads(self):
        r = self.runner()
        r.clients = dict(base=Mock(call=Mock(return_value=hex(8453))))
        with patch.object(r, "policy_checks") as policy, self.assertRaisesRegex(RuntimeError, "Wrong testnet"):
            r.preflight()
        policy.assert_not_called()

    def test_compiled_runtime_allows_only_declared_immutable_changes(self):
        compiled = dict(deployedBytecode=dict(object="0x0102000005", immutableReferences={"id": [dict(start=2, length=2)]}))
        with patch.object(tx, "artifact", return_value=compiled):
            self.assertTrue(tx.matches_runtime("fixture", "0x0102aabb05"))
            self.assertFalse(tx.matches_runtime("fixture", "0x0102aabb06"))
            self.assertFalse(tx.matches_runtime("fixture", "0x0102aabb"))

    def test_confirmed_stage_is_reused_without_a_signer(self):
        r = self.runner()
        r.manifest["stages"]["repay25"] = dict(status="confirmed", transactionHash=H, intent={})
        receipt = dict(transactionHash=H)
        r.clients = dict(base=Mock(receipt=Mock(return_value=receipt)))
        with patch.object(r, "check_receipt") as check:
            self.assertIs(r.transaction("repay25", OTHER, "0x"), receipt)
            check.assert_called_once()

    def test_recorded_faucet_credit_is_only_observed(self):
        r = self.runner()
        r.manifest["stages"]["faucet"] = dict(status="confirmed")
        r.plan = dict(plannedBaseFaucetTransferWei="0", requiredWalletBalancesWei=dict(lasna="100"))
        r.clients = dict(lasna=Mock(call=Mock(return_value="0x64")))
        with patch.object(r, "transaction") as send:
            r.fund_testnet(timeout=1)
            send.assert_not_called()

    def test_incomplete_run_cannot_export_or_verify(self):
        r = self.runner()
        with patch.object(r, "recover_pending"), patch.object(r, "export") as export:
            with self.assertRaisesRegex(RuntimeError, "incomplete stages"):
                r.verify_completed()
            export.assert_not_called()
        r.manifest["status"] = "in_progress"
        with self.assertRaisesRegex(RuntimeError, "Incomplete"):
            r.export()

    def test_receipt_rejects_sender_nonce_recipient_value_chain_gas_and_input(self):
        r = self.runner()
        receipt = dict(status="0x1", **{"from": OWNER}, blockNumber="0x1", blockHash=H, transactionHash=H)
        transaction = dict(**{"from": OWNER}, nonce="0x3", to=OTHER, value="0x4", input="0xab", chainId=hex(84532), gas="0x64", gasPrice="0x2")
        intent = dict(nonce="3", to=OTHER, valueWei="4", dataHash=H, chainId=84532, gasLimit="100", gasPriceCapWei="2")
        client = Mock()
        r.clients = dict(base=client)
        mutations = [("from", OTHER), ("nonce", "0x4"), ("to", None), ("value", "0x5"), ("chainId", "0x2105"), ("gas", "0x65"), ("gasPrice", "0x3")]
        with patch.object(tx, "public_cast", return_value=H):
            client.call.side_effect = lambda method, params: dict(hash=H) if method == "eth_getBlockByNumber" else transaction
            r.check_receipt("repay25", intent, receipt)
            for key, wrong in mutations:
                changed = dict(transaction, **{key: wrong})
                client.call.side_effect = lambda method, params: dict(hash=H) if method == "eth_getBlockByNumber" else changed
                with self.subTest(key=key), self.assertRaises(RuntimeError):
                    r.check_receipt("repay25", intent, receipt)
        with patch.object(tx, "public_cast", return_value="0x" + "33" * 32):
            client.call.side_effect = lambda method, params: dict(hash=H) if method == "eth_getBlockByNumber" else transaction
            with self.assertRaisesRegex(RuntimeError, "input differs"):
                r.check_receipt("repay25", intent, receipt)

    def test_orphan_receipt_is_rejected(self):
        r = self.runner()
        r.clients = dict(base=Mock(call=Mock(return_value=dict(hash=H))))
        receipt = dict(status="0x1", **{"from": OWNER}, blockNumber="0x1", blockHash="0x" + "33" * 32)
        with self.assertRaisesRegex(RuntimeError, "canonical"):
            r.check_receipt("repay25", {}, receipt)

    def test_journal_is_redecoded_against_current_receipts(self):
        r = self.runner()
        log = dict(transactionHash=H, logIndex="0x0", data="0x12")
        r.events = {H: dict(chain="base", log=log)}
        r.clients = dict(base=Mock(receipt=Mock(return_value=dict(logs=[dict(log, data="0x13")]))))
        with self.assertRaisesRegex(RuntimeError, "canonical identity"):
            r.recheck_observations()

    def test_log_scan_respects_public_rpc_limit_and_keeps_every_boundary(self):
        r = self.runner()
        r.manifest["base"] = dict(target=OWNER, signalAdapter=OTHER, executor=OWNER)
        r.manifest["lasna"] = dict(engine=OTHER)
        r.cursors = dict(base=100, lasna=100)
        ranges = {name: [] for name in ["base", "lasna"]}
        def call(chain, method, params):
            if method == "eth_blockNumber": return hex(520)
            self.assertEqual(method, "eth_getLogs")
            query = params[0]
            start, end = int(query["fromBlock"], 16), int(query["toBlock"], 16)
            self.assertLessEqual(end - start + 1, 200, "Public Base RPC returns HTTP 413 above this bound")
            ranges[chain].append((start, end))
            return []
        r.clients = {name: Mock(call=Mock(side_effect=lambda method, params, name=name: call(name, method, params))) for name in ranges}
        r.scan()
        self.assertEqual(ranges["base"], [(100, 299), (300, 499), (500, 520)])
        self.assertEqual(ranges["lasna"], ranges["base"])
        self.assertEqual(r.cursors, dict(base=521, lasna=521))

    def test_failed_log_page_keeps_cursor_for_resume(self):
        r = self.runner()
        r.manifest["base"] = dict(target=OWNER, signalAdapter=OTHER, executor=OWNER)
        r.cursors = dict(base=100)
        def call(method, params):
            if method == "eth_blockNumber": return hex(520)
            raise RuntimeError("RPC temporarily unavailable")
        r.clients = dict(base=Mock(call=Mock(side_effect=call)))
        with self.assertRaisesRegex(RuntimeError, "temporarily unavailable"): r.scan()
        self.assertEqual(r.cursors["base"], 100)

class EvidenceTests(unittest.TestCase):
    def test_strict_abi_units(self):
        self.assertEqual(evidence.words("0x" + "0" * 63 + "1", 1), [1])
        for value in ["0x1", "0x" + "g" * 64]:
            with self.assertRaises(RuntimeError):
                evidence.words(value, 1)
        with self.assertRaises(RuntimeError): evidence.boolean(2)
        with self.assertRaises(RuntimeError): evidence.narrow(256, 8)
        with self.assertRaises(RuntimeError): evidence.address_topic("0x" + "11" * 32)

    def facts(self):
        def event(identity, name, args):
            return dict(identity=identity, event=name, args=args, log=dict(blockNumber="0x1", logIndex="0x0"))
        return [
            event("q", "QueueSnapshotV2", dict(seq="1", headEpoch="1", isSealed=True, settlementPaused=False, quantumShares="1000000", pendingShares="100000000")),
            event("l", "LiquiditySnapshotV2", dict(seq="2", sourcePaused=False, maxExecutableShares="25000000")),
            event("d", "CallbackDispatched", dict(commandId=H, epoch="1", queueLogId="q", liquidityLogId="l", queueSeq="1", liquiditySeq="2", maxShares="1000000000")),
            event("f", "CohortFulfilled", dict(commandId=H, epoch="1", filledShares="25000000", receivedAssets="25000000")),
            event("r", "CommandResultV2", dict(commandId=H, epoch="1", result="0", filledShares="25000000", receivedAssets="25000000", queueSeqAfter="2", liquiditySeqAfter="3")),
        ]

    def test_exact_facts_ack_and_fill_correlate_once(self):
        events = self.facts()
        self.assertEqual(len(evidence.correlate(events + events, 1)), 1)
        self.assertEqual(evidence.correlate(events[:-1], 1), [])
        events[2]["args"]["queueLogId"] = "missing"
        self.assertEqual(evidence.correlate(events, 1), [])

    def test_wrong_sequences_limits_acks_and_multiple_fills_reject(self):
        for index, key, value in [(0, "seq", "999"), (0, "isSealed", False), (1, "sourcePaused", True), (3, "filledShares", "26000000"), (4, "result", "1"), (4, "receivedAssets", "1"), (4, "queueSeqAfter", "1"), (4, "liquiditySeqAfter", "2")]:
            events = self.facts()
            events[index]["args"][key] = value
            with self.subTest(key=key), self.assertRaises(RuntimeError): evidence.correlate(events, 1)
        events = self.facts()
        fill = copy.deepcopy(events[3]); fill["identity"] = "another"
        with self.assertRaisesRegex(RuntimeError, "Multiple economic"):
            evidence.correlate(events + [fill], 1)

    def test_wrong_emitter_is_ignored_before_decoding(self):
        manifest = dict(base=dict(target=OWNER))
        with patch.object(evidence, "topic", return_value=H):
            self.assertIsNone(evidence.decode_event(manifest, "base", dict(address=OTHER, topics=[H])))

if __name__ == "__main__": unittest.main()
