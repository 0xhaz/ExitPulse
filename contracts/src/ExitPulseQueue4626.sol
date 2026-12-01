// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;
import {IERC4626} from "@openzeppelin/contracts/interfaces/IERC4626.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {CohortMath} from "./libraries/CohortMath.sol";
import {ExitPulseEvents} from "./libraries/ExitPulseEvents.sol";
import {IExitLiquiditySignal} from "./interfaces/IExitSettlementTarget.sol";

contract ExitPulseQueue4626 is ReentrancyGuard, ExitPulseEvents {
    using SafeERC20 for IERC20;

    struct Cohort {
        uint256 totalShares;
        uint256 divisor;
        uint256 quantum;
        uint256 commonFilled;
        uint256 proceeds;
        uint256 paid;
        uint64 openedAt;
        uint8 policyId;
        bool isSealed;
        address[] members;
    }
    IERC4626 public immutable underlyingVault;
    IERC20 public immutable asset;
    address public immutable guardian;
    uint8 public immutable shareDecimals;
    uint8 public immutable assetDecimals;
    uint256 public immutable requestLot;
    uint256 public immutable maxSharesPerCallback;
    address public executor;
    IExitLiquiditySignal public signal;
    uint256 public queueSequence;
    uint256 public trackedEscrowShares;
    uint256 public reservedAssets;
    uint256 public lastEpoch;
    uint256 public openEpoch;
    bool public requestsPaused;
    bool public settlementPaused;
    bool public claimsPaused;
    mapping(uint8 => uint256) public minAssetPerShareRay;
    mapping(uint256 => Cohort) private cohorts;
    mapping(uint256 => mapping(address => uint256)) public requestedShares;
    mapping(uint256 => mapping(address => uint256)) public paidAssets;
    mapping(uint256 => mapping(address => uint256)) public finalDustBonus;
    mapping(address => mapping(address => bool)) public isOperator;
    uint256[] private active;
    event ExitRequested(uint256 indexed epoch, address indexed controller, address indexed sender, uint256 shares);
    event CohortSealed(uint256 indexed epoch, uint256 shares, uint256 divisor);
    event CohortFulfilled(
        uint256 indexed epoch,
        bytes32 indexed commandId,
        uint256 filledShares,
        uint256 receivedAssets,
        uint256 cumulativeFilledShares,
        uint256 cumulativeProceeds
    );
    event AssetsClaimed(uint256 indexed epoch, address indexed controller, address indexed receiver, uint256 assets);
    event OperatorSet(address indexed controller, address indexed operator, bool approved);
    event PauseChanged(uint8 indexed action, bool paused);
    error Unauthorized();
    error InvalidRequest();
    error QueueCapacity();
    error PolicyMismatch();
    error NotMature();
    error ReceiptMismatch();

    constructor(IERC4626 source_, uint256 floorRay_, uint256 maxShares_) {
        underlyingVault = source_;
        asset = IERC20(source_.asset());
        guardian = msg.sender;
        uint8 d = IERC20Metadata(address(source_)).decimals();
        require(d >= 6 && d <= 18 && maxShares_ >= 1e6 && floorRay_ > 0, "Invalid configuration");
        shareDecimals = d;
        assetDecimals = IERC20Metadata(source_.asset()).decimals();
        requestLot = 10 ** d;
        maxSharesPerCallback = maxShares_;
        minAssetPerShareRay[0] = floorRay_;
    }

    function configure(address executor_, IExitLiquiditySignal signal_) external {
        if (msg.sender != guardian) revert Unauthorized();
        require(
            executor == address(0) && executor_ != address(0) && address(signal_) != address(0), "Configuration frozen"
        );
        executor = executor_;
        signal = signal_;
    }

    function activeEpochs() external view returns (uint256[] memory) {
        return active;
    }

    function cohort(uint256 epoch) external view returns (Cohort memory) {
        return cohorts[epoch];
    }

    function headEpoch() public view returns (uint256) {
        for (uint256 i; i < active.length; ++i) {
            Cohort storage c = cohorts[active[i]];
            if (c.totalShares != c.quantum * c.commonFilled) return active[i];
        }
        return 0;
    }

    function fulfilledShares(uint256 epoch, address controller) public view returns (uint256) {
        Cohort storage c = cohorts[epoch];
        return c.divisor == 0 ? 0 : (requestedShares[epoch][controller] / c.divisor) * c.commonFilled;
    }

    function pendingShares(uint256 epoch, address controller) external view returns (uint256) {
        return requestedShares[epoch][controller] - fulfilledShares(epoch, controller);
    }

    function claimableAssets(uint256 epoch, address controller) public view returns (uint256) {
        Cohort storage c = cohorts[epoch];
        if (c.divisor == 0) return 0;
        return Math.mulDiv(c.proceeds, requestedShares[epoch][controller] / c.divisor, c.quantum)
            + finalDustBonus[epoch][controller] - paidAssets[epoch][controller];
    }

    function requestExit(uint256 shares, address controller, uint8 policyId)
        external
        nonReentrant
        returns (uint256 epoch)
    {
        if (
            executor == address(0) || requestsPaused || controller == address(0) || shares == 0
                || shares % requestLot != 0 || shares > 1_000_000 * requestLot || minAssetPerShareRay[policyId] == 0
        ) revert InvalidRequest();
        if (openEpoch != 0 && block.timestamp >= cohorts[openEpoch].openedAt + 5) _seal(openEpoch);
        epoch = openEpoch;
        if (epoch == 0) {
            if (active.length == 8) revert QueueCapacity();
            epoch = ++lastEpoch;
            openEpoch = epoch;
            active.push(epoch);
            cohorts[epoch].openedAt = uint64(block.timestamp);
            cohorts[epoch].policyId = policyId;
        }
        Cohort storage c = cohorts[epoch];
        if (c.policyId != policyId) revert PolicyMismatch();
        if (c.totalShares + shares > 1_000_000 * requestLot) revert QueueCapacity();
        if (requestedShares[epoch][controller] == 0) {
            if (c.members.length == 8) revert QueueCapacity();
            c.members.push(controller);
        }
        uint256 beforeShares = underlyingVault.balanceOf(address(this));
        IERC20(address(underlyingVault)).safeTransferFrom(msg.sender, address(this), shares);
        if (underlyingVault.balanceOf(address(this)) - beforeShares != shares) revert ReceiptMismatch();
        requestedShares[epoch][controller] += shares;
        c.totalShares += shares;
        trackedEscrowShares += shares;
        emit ExitRequested(epoch, controller, msg.sender, shares);
        if (c.members.length == 8 || c.totalShares == 1_000_000 * requestLot) _seal(epoch);
        _publish();
        signal.publishSnapshot();
    }

    function sealIfMature(uint256 epoch) external {
        Cohort storage c = cohorts[epoch];
        if (c.totalShares == 0 || c.isSealed || block.timestamp < c.openedAt + 5) revert NotMature();
        _seal(epoch);
        _publish();
    }

    function _seal(uint256 epoch) private {
        Cohort storage c = cohorts[epoch];
        uint256 g;
        for (uint256 i; i < c.members.length; ++i) {
            g = CohortMath.gcd(g, requestedShares[epoch][c.members[i]]);
            for (uint256 j = i; j > 0 && c.members[j] < c.members[j - 1]; --j) {
                (c.members[j], c.members[j - 1]) = (c.members[j - 1], c.members[j]);
            }
        }
        c.divisor = g;
        c.quantum = c.totalShares / g;
        c.isSealed = true;
        openEpoch = 0;
        emit CohortSealed(epoch, c.totalShares, g);
    }

    function settleHead(bytes32 id, uint256 epoch, uint256 maxShares)
        external
        nonReentrant
        returns (uint8 result, uint256 fill, uint256 received)
    {
        if (msg.sender != executor) revert Unauthorized();
        if (epoch == 0 || headEpoch() != epoch || !cohorts[epoch].isSealed) return (1, 0, 0);
        if (settlementPaused) return (4, 0, 0);
        Cohort storage c = cohorts[epoch];
        uint256 capacity = Math.min(underlyingVault.maxRedeem(address(this)), trackedEscrowShares);
        if (capacity == 0) return (2, 0, 0);
        capacity = Math.min(
            Math.min(capacity, maxShares), Math.min(maxSharesPerCallback, c.totalShares - c.quantum * c.commonFilled)
        );
        fill = capacity / c.quantum * c.quantum;
        if (fill == 0) return (3, 0, 0);
        uint256 minimum = Math.mulDiv(fill, minAssetPerShareRay[c.policyId], 1e27, Math.Rounding.Ceil);
        if (underlyingVault.previewRedeem(fill) < minimum) return (5, 0, 0);
        received = _redeem(fill, minimum);
        c.commonFilled += fill / c.quantum;
        c.proceeds += received;
        trackedEscrowShares -= fill;
        reservedAssets += received;
        if (c.commonFilled == c.divisor) _allocateFinalDust(epoch);
        emit CohortFulfilled(epoch, id, fill, received, c.quantum * c.commonFilled, c.proceeds);
        return (0, fill, received);
    }

    function _redeem(uint256 fill, uint256 minimum) private returns (uint256 received) {
        uint256 beforeAssets = asset.balanceOf(address(this));
        uint256 beforeShares = underlyingVault.balanceOf(address(this));
        uint256 reported = underlyingVault.redeem(fill, address(this), address(this));
        received = asset.balanceOf(address(this)) - beforeAssets;
        if (
            beforeShares - underlyingVault.balanceOf(address(this)) != fill || received != reported
                || received < minimum
        ) revert ReceiptMismatch();
    }

    function _allocateFinalDust(uint256 epoch) private {
        Cohort storage c = cohorts[epoch];
        uint256 allocated;
        for (uint256 i; i < c.members.length; ++i) {
            allocated += Math.mulDiv(c.proceeds, requestedShares[epoch][c.members[i]] / c.divisor, c.quantum);
        }
        uint256 dust = c.proceeds - allocated;
        for (uint256 i; i < dust; ++i) {
            finalDustBonus[epoch][c.members[i]] = 1;
        }
    }

    function setOperator(address operator, bool approved) external returns (bool) {
        require(operator != address(0), "Zero operator");
        isOperator[msg.sender][operator] = approved;
        emit OperatorSet(msg.sender, operator, approved);
        return true;
    }

    function claimAssets(uint256 epoch, uint256 amount, address receiver) external nonReentrant returns (uint256) {
        return _claim(epoch, amount, receiver, msg.sender);
    }

    function claimAssetsFor(uint256 epoch, uint256 amount, address receiver, address controller)
        external
        nonReentrant
        returns (uint256)
    {
        if (msg.sender != controller && !isOperator[controller][msg.sender]) revert Unauthorized();
        return _claim(epoch, amount, receiver, controller);
    }

    function _claim(uint256 epoch, uint256 amount, address receiver, address controller) private returns (uint256) {
        if (claimsPaused || receiver == address(0) || amount == 0 || amount > claimableAssets(epoch, controller)) {
            revert InvalidRequest();
        }
        paidAssets[epoch][controller] += amount;
        cohorts[epoch].paid += amount;
        reservedAssets -= amount;
        Cohort storage c = cohorts[epoch];
        if (c.commonFilled == c.divisor && c.paid == c.proceeds) {
            for (uint256 i; i < active.length; ++i) {
                if (active[i] == epoch) {
                    for (uint256 j = i; j + 1 < active.length; ++j) {
                        active[j] = active[j + 1];
                    }
                    active.pop();
                    break;
                }
            }
        }
        asset.safeTransfer(receiver, amount);
        emit AssetsClaimed(epoch, controller, receiver, amount);
        _publish();
        return amount;
    }

    function setPause(uint8 action, bool value) external {
        if (msg.sender != guardian) revert Unauthorized();
        require(action <= 2, "Invalid action");
        if (action == 0) requestsPaused = value;
        else if (action == 1) settlementPaused = value;
        else claimsPaused = value;
        emit PauseChanged(action, value);
        _publish();
    }

    function publishQueueSnapshot() external {
        _publish();
    }

    function _publish() private {
        uint256 head = headEpoch();
        Cohort storage c = cohorts[head];
        emit QueueSnapshotV2(
            address(this),
            address(asset),
            ++queueSequence,
            head,
            c.totalShares - c.quantum * c.commonFilled,
            c.quantum,
            c.isSealed,
            settlementPaused,
            trackedEscrowShares,
            uint64(block.timestamp),
            2
        );
    }
}
