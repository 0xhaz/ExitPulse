// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {IERC4626} from "@openzeppelin/contracts/interfaces/IERC4626.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ExitPulseQueue4626} from "../ExitPulseQueue4626.sol";

interface IDemoFaucet { function mint(address receiver, uint256 amount) external; }

/// @notice Testnet fixture only: a controller whose owner is the demo driver.
contract LegacyDemoActor {
    using SafeERC20 for IERC20;
    address public immutable owner;
    IERC4626 public immutable source;
    ExitPulseQueue4626 public immutable queue;
    constructor(IERC4626 source_, ExitPulseQueue4626 queue_) {
        owner = msg.sender;
        source = source_;
        queue = queue_;
    }
    modifier onlyOwner() { require(msg.sender == owner, "Demo owner only"); _; }
    function deposit(uint256 amount) external onlyOwner {
        IERC20(source.asset()).forceApprove(address(source), amount);
        require(source.deposit(amount, address(this)) == amount, "Fixture is not one-to-one");
    }
    function request(uint256 shares) external onlyOwner returns (uint256) {
        IERC20(address(source)).forceApprove(address(queue), shares);
        return queue.requestExit(shares, address(this), 0);
    }
    function claim(uint256 epoch, uint256 amount, address receiver) external onlyOwner {
        queue.claimAssets(epoch, amount, receiver);
    }
}

/// @notice Testnet-only 60/40 scenario. Both controllers remain recoverable by
/// the one recorded owner; no second private key or unknown controller is used.
contract LegacyDemoDriver {
    address public immutable owner;
    IERC4626 public immutable source;
    ExitPulseQueue4626 public immutable queue;
    LegacyDemoActor public immutable alice;
    LegacyDemoActor public immutable bob;
    bool public seeded;
    uint256 public epoch;
    constructor(IERC4626 source_, ExitPulseQueue4626 queue_) {
        require(address(queue_.underlyingVault()) == address(source_), "Wrong fixture source");
        require(IERC20Metadata(address(source_)).decimals() == 6 && IERC20Metadata(source_.asset()).decimals() == 6, "Six-decimal fixture only");
        owner = msg.sender;
        source = source_;
        queue = queue_;
        alice = new LegacyDemoActor(source_, queue_);
        bob = new LegacyDemoActor(source_, queue_);
    }
    modifier onlyOwner() { require(msg.sender == owner, "Demo owner only"); _; }
    function seed() external onlyOwner {
        require(!seeded, "Already seeded");
        seeded = true;
        IDemoFaucet(source.asset()).mint(address(alice), 60e6);
        IDemoFaucet(source.asset()).mint(address(bob), 40e6);
        alice.deposit(60e6);
        bob.deposit(40e6);
    }
    function requestPair() external onlyOwner {
        require(seeded && epoch == 0 && queue.lastEpoch() == 0 && queue.activeEpochs().length == 0, "Demo queue is not empty or already requested");
        // One Base transaction prevents the five-second seal window splitting
        // the two controllers across cohorts during interactive signing.
        uint256 a = alice.request(60e6);
        uint256 b = bob.request(40e6);
        require(a == b, "Demo cohort mismatch");
        epoch = a;
    }
    function claimAlice(uint256 amount) external onlyOwner {
        require(epoch != 0, "No demo cohort");
        alice.claim(epoch, amount, owner);
    }
    function claimBob(uint256 amount) external onlyOwner {
        require(epoch != 0, "No demo cohort");
        bob.claim(epoch, amount, owner);
    }
}
