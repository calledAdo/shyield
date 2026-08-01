// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {
    Nox,
    ebool,
    euint256,
    externalEbool,
    externalEuint256
} from "@iexec-nox/nox-protocol-contracts/contracts/sdk/Nox.sol";

import {IAavePool, IAaveOracle} from "./interfaces/IAaveV3.sol";

/**
 * @title ShieldedCreditPool
 * @notice Confidential, collateral-backed credit routed through an unmodified Aave v3 market.
 *
 * A pool is permanently permissionless or managed. Permissionless pools use the public
 * Aave-derived collateral cap; managed pools additionally apply an encrypted revolving mandate.
 * Each fixed-time epoch accepts one uniform encrypted action shape and reveals only its net
 * movement when the deadline passes. There is no participation gate or per-epoch borrow ceiling.
 *
 * Accepted borrow proceeds remain pending until the epoch is settled against Aave and the user's
 * position is finalized. Private policy failures select encrypted zero rather than reverting. A
 * In managed pools, missing or revoked mandates are encrypted zero limits, so denied draws keep
 * the same action shape. Invalid public lifecycle state still reverts because that fact is already
 * observable.
 *
 * Participation can add ambiguity, but the contract does not promise k-anonymity. With a single
 * participant, the revealed epoch net may be attributable to that participant. Collateral and
 * participation addresses are public; individual requested values, mandates, debt, pending
 * balances, and claim-transfer weights remain encrypted.
 */
contract ShieldedCreditPool is AccessControl, EIP712 {
    using SafeERC20 for IERC20;

    bytes32 public constant RISK_MANAGER_ROLE = keccak256("RISK_MANAGER_ROLE");

    /// @dev EIP-712 struct hash for a relayed claim request.
    bytes32 private constant CLAIM_TYPEHASH =
        keccak256("Claim(address owner,uint256 nonce,uint256 deadline)");

    uint256 private constant RAY = 1e27;
    uint256 private constant BPS = 10_000;
    uint256 private constant MAX_SCALED_PRINCIPAL = type(uint256).max / RAY;
    uint256 private constant VARIABLE_RATE_MODE = 2;
    uint256 private constant MAX_AUDITORS = 10;

    IAavePool public immutable aavePool;
    IAaveOracle public immutable aaveOracle;

    IERC20 public immutable collateralAsset;
    IERC20 public immutable borrowAsset;

    uint8 private immutable _collateralDecimals;
    uint8 private immutable _borrowDecimals;

    uint256 public immutable maxLtvBps;
    uint256 public immutable liquidationLtvBps;
    uint256 public immutable liquidationBonusBps;

    uint256 public immutable epochZero;
    uint256 public immutable epochDuration;
    uint256 public immutable settlementTimeout;
    uint256 public immutable privacyFeeBps;
    uint256 public immutable withdrawalApprovalLifetime;
    bool public immutable managedPool;
    address private immutable _bootstrapViewer;

    /**
     * @dev RAY-scaled collateral. Real collateral = scaledCollateral * supplyIndex / RAY.
     *
     * Storing the PRINCIPAL here instead would silently confiscate yield. Collateral is supplied
     * to Aave, which hands back rebasing aTokens: the pool's aToken balance grows with supply
     * interest while a fixed principal figure does not, and the difference accrues to the contract
     * where it belongs to nobody and cannot be withdrawn. Scaling by the supply index is the same
     * trick already used for debt, and it makes yield accrue to the depositor automatically with
     * no distribution machinery, no checkpoints and no keeper.
     *
     * Depositors therefore retain the Aave supply yield earned by their posted collateral.
     */
    mapping(address => uint256) private _scaledCollateral;

    /// @dev RAY-scaled encrypted debt. Real debt = scaledDebt * borrowIndex / RAY.
    mapping(address => euint256) private _scaledDebt;
    mapping(address => euint256) private _claimable;

    /// @dev The encrypted underwritten maximum debt for each borrower.
    mapping(address => euint256) private _creditLimit;

    /**
     * @notice Whether a borrower has an active credit line.
     * @dev This public marker distinguishes an absent or revoked relationship from an active
     * encrypted zero mandate for UI and audit purposes. It is not an action gate: a false marker
     * pairs with a zero limit so borrowing is denied while repayment remains available.
     */
    mapping(address => bool) public isUnderwritten;

    /// @notice Auditors granted decryption rights on mandates issued while they are listed.
    address[] private _auditors;

    struct Epoch {
        bool active;
        bool closed;
        bool settled;
        bool canceled;
        uint256 participants;
        uint256 totalWeight;
        uint256 settlementIndex;
        euint256 grossBorrow;
        euint256 repayPrincipal;
        euint256 feePool;
        euint256 positiveNet;
        euint256 negativeNet;
        euint256 rewardPool;
        uint256 rewardScale;
    }

    struct PendingAction {
        bool exists;
        bool finalized;
        euint256 borrowProceeds;
        euint256 borrowGross;
        euint256 repayPrincipal;
        euint256 repayCost;
    }

    struct WithdrawalRequest {
        ebool approval;
        uint256 amount;
        uint256 version;
        uint256 capAtRequest;
        uint256 expiresAt;
    }

    struct HealthRecord {
        ebool flag;
        euint256 disclosedScaledDebt;
        uint256 version;
        uint256 liquidationCap;
    }

    mapping(uint256 => Epoch) private _epochs;
    mapping(uint256 => mapping(address => bool)) public hasParticipated;
    mapping(uint256 => mapping(address => uint256)) public participantWeight;
    mapping(uint256 => mapping(address => PendingAction)) private _pendingActions;
    mapping(address => euint256) private _reservedBorrow;
    mapping(address => euint256) private _reservedRepay;
    mapping(address => uint256) public pendingPositions;
    mapping(address => uint256) public positionVersion;
    mapping(uint256 => mapping(address => bool)) public rewardClaimed;
    euint256 private _bootstrapBalance;

    mapping(address => WithdrawalRequest) private _withdrawals;

    /// @notice Replay protection for relayed claim signatures.
    mapping(address => uint256) public claimNonces;

    mapping(euint256 => address) private _claimRequests;
    mapping(address => HealthRecord) private _healthRecords;

    event CollateralDeposited(address indexed user, uint256 amount);
    event CollateralWithdrawn(address indexed user, uint256 amount);
    event CreditLimitSet(address indexed borrower, address indexed riskManager, euint256 handle);
    event CreditLimitRevoked(address indexed borrower, address indexed riskManager);
    event AuditorAdded(address indexed auditor);
    event AuditorRemoved(address indexed auditor);
    event ActionSubmitted(address indexed user, uint256 indexed epoch);
    event EpochClosed(
        uint256 indexed epoch,
        euint256 positiveNet,
        euint256 negativeNet,
        uint256 participants
    );
    event EpochSettled(uint256 indexed epoch, uint256 positiveNet, uint256 negativeNet);
    event EpochCanceledAfterTimeout(uint256 indexed epoch);
    event PositionFinalized(address indexed user, uint256 indexed epoch);
    event CanceledPositionFinalized(address indexed user, uint256 indexed epoch);
    event BootstrapFunded(address indexed funder, uint256 amount);
    event PrivateBalanceFunded(address indexed funder, address indexed beneficiary, uint256 amount);
    event EpochRewardClaimed(address indexed user, uint256 indexed epoch);
    /// @dev Carries no debt figure — only the one bit saying whether the exit keeps you solvent.
    event WithdrawalRequested(address indexed user, uint256 amount, ebool approval);
    /// @dev Deliberately carries NO amount: the weight of a claim-transfer edge is the secret.
    event ClaimTransferred(address indexed from, address indexed to);
    event ClaimRequested(address indexed user, euint256 handle);
    event ClaimFinalized(address indexed user, uint256 amount);
    /// @dev Carries no amount: the whole point is that nothing about the size is observable.
    event HealthCheckRequested(address indexed user, ebool flag);
    event DebtDisclosed(address indexed user, euint256 handle);
    event Liquidated(address indexed user, address indexed liquidator, uint256 debtRepaid, uint256 collateralSeized);

    error EpochNotActive(uint256 epoch);
    error EpochStillOpen(uint256 epoch);
    error EpochNotClosed(uint256 epoch);
    error EpochNotSettled(uint256 epoch);
    error EpochAlreadyClosed(uint256 epoch);
    error EpochAlreadySettled(uint256 epoch);
    error EpochCanceled(uint256 epoch);
    error EpochNotCanceled(uint256 epoch);
    error SettlementTimeoutPending(uint256 epoch, uint256 availableAt);
    error InvalidEpochNet(uint256 positiveNet, uint256 negativeNet);
    error InexactAaveRepayment(uint256 expected, uint256 actual);
    error InvalidAaveIndex(uint256 index);
    error PendingPositionExists(address user);
    error PendingPositionNotFound(address user, uint256 epoch);
    error RewardAlreadyClaimed(address user, uint256 epoch);
    error NoRewardWeight(address user, uint256 epoch);
    error NoWithdrawalApproval(address user);
    error WithdrawalWouldUndercollateralise(address user);
    error StaleWithdrawalApproval();
    error WithdrawalApprovalExpired();
    error WithdrawalRiskIncreased();
    error UnknownClaimRequest(euint256 handle);
    error InsufficientClaimLiquidity();
    error ZeroAmount();
    error NoHealthCheck(address user);
    error PositionHealthy(address user);
    error NoDebtDisclosure(address user);
    error StalePositionProof();
    error PositionRiskImproved();
    error TooManyAuditors();
    error AuditorNotFound(address auditor);
    error InvalidRecipient();
    error ClaimSignatureExpired(uint256 deadline);
    error InvalidClaimSignature();
    error InvalidAddress();
    error InvalidConfiguration();
    error UnmanagedPool();

    modifier onlyManagedPool() {
        if (!managedPool) revert UnmanagedPool();
        _;
    }

    constructor(
        IAavePool aavePool_,
        IAaveOracle aaveOracle_,
        IERC20 collateralAsset_,
        IERC20 borrowAsset_,
        uint8 collateralDecimals_,
        uint8 borrowDecimals_,
        uint256 maxLtvBps_,
        uint256 liquidationLtvBps_,
        uint256 liquidationBonusBps_,
        address riskManager_,
        uint256 epochDuration_,
        uint256 settlementTimeout_,
        uint256 privacyFeeBps_,
        uint256 withdrawalApprovalLifetime_
    ) EIP712("ShieldedCreditPool", "1") {
        if (
            address(aavePool_) == address(0) || address(aaveOracle_) == address(0)
                || address(collateralAsset_) == address(0) || address(borrowAsset_) == address(0)
                || address(collateralAsset_) == address(borrowAsset_)
        ) revert InvalidAddress();
        if (
            epochDuration_ == 0 || settlementTimeout_ == 0 || withdrawalApprovalLifetime_ == 0
                || maxLtvBps_ >= liquidationLtvBps_ || liquidationLtvBps_ > BPS
                || liquidationBonusBps_ > BPS || privacyFeeBps_ > BPS
                || collateralDecimals_ > 18 || borrowDecimals_ > 18
                || IERC20Metadata(address(collateralAsset_)).decimals() != collateralDecimals_
                || IERC20Metadata(address(borrowAsset_)).decimals() != borrowDecimals_
        ) revert InvalidConfiguration();

        aavePool = aavePool_;
        aaveOracle = aaveOracle_;
        collateralAsset = collateralAsset_;
        borrowAsset = borrowAsset_;
        _collateralDecimals = collateralDecimals_;
        _borrowDecimals = borrowDecimals_;
        maxLtvBps = maxLtvBps_;
        liquidationLtvBps = liquidationLtvBps_;
        liquidationBonusBps = liquidationBonusBps_;
        epochZero = block.timestamp;
        epochDuration = epochDuration_;
        settlementTimeout = settlementTimeout_;
        privacyFeeBps = privacyFeeBps_;
        withdrawalApprovalLifetime = withdrawalApprovalLifetime_;
        managedPool = riskManager_ != address(0);
        _bootstrapViewer = riskManager_;

        _grantRole(DEFAULT_ADMIN_ROLE, msg.sender);
        if (managedPool) {
            _grantRole(RISK_MANAGER_ROLE, riskManager_);
        }
    }

    // ---------------------------------------------------------------------
    // Underwriting — the risk manager's surface
    // ---------------------------------------------------------------------

    /**
     * @notice Underwrite a borrower with an encrypted maximum debt limit.
     * @dev Only the risk manager may call this, and — because `fromExternal` binds the input
     * proof to `msg.sender` — only the account that *encrypted* the value can submit it. That
     * is the separation of duties: a borrower cannot mint their own credit line even if they
     * can guess the handle.
     *
     * The limit is a revolving cap on TOTAL outstanding debt, not a per-draw amount: repayment
     * frees the line again, because `submitAction` compares it against projected total debt.
     *
     * An encrypted zero mandate also lets a depositor participate without borrowing. Its private
     * mandate remains the hard stop even when it holds collateral.
     */
    function setCreditLimit(externalEuint256 limitHandle, bytes calldata inputProof, address borrower)
        external
        onlyManagedPool
        onlyRole(RISK_MANAGER_ROLE)
        returns (euint256 limit)
    {
        limit = Nox.fromExternal(limitHandle, inputProof);

        Nox.allowThis(limit);
        Nox.addViewer(limit, msg.sender); // the risk manager can re-inspect their own terms
        Nox.addViewer(limit, borrower); // the borrower can always read their own mandate
        uint256 auditorCount = _auditors.length;
        for (uint256 i; i < auditorCount; ++i) {
            Nox.addViewer(limit, _auditors[i]);
        }

        _creditLimit[borrower] = limit;
        isUnderwritten[borrower] = true;
        emit CreditLimitSet(borrower, msg.sender, limit);
    }

    /// @notice Withdraw a borrower's credit line, blocking further draws immediately.
    /// @dev Does not force repayment — the mandate is a draw-time control, not a solvency one.
    function revokeCreditLimit(address borrower)
        external
        onlyManagedPool
        onlyRole(RISK_MANAGER_ROLE)
    {
        euint256 zero = _persistentZero();
        _creditLimit[borrower] = zero;
        Nox.allow(zero, msg.sender);
        Nox.allow(zero, borrower);
        isUnderwritten[borrower] = false;
        emit CreditLimitRevoked(borrower, msg.sender);
    }

    /**
     * @notice Add an auditor, who may decrypt mandates issued from now on.
     * @dev Nox has no `removeViewer`: viewer grants are permanent per handle. An auditor added
     * here therefore retains decryption rights over every mandate issued during their tenure,
     * forever. To cut off future visibility, remove them AND re-issue the mandate via
     * `setCreditLimit` — rotation produces a fresh handle they were never granted.
     */
    function addAuditor(address auditor) external onlyManagedPool onlyRole(RISK_MANAGER_ROLE) {
        if (_auditors.length >= MAX_AUDITORS) revert TooManyAuditors();
        _auditors.push(auditor);
        emit AuditorAdded(auditor);
    }

    /// @notice Remove an auditor from future mandate issuance. See {addAuditor} on permanence.
    function removeAuditor(address auditor) external onlyManagedPool onlyRole(RISK_MANAGER_ROLE) {
        uint256 count = _auditors.length;
        for (uint256 i; i < count; ++i) {
            if (_auditors[i] == auditor) {
                _auditors[i] = _auditors[count - 1];
                _auditors.pop();
                emit AuditorRemoved(auditor);
                return;
            }
        }
        revert AuditorNotFound(auditor);
    }

    function auditors() external view returns (address[] memory) {
        return _auditors;
    }

    /// @notice Encrypted mandate handle. Decryptable only by borrower, risk manager, auditors.
    function creditLimitHandle(address borrower) external view returns (euint256) {
        return _creditLimit[borrower];
    }

    function fundBootstrap(uint256 amount) external {
        if (amount == 0) revert ZeroAmount();
        borrowAsset.safeTransferFrom(msg.sender, address(this), amount);
        if (euint256.unwrap(_bootstrapBalance) == bytes32(0)) {
            _bootstrapBalance = _persistentZero();
        }
        _bootstrapBalance = Nox.add(_bootstrapBalance, Nox.toEuint256(amount));
        Nox.allowThis(_bootstrapBalance);
        if (_bootstrapViewer != address(0)) {
            Nox.allow(_bootstrapBalance, _bootstrapViewer);
        }
        emit BootstrapFunded(msg.sender, amount);
    }

    /**
     * @notice Fund a user's confidential balance with public USDC.
     * @dev The funding edge and amount are public. Spending from the resulting balance remains an
     * encrypted epoch action, so Aave debt and per-user debt always move by the same aggregate.
     */
    function fundPrivateBalance(address beneficiary, uint256 amount) external {
        if (beneficiary == address(0)) revert InvalidRecipient();
        if (amount == 0) revert ZeroAmount();

        borrowAsset.safeTransferFrom(msg.sender, address(this), amount);
        _ensureUserEncryptedState(beneficiary);
        _claimable[beneficiary] = Nox.add(_claimable[beneficiary], Nox.toEuint256(amount));
        _allowUser(_claimable[beneficiary], beneficiary);
        emit PrivateBalanceFunded(msg.sender, beneficiary, amount);
    }

    // ---------------------------------------------------------------------
    // Collateral
    // ---------------------------------------------------------------------

    function depositCollateral(uint256 amount) external {
        if (amount == 0) revert ZeroAmount();

        collateralAsset.safeTransferFrom(msg.sender, address(this), amount);
        collateralAsset.forceApprove(address(aavePool), amount);
        aavePool.supply(address(collateralAsset), amount, address(this), 0);

        _scaledCollateral[msg.sender] += (amount * RAY) / _supplyIndex();
        unchecked {
            ++positionVersion[msg.sender];
        }
        emit CollateralDeposited(msg.sender, amount);
    }

    /**
     * @notice Ask whether withdrawing `amount` would leave the position solvent.
     *
     * @dev MINIMUM-DISCLOSURE EXIT. The naive version of this decrypts the borrower's debt and
     * compares it in the open, which publishes the entire position — permanently, and at exactly
     * the moment the borrower is most exposed. But the contract never needs the debt, only the
     * comparison, so the TEE answers with a single bit and the debt stays encrypted.
     *
     * Self-service only, deliberately. Repeated calls at different amounts would bracket the debt
     * by binary search, so the ability to run that search must belong to nobody but the position's
     * own owner — against themselves, which is their business.
     */
    function requestWithdrawal(uint256 amount) external returns (ebool approval) {
        if (amount == 0) revert ZeroAmount();
        if (pendingPositions[msg.sender] != 0) revert PendingPositionExists(msg.sender);

        uint256 remaining = collateralOf(msg.sender) - amount; // reverts if over-withdrawing
        uint256 cap = _maxBorrowFor(remaining);
        (ebool debtOk, euint256 debt) = _currentDebtWithStatus(msg.sender);
        debt = Nox.select(debtOk, debt, Nox.toEuint256(type(uint256).max));
        approval = Nox.le(debt, Nox.toEuint256(cap));

        Nox.allowThis(approval);
        Nox.allowPublicDecryption(approval);
        _withdrawals[msg.sender] = WithdrawalRequest({
            approval: approval,
            amount: amount,
            version: positionVersion[msg.sender],
            capAtRequest: cap,
            expiresAt: block.timestamp + withdrawalApprovalLifetime
        });

        emit WithdrawalRequested(msg.sender, amount, approval);
    }

    /// @notice Complete a withdrawal approved by {requestWithdrawal}, proving only the one bit.
    function withdrawCollateral(bytes calldata approvalProof) external {
        if (pendingPositions[msg.sender] != 0) revert PendingPositionExists(msg.sender);
        WithdrawalRequest memory request = _withdrawals[msg.sender];
        ebool approval = request.approval;
        if (ebool.unwrap(approval) == bytes32(0)) revert NoWithdrawalApproval(msg.sender);
        if (request.version != positionVersion[msg.sender]) revert StaleWithdrawalApproval();
        if (block.timestamp > request.expiresAt) revert WithdrawalApprovalExpired();

        uint256 held = collateralOf(msg.sender);
        if (request.amount > held) revert WithdrawalRiskIncreased();
        uint256 currentCap = _maxBorrowFor(held - request.amount);
        if (currentCap < request.capAtRequest) revert WithdrawalRiskIncreased();

        delete _withdrawals[msg.sender];

        if (!Nox.publicDecrypt(approval, approvalProof)) {
            revert WithdrawalWouldUndercollateralise(msg.sender);
        }

        uint256 index = _supplyIndex();
        if (index < RAY) revert InvalidAaveIndex(index);
        uint256 numerator = request.amount * RAY;
        uint256 scaledToBurn = numerator / index;
        if (numerator % index != 0) ++scaledToBurn;
        if (scaledToBurn >= _scaledCollateral[msg.sender]) {
            _scaledCollateral[msg.sender] = 0;
        } else {
            _scaledCollateral[msg.sender] -= scaledToBurn;
        }
        unchecked {
            ++positionVersion[msg.sender];
        }
        aavePool.withdraw(address(collateralAsset), request.amount, msg.sender);
        emit CollateralWithdrawn(msg.sender, request.amount);
    }

    /// @notice The amount a pending {requestWithdrawal} would release, and its approval handle.
    function pendingWithdrawal(address user)
        external
        view
        returns (WithdrawalRequest memory)
    {
        return _withdrawals[user];
    }

    // ---------------------------------------------------------------------
    // Confidential borrowing under a private mandate
    // ---------------------------------------------------------------------

    /**
     * @notice Submit one encrypted action into the current fixed-time epoch.
     * @dev Both directions use the same proof-bound input and public event shape. An absent or
     * revoked mandate is an encrypted zero limit: borrowing silently contributes zero, while a
     * user with existing debt may still repay and any depositor may submit participation traffic.
     */
    function submitAction(
        externalEuint256 amountHandle,
        bytes calldata amountProof,
        externalEbool directionHandle,
        bytes calldata directionProof
    ) external {
        euint256 amount = Nox.fromExternal(amountHandle, amountProof);
        ebool isRepayment = Nox.fromExternal(directionHandle, directionProof);
        uint256 epoch = currentEpoch();
        Epoch storage item = _epochs[epoch];
        if (item.closed) revert EpochAlreadyClosed(epoch);
        if (item.settled) revert EpochAlreadySettled(epoch);
        if (item.canceled) revert EpochCanceled(epoch);

        _ensureUserEncryptedState(msg.sender);
        (ebool currentDebtOk, euint256 currentDebt) =
            _currentDebtWithStatus(msg.sender);
        if (!item.active) {
            item.active = true;
            _initializeEpochHandles(item);
        }

        if (!hasParticipated[epoch][msg.sender]) {
            hasParticipated[epoch][msg.sender] = true;
            uint256 weight = collateralOf(msg.sender) * (epochEndsAt(epoch) - block.timestamp);
            participantWeight[epoch][msg.sender] = weight;
            item.totalWeight += weight;
            unchecked {
                ++item.participants;
            }
        }

        PendingAction storage pending = _pendingActions[epoch][msg.sender];
        if (!pending.exists) {
            pending.exists = true;
            _initializePendingHandles(pending, msg.sender);
            unchecked {
                ++pendingPositions[msg.sender];
            }
        }
        unchecked {
            ++positionVersion[msg.sender];
        }

        euint256 zero = Nox.toEuint256(0);
        euint256 requestedBorrow = Nox.select(isRepayment, zero, amount);

        (ebool feeMulOk, euint256 feeNumerator) =
            Nox.safeMul(requestedBorrow, Nox.toEuint256(privacyFeeBps));
        feeNumerator = Nox.select(feeMulOk, feeNumerator, zero);
        euint256 candidateFee = Nox.div(feeNumerator, Nox.toEuint256(BPS));
        (ebool grossOk, euint256 candidateGross) = Nox.safeAdd(requestedBorrow, candidateFee);
        candidateGross = Nox.select(grossOk, candidateGross, zero);

        (ebool liabilityOk, euint256 existingLiability) =
            Nox.safeAdd(currentDebt, _reservedBorrow[msg.sender]);
        (ebool projectedOk, euint256 projected) = Nox.safeAdd(existingLiability, candidateGross);

        euint256 publicCap = Nox.toEuint256(_maxBorrowFor(collateralOf(msg.sender)));
        euint256 effectiveCap = publicCap;
        if (managedPool) {
            euint256 mandate = _creditLimit[msg.sender];
            effectiveCap = Nox.select(Nox.lt(mandate, publicCap), mandate, publicCap);
        }
        ebool withinLimit = Nox.le(projected, effectiveCap);
        // Settlement converts principal to RAY-scaled debt. This numerical bound is far above any
        // realizable token balance; it prevents a valid encrypted uint256 from overflowing that
        // later representation and is not a product-level borrow ceiling.
        ebool representable =
            Nox.le(projected, Nox.toEuint256(MAX_SCALED_PRINCIPAL));

        euint256 proceeds = Nox.select(withinLimit, requestedBorrow, zero);
        euint256 borrowFee = Nox.select(withinLimit, candidateFee, zero);
        euint256 gross = Nox.select(withinLimit, candidateGross, zero);
        proceeds = Nox.select(representable, proceeds, zero);
        borrowFee = Nox.select(representable, borrowFee, zero);
        gross = Nox.select(representable, gross, zero);
        proceeds = Nox.select(currentDebtOk, proceeds, zero);
        borrowFee = Nox.select(currentDebtOk, borrowFee, zero);
        gross = Nox.select(currentDebtOk, gross, zero);
        proceeds = _selectIfSafe(proceeds, zero, feeMulOk, grossOk, liabilityOk, projectedOk);
        borrowFee = _selectIfSafe(borrowFee, zero, feeMulOk, grossOk, liabilityOk, projectedOk);
        gross = _selectIfSafe(gross, zero, feeMulOk, grossOk, liabilityOk, projectedOk);

        (ebool epochGrossOk,) = Nox.safeAdd(item.grossBorrow, gross);
        proceeds = Nox.select(epochGrossOk, proceeds, zero);
        borrowFee = Nox.select(epochGrossOk, borrowFee, zero);
        gross = Nox.select(epochGrossOk, gross, zero);

        pending.borrowProceeds = Nox.add(pending.borrowProceeds, proceeds);
        pending.borrowGross = Nox.add(pending.borrowGross, gross);
        _allowUser(pending.borrowProceeds, msg.sender);
        _allowUser(pending.borrowGross, msg.sender);

        _reservedBorrow[msg.sender] = Nox.add(_reservedBorrow[msg.sender], gross);
        _allowUser(_reservedBorrow[msg.sender], msg.sender);

        item.grossBorrow = Nox.add(item.grossBorrow, gross);
        item.feePool = Nox.add(item.feePool, borrowFee);
        Nox.allowThis(item.grossBorrow);
        Nox.allowThis(item.feePool);

        _reservePrivateRepayment(
            item,
            pending,
            msg.sender,
            amount,
            isRepayment,
            currentDebtOk,
            currentDebt,
            zero
        );

        emit ActionSubmitted(msg.sender, epoch);
    }

    function currentEpoch() public view returns (uint256) {
        return (block.timestamp - epochZero) / epochDuration;
    }

    function epochEndsAt(uint256 epoch) public view returns (uint256) {
        return epochZero + (epoch + 1) * epochDuration;
    }

    function closeEpoch(uint256 epoch) external {
        Epoch storage item = _epochs[epoch];
        if (!item.active) revert EpochNotActive(epoch);
        if (item.closed) revert EpochAlreadyClosed(epoch);
        if (item.settled) revert EpochAlreadySettled(epoch);
        if (item.canceled) revert EpochCanceled(epoch);
        if (block.timestamp < epochEndsAt(epoch)) revert EpochStillOpen(epoch);

        (, item.positiveNet) = Nox.safeSub(item.grossBorrow, item.repayPrincipal);
        (, item.negativeNet) = Nox.safeSub(item.repayPrincipal, item.grossBorrow);
        Nox.allowThis(item.positiveNet);
        Nox.allowThis(item.negativeNet);
        Nox.allowPublicDecryption(item.positiveNet);
        Nox.allowPublicDecryption(item.negativeNet);
        item.closed = true;

        emit EpochClosed(epoch, item.positiveNet, item.negativeNet, item.participants);
    }

    function epochStatus(uint256 epoch)
        external
        view
        returns (bool closed, bool settled, bool canceled, uint256 participants)
    {
        Epoch storage item = _epochs[epoch];
        return (item.closed, item.settled, item.canceled, item.participants);
    }

    function epochNetHandles(uint256 epoch)
        external
        view
        returns (euint256 positiveNet, euint256 negativeNet)
    {
        Epoch storage item = _epochs[epoch];
        return (item.positiveNet, item.negativeNet);
    }

    function settleEpoch(
        uint256 epoch,
        bytes calldata positiveProof,
        bytes calldata negativeProof
    ) external {
        Epoch storage item = _epochs[epoch];
        if (!item.closed) revert EpochNotClosed(epoch);
        if (item.settled) revert EpochAlreadySettled(epoch);
        if (item.canceled) revert EpochCanceled(epoch);

        uint256 positiveNet = Nox.publicDecrypt(item.positiveNet, positiveProof);
        uint256 negativeNet = Nox.publicDecrypt(item.negativeNet, negativeProof);
        if (positiveNet != 0 && negativeNet != 0) {
            revert InvalidEpochNet(positiveNet, negativeNet);
        }

        if (positiveNet != 0) {
            aavePool.borrow(
                address(borrowAsset), positiveNet, VARIABLE_RATE_MODE, 0, address(this)
            );
        } else if (negativeNet != 0) {
            borrowAsset.forceApprove(address(aavePool), negativeNet);
            uint256 pulled = aavePool.repay(
                address(borrowAsset), negativeNet, VARIABLE_RATE_MODE, address(this)
            );
            borrowAsset.forceApprove(address(aavePool), 0);
            if (pulled != negativeNet) {
                revert InexactAaveRepayment(negativeNet, pulled);
            }
        }

        uint256 index =
            aavePool.getReserveNormalizedVariableDebt(address(borrowAsset));
        if (index < RAY) revert InvalidAaveIndex(index);

        euint256 matchAmount = _encryptedMin(item.feePool, _bootstrapBalance);
        (, _bootstrapBalance) = Nox.safeSub(_bootstrapBalance, matchAmount);
        (, item.rewardPool) = Nox.safeAdd(item.feePool, matchAmount);
        Nox.allowThis(_bootstrapBalance);
        if (_bootstrapViewer != address(0)) {
            Nox.allow(_bootstrapBalance, _bootstrapViewer);
        }
        Nox.allowThis(item.rewardPool);
        item.rewardScale = _rewardScale(item.totalWeight);

        item.settlementIndex = index;
        item.settled = true;
        emit EpochSettled(epoch, positiveNet, negativeNet);
    }

    function claimEpochReward(uint256 epoch) external returns (euint256 share) {
        Epoch storage item = _epochs[epoch];
        if (!item.settled) revert EpochNotSettled(epoch);
        if (rewardClaimed[epoch][msg.sender]) {
            revert RewardAlreadyClaimed(msg.sender, epoch);
        }
        uint256 weight = participantWeight[epoch][msg.sender];
        if (weight == 0 || item.totalWeight == 0) {
            revert NoRewardWeight(msg.sender, epoch);
        }
        rewardClaimed[epoch][msg.sender] = true;

        uint256 scale = item.rewardScale;
        uint256 scaledWeight = weight / scale;
        uint256 scaledTotal = item.totalWeight / scale;
        (, euint256 numerator) =
            Nox.safeMul(item.rewardPool, Nox.toEuint256(scaledWeight));
        share = Nox.div(numerator, Nox.toEuint256(scaledTotal));
        (, _claimable[msg.sender]) = Nox.safeAdd(_claimable[msg.sender], share);
        _allowUser(_claimable[msg.sender], msg.sender);
        emit EpochRewardClaimed(msg.sender, epoch);
    }

    function finalizeEpochPosition(uint256 epoch, address user) external {
        Epoch storage item = _epochs[epoch];
        if (!item.settled) revert EpochNotSettled(epoch);

        PendingAction storage pending = _pendingActions[epoch][user];
        if (!pending.exists || pending.finalized) {
            revert PendingPositionNotFound(user, epoch);
        }

        euint256 ray = Nox.toEuint256(RAY);
        euint256 index = Nox.toEuint256(item.settlementIndex);
        euint256 borrowScaled =
            Nox.div(Nox.mul(pending.borrowGross, ray), index);
        euint256 zero = Nox.toEuint256(0);
        euint256 one = Nox.toEuint256(1);
        (, euint256 principalMinusOne) =
            Nox.safeSub(pending.repayPrincipal, one);
        euint256 repayScaled = Nox.add(
            Nox.div(Nox.mul(principalMinusOne, ray), index), one
        );
        repayScaled = Nox.select(
            Nox.eq(pending.repayPrincipal, zero), zero, repayScaled
        );

        (, euint256 debtWithBorrow) = Nox.safeAdd(_scaledDebt[user], borrowScaled);
        (, euint256 nextDebt) = Nox.safeSub(debtWithBorrow, repayScaled);
        (, euint256 nextClaimable) =
            Nox.safeAdd(_claimable[user], pending.borrowProceeds);
        (, euint256 nextReservedBorrow) =
            Nox.safeSub(_reservedBorrow[user], pending.borrowGross);
        (, euint256 nextReservedRepay) =
            Nox.safeSub(_reservedRepay[user], pending.repayPrincipal);

        _scaledDebt[user] = nextDebt;
        _claimable[user] = nextClaimable;
        _reservedBorrow[user] = nextReservedBorrow;
        _reservedRepay[user] = nextReservedRepay;
        _allowUser(nextDebt, user);
        _allowUser(nextClaimable, user);
        _allowUser(nextReservedBorrow, user);
        _allowUser(nextReservedRepay, user);

        _clearPending(pending, user);
        --pendingPositions[user];
        unchecked {
            ++positionVersion[user];
        }
        emit PositionFinalized(user, epoch);
    }

    function cancelEpoch(uint256 epoch) external {
        Epoch storage item = _epochs[epoch];
        if (!item.active) revert EpochNotActive(epoch);
        if (item.settled) revert EpochAlreadySettled(epoch);
        if (item.canceled) revert EpochCanceled(epoch);

        uint256 availableAt = epochEndsAt(epoch) + settlementTimeout;
        if (block.timestamp < availableAt) {
            revert SettlementTimeoutPending(epoch, availableAt);
        }
        item.canceled = true;
        emit EpochCanceledAfterTimeout(epoch);
    }

    function finalizeCanceledPosition(uint256 epoch, address user) external {
        if (!_epochs[epoch].canceled) revert EpochNotCanceled(epoch);
        PendingAction storage pending = _pendingActions[epoch][user];
        if (!pending.exists || pending.finalized) {
            revert PendingPositionNotFound(user, epoch);
        }

        (, euint256 nextClaimable) =
            Nox.safeAdd(_claimable[user], pending.repayCost);
        (, euint256 nextReservedBorrow) =
            Nox.safeSub(_reservedBorrow[user], pending.borrowGross);
        (, euint256 nextReservedRepay) =
            Nox.safeSub(_reservedRepay[user], pending.repayPrincipal);

        _claimable[user] = nextClaimable;
        _reservedBorrow[user] = nextReservedBorrow;
        _reservedRepay[user] = nextReservedRepay;
        _allowUser(nextClaimable, user);
        _allowUser(nextReservedBorrow, user);
        _allowUser(nextReservedRepay, user);

        _clearPending(pending, user);
        --pendingPositions[user];
        unchecked {
            ++positionVersion[user];
        }
        emit CanceledPositionFinalized(user, epoch);
    }

    // ---------------------------------------------------------------------
    // Claiming — unlinkable payout
    // ---------------------------------------------------------------------

    /**
     * @notice Move an encrypted portion of your claimable balance to another address.
     *
     * @dev THE UNLINKABILITY PRIMITIVE. A plaintext payout of an exact amount to the address that
     * borrowed would re-identify every borrower one transaction after the aggregate was revealed.
     * This breaks that link without any zero-knowledge machinery, by using what Nox is already
     * good at.
     *
     * `Nox.transfer` is atomic and confidential: the amount is never revealed, and its documented
     * failure mode leaves BOTH balances untouched (unlike `safeSub`, which resolves to zero). So
     * an over-sized transfer is a true silent no-op — it cannot destroy value, and it cannot be
     * distinguished from a successful one.
     *
     * What an observer learns is the EDGE (from, to) and nothing else. Crucially the edge is not
     * evidence that value moved: a zero-value transfer is free and identical, so a borrower can
     * fan out to ten addresses with nine zeros among them. Chain the transfers and the anonymity
     * set is the whole reachable subgraph.
     *
     * Splitting is also how a payout is decorrelated by SIZE. Rather than one address receiving a
     * conspicuous 26.999843, several receive round numbers at times of the holder's choosing.
     *
     * NOTE ON LIABILITY: this transfers the CLAIM, never the DEBT. The borrower remains liable
     * for what they drew, so a claim behaves like a bearer instrument issued against their line.
     * That is the correct shape for a credit desk, and it means fanning out costs the pool no
     * solvency risk whatsoever.
     */
    function transferClaimable(address to, externalEuint256 amountHandle, bytes calldata inputProof)
        external
    {
        if (to == address(0) || to == msg.sender) revert InvalidRecipient();

        euint256 amount = Nox.fromExternal(amountHandle, inputProof);
        (, euint256 newFrom, euint256 newTo) =
            Nox.transfer(_claimable[msg.sender], _claimable[to], amount);

        _claimable[msg.sender] = newFrom;
        _claimable[to] = newTo;

        Nox.allowThis(newFrom);
        Nox.allow(newFrom, msg.sender);
        Nox.allowThis(newTo);
        // Only the recipient may read the recipient's balance — the sender does not get a viewer
        // grant here, so a fan-out cannot be unwound by the party that created it.
        Nox.allow(newTo, to);

        emit ClaimTransferred(msg.sender, to);
    }

    /**
     * @notice Request withdrawal of the full confidential claimable balance.
     * @dev The returned handle is the ONLY way to finalise. This function resets the slot to a
     * fresh encrypted zero, so reading `claimableHandle()` afterwards yields the wrong value —
     * take the handle from the `ClaimRequested` event.
     */
    function requestClaim() external returns (euint256 handle) {
        return _requestClaim(msg.sender);
    }

    /**
     * @notice Request a claim on behalf of `owner`, authorised by their EIP-712 signature.
     *
     * @dev THE GAS-ORIGIN FIX, and the reason {transferClaimable} actually buys anything. A fresh
     * recipient that has to send its own transaction needs ETH, and funding it from the borrower's
     * wallet restores exactly the link the transfer just broke — this is the failure mode that
     * undoes most mixing schemes in practice.
     *
     * Here the recipient only ever SIGNS. Anyone may relay, and {finalizeClaim} is already
     * permissionless and pays the recorded owner, so a recipient can go from zero balance to
     * holding USDC without ever having sent a transaction or held a wei of ETH.
     *
     * The signature commits to `owner`, so a relayer cannot redirect the payout, and front-running
     * it is pointless: submitting it early merely performs the claim the owner already authorised.
     * `claimNonces` prevents replay.
     */
    function requestClaimFor(address owner, uint256 deadline, bytes calldata signature)
        external
        returns (euint256 handle)
    {
        if (block.timestamp > deadline) revert ClaimSignatureExpired(deadline);

        bytes32 structHash =
            keccak256(abi.encode(CLAIM_TYPEHASH, owner, claimNonces[owner], deadline));
        address signer = ECDSA.recover(_hashTypedDataV4(structHash), signature);
        if (signer != owner) revert InvalidClaimSignature();

        unchecked {
            ++claimNonces[owner];
        }
        return _requestClaim(owner);
    }

    function _requestClaim(address owner) internal returns (euint256 handle) {
        handle = _claimable[owner];
        _claimable[owner] = _persistentZero();

        Nox.allowPublicDecryption(handle);
        _claimRequests[handle] = owner;
        emit ClaimRequested(owner, handle);
    }

    /// @notice Finalise a pending claim. Permissionless: pays the recorded owner, not the caller.
    function finalizeClaim(euint256 handle, bytes calldata amountProof) external {
        address user = _claimRequests[handle];
        if (user == address(0)) revert UnknownClaimRequest(handle);
        uint256 amount = Nox.publicDecrypt(handle, amountProof);
        if (borrowAsset.balanceOf(address(this)) < amount) {
            revert InsufficientClaimLiquidity();
        }
        _claimRequests[handle] = address(0);
        borrowAsset.safeTransfer(user, amount);
        emit ClaimFinalized(user, amount);
    }

    // ---------------------------------------------------------------------
    // Minimum-disclosure solvency
    // ---------------------------------------------------------------------

    /// @notice Ask whether a borrower is solvent, revealing exactly one bit.
    /// @dev Keyed to the PUBLIC cap, not the mandate: since mandate <= publicCap, a position
    /// inside its mandate is necessarily inside the protocol limit. Mandates cannot affect
    /// solvency, only tighten access, so liquidation never needs to consult one.
    function requestHealthCheck(address user) external returns (ebool flag) {
        if (pendingPositions[user] != 0) revert PendingPositionExists(user);
        uint256 cap = _maxBorrowAt(collateralOf(user), liquidationLtvBps);
        (ebool debtOk, euint256 debt) = _currentDebtWithStatus(user);
        debt = Nox.select(debtOk, debt, Nox.toEuint256(type(uint256).max));
        flag = Nox.le(debt, Nox.toEuint256(cap));

        Nox.allowThis(flag);
        Nox.allowPublicDecryption(flag);
        _healthRecords[user] = HealthRecord({
            flag: flag,
            disclosedScaledDebt: euint256.wrap(bytes32(0)),
            version: positionVersion[user],
            liquidationCap: cap
        });

        emit HealthCheckRequested(user, flag);
    }

    function discloseDistressedDebt(address user, bytes calldata flagProof)
        external
        returns (euint256 handle)
    {
        if (pendingPositions[user] != 0) revert PendingPositionExists(user);
        HealthRecord storage record = _healthRecords[user];
        ebool flag = record.flag;
        if (ebool.unwrap(flag) == bytes32(0)) revert NoHealthCheck(user);
        if (record.version != positionVersion[user]) revert StalePositionProof();
        uint256 currentCap = _maxBorrowAt(collateralOf(user), liquidationLtvBps);
        if (currentCap > record.liquidationCap) revert PositionRiskImproved();
        if (Nox.publicDecrypt(flag, flagProof)) revert PositionHealthy(user);

        handle = _scaledDebt[user];
        Nox.allowThis(handle);
        Nox.allowPublicDecryption(handle);
        record.disclosedScaledDebt = handle;
        emit DebtDisclosed(user, handle);
    }

    function liquidate(address user, bytes calldata flagProof, bytes calldata debtProof) external {
        if (pendingPositions[user] != 0) revert PendingPositionExists(user);
        HealthRecord storage record = _healthRecords[user];
        ebool flag = record.flag;
        if (ebool.unwrap(flag) == bytes32(0)) revert NoHealthCheck(user);
        if (record.version != positionVersion[user]) revert StalePositionProof();
        uint256 currentCap = _maxBorrowAt(collateralOf(user), liquidationLtvBps);
        if (currentCap > record.liquidationCap) revert PositionRiskImproved();
        if (Nox.publicDecrypt(flag, flagProof)) revert PositionHealthy(user);

        euint256 disclosed = record.disclosedScaledDebt;
        if (euint256.unwrap(disclosed) == bytes32(0)) revert NoDebtDisclosure(user);
        uint256 scaledDebt = Nox.publicDecrypt(disclosed, debtProof);
        uint256 borrowIndex =
            aavePool.getReserveNormalizedVariableDebt(address(borrowAsset));
        if (borrowIndex < RAY) revert InvalidAaveIndex(borrowIndex);
        uint256 debt = (scaledDebt * borrowIndex) / RAY;
        if (debt == 0) revert ZeroAmount();

        uint256 seized = _collateralValueOf(debt);
        seized = (seized * (BPS + liquidationBonusBps)) / BPS;
        uint256 available = collateralOf(user);
        if (seized > available) seized = available;

        uint256 supplyIndex = _supplyIndex();
        if (supplyIndex < RAY) revert InvalidAaveIndex(supplyIndex);
        uint256 numerator = seized * RAY;
        uint256 scaledToBurn = numerator / supplyIndex;
        if (numerator % supplyIndex != 0) ++scaledToBurn;
        if (scaledToBurn >= _scaledCollateral[user]) {
            _scaledCollateral[user] = 0;
        } else {
            _scaledCollateral[user] -= scaledToBurn;
        }
        _scaledDebt[user] = _persistentZero();
        Nox.allow(_scaledDebt[user], user);
        delete _healthRecords[user];
        unchecked {
            ++positionVersion[user];
        }

        borrowAsset.safeTransferFrom(msg.sender, address(this), debt);
        borrowAsset.forceApprove(address(aavePool), debt);
        uint256 pulled =
            aavePool.repay(address(borrowAsset), debt, VARIABLE_RATE_MODE, address(this));
        borrowAsset.forceApprove(address(aavePool), 0);
        if (pulled != debt) revert InexactAaveRepayment(debt, pulled);
        aavePool.withdraw(address(collateralAsset), seized, msg.sender);
        emit Liquidated(user, msg.sender, debt, seized);
    }

    // ---------------------------------------------------------------------
    // Views
    // ---------------------------------------------------------------------

    function privatePositionHandles(address user)
        external
        view
        returns (
            euint256 scaledDebt,
            euint256 claimable,
            euint256 reservedBorrow,
            euint256 reservedRepay
        )
    {
        return (
            _scaledDebt[user],
            _claimable[user],
            _reservedBorrow[user],
            _reservedRepay[user]
        );
    }

    function pendingActionHandles(uint256 epoch, address user)
        external
        view
        returns (euint256 borrowProceeds, euint256 repayPrincipal, euint256 repayCost)
    {
        PendingAction storage pending = _pendingActions[epoch][user];
        return (pending.borrowProceeds, pending.repayPrincipal, pending.repayCost);
    }

    function bootstrapBalanceHandle() external view returns (euint256) {
        return _bootstrapBalance;
    }

    /**
     * @notice Collateral currently credited to `user`, including accrued Aave supply yield.
     * @dev Grows over time even with no further deposits — the yield belongs to the depositor.
     */
    function collateralOf(address user) public view returns (uint256) {
        return (_scaledCollateral[user] * _supplyIndex()) / RAY;
    }

    /// @notice The public collateral safety cap. The private mandate can only tighten this.
    function publicBorrowCap(address user) external view returns (uint256) {
        return _maxBorrowFor(collateralOf(user));
    }

    // ---------------------------------------------------------------------
    // Internals
    // ---------------------------------------------------------------------

    function _ensureUserEncryptedState(address user) internal {
        if (euint256.unwrap(_scaledDebt[user]) == bytes32(0)) {
            _scaledDebt[user] = _persistentZero();
            Nox.allow(_scaledDebt[user], user);
        }
        if (euint256.unwrap(_claimable[user]) == bytes32(0)) {
            _claimable[user] = _persistentZero();
            Nox.allow(_claimable[user], user);
        }
        if (euint256.unwrap(_reservedBorrow[user]) == bytes32(0)) {
            _reservedBorrow[user] = _persistentZero();
            Nox.allow(_reservedBorrow[user], user);
        }
        if (euint256.unwrap(_reservedRepay[user]) == bytes32(0)) {
            _reservedRepay[user] = _persistentZero();
            Nox.allow(_reservedRepay[user], user);
        }
    }

    function _initializeEpochHandles(Epoch storage item) internal {
        euint256 zero = _persistentZero();
        item.grossBorrow = zero;
        item.repayPrincipal = zero;
        item.feePool = zero;
        item.positiveNet = zero;
        item.negativeNet = zero;
        item.rewardPool = zero;
    }

    function _initializePendingHandles(PendingAction storage pending, address user) internal {
        euint256 zero = _persistentZero();
        Nox.allow(zero, user);
        pending.borrowProceeds = zero;
        pending.borrowGross = zero;
        pending.repayPrincipal = zero;
        pending.repayCost = zero;
    }

    function _reservePrivateRepayment(
        Epoch storage item,
        PendingAction storage pending,
        address user,
        euint256 amount,
        ebool isRepayment,
        ebool currentDebtOk,
        euint256 currentDebt,
        euint256 zero
    ) internal {
        (ebool debtOk, euint256 availableDebt) =
            Nox.safeSub(currentDebt, _reservedRepay[user]);

        (ebool affordableMulOk, euint256 affordableNumerator) =
            Nox.safeMul(_claimable[user], Nox.toEuint256(BPS));
        affordableNumerator = Nox.select(affordableMulOk, affordableNumerator, zero);
        (ebool affordableRoundOk, euint256 roundedAffordableNumerator) =
            Nox.safeAdd(affordableNumerator, Nox.toEuint256(BPS - 1));
        roundedAffordableNumerator =
            Nox.select(affordableRoundOk, roundedAffordableNumerator, zero);
        euint256 affordable =
            Nox.div(roundedAffordableNumerator, Nox.toEuint256(BPS + privacyFeeBps));

        euint256 requested = Nox.select(isRepayment, amount, zero);
        euint256 principal = _encryptedMin(requested, _encryptedMin(availableDebt, affordable));
        ebool representable =
            Nox.le(principal, Nox.toEuint256(MAX_SCALED_PRINCIPAL));

        (ebool feeMulOk, euint256 feeNumerator) =
            Nox.safeMul(principal, Nox.toEuint256(privacyFeeBps));
        feeNumerator = Nox.select(feeMulOk, feeNumerator, zero);
        euint256 fee = Nox.div(feeNumerator, Nox.toEuint256(BPS));
        (ebool costOk, euint256 cost) = Nox.safeAdd(principal, fee);

        (ebool pendingPrincipalOk,) = Nox.safeAdd(pending.repayPrincipal, principal);
        (ebool pendingCostOk,) = Nox.safeAdd(pending.repayCost, cost);
        (ebool reservedOk,) = Nox.safeAdd(_reservedRepay[user], principal);
        (ebool epochPrincipalOk,) = Nox.safeAdd(item.repayPrincipal, principal);
        (ebool epochFeeOk,) = Nox.safeAdd(item.feePool, fee);

        principal = Nox.select(debtOk, principal, zero);
        principal = Nox.select(currentDebtOk, principal, zero);
        principal = Nox.select(representable, principal, zero);
        principal = Nox.select(affordableMulOk, principal, zero);
        principal = Nox.select(affordableRoundOk, principal, zero);
        principal = Nox.select(feeMulOk, principal, zero);
        principal = Nox.select(costOk, principal, zero);
        principal = Nox.select(pendingPrincipalOk, principal, zero);
        principal = Nox.select(pendingCostOk, principal, zero);
        principal = Nox.select(reservedOk, principal, zero);
        principal = Nox.select(epochPrincipalOk, principal, zero);
        principal = Nox.select(epochFeeOk, principal, zero);

        fee = Nox.select(debtOk, fee, zero);
        fee = Nox.select(currentDebtOk, fee, zero);
        fee = Nox.select(representable, fee, zero);
        fee = Nox.select(affordableMulOk, fee, zero);
        fee = Nox.select(affordableRoundOk, fee, zero);
        fee = Nox.select(feeMulOk, fee, zero);
        fee = Nox.select(costOk, fee, zero);
        fee = Nox.select(pendingPrincipalOk, fee, zero);
        fee = Nox.select(pendingCostOk, fee, zero);
        fee = Nox.select(reservedOk, fee, zero);
        fee = Nox.select(epochPrincipalOk, fee, zero);
        fee = Nox.select(epochFeeOk, fee, zero);

        cost = Nox.add(principal, fee);
        (ebool transferred, euint256 nextClaimable, euint256 nextEscrow) =
            Nox.transfer(_claimable[user], pending.repayCost, cost);
        principal = Nox.select(transferred, principal, zero);
        fee = Nox.select(transferred, fee, zero);

        _claimable[user] = nextClaimable;
        pending.repayCost = nextEscrow;
        pending.repayPrincipal = Nox.add(pending.repayPrincipal, principal);
        _reservedRepay[user] = Nox.add(_reservedRepay[user], principal);
        item.repayPrincipal = Nox.add(item.repayPrincipal, principal);
        item.feePool = Nox.add(item.feePool, fee);

        _allowUser(_claimable[user], user);
        _allowUser(pending.repayCost, user);
        _allowUser(pending.repayPrincipal, user);
        _allowUser(_reservedRepay[user], user);
        Nox.allowThis(item.repayPrincipal);
        Nox.allowThis(item.feePool);
    }

    function _encryptedMin(euint256 left, euint256 right) internal returns (euint256) {
        return Nox.select(Nox.lt(left, right), left, right);
    }

    function _rewardScale(uint256 totalWeight) internal view returns (uint256) {
        if (totalWeight == 0) return 1;
        uint256 backing = borrowAsset.balanceOf(address(this));
        if (backing == 0) return 1;
        uint256 maxWeight = type(uint256).max / backing;
        if (totalWeight <= maxWeight) return 1;
        return totalWeight / maxWeight + (totalWeight % maxWeight == 0 ? 0 : 1);
    }

    function _currentDebtWithStatus(address user)
        internal
        returns (ebool ok, euint256 debt)
    {
        uint256 index =
            aavePool.getReserveNormalizedVariableDebt(address(borrowAsset));
        euint256 product;
        (ok, product) =
            Nox.safeMul(_scaledDebt[user], Nox.toEuint256(index));
        debt = Nox.div(product, Nox.toEuint256(RAY));
    }

    function _clearPending(PendingAction storage pending, address user) internal {
        euint256 zero = _persistentZero();
        Nox.allow(zero, user);
        pending.exists = false;
        pending.finalized = true;
        pending.borrowProceeds = zero;
        pending.borrowGross = zero;
        pending.repayPrincipal = zero;
        pending.repayCost = zero;
    }

    function _selectIfSafe(
        euint256 value,
        euint256 zero,
        ebool first,
        ebool second,
        ebool third,
        ebool fourth
    ) internal returns (euint256) {
        value = Nox.select(first, value, zero);
        value = Nox.select(second, value, zero);
        value = Nox.select(third, value, zero);
        return Nox.select(fourth, value, zero);
    }

    function _allowUser(euint256 value, address user) internal {
        Nox.allowThis(value);
        Nox.allow(value, user);
    }

    function _supplyIndex() internal view returns (uint256) {
        return aavePool.getReserveNormalizedIncome(address(collateralAsset));
    }

    function _maxBorrowFor(uint256 collateralAmount) internal view returns (uint256) {
        return _maxBorrowAt(collateralAmount, maxLtvBps);
    }

    function _maxBorrowAt(uint256 collateralAmount, uint256 ltvBps) internal view returns (uint256) {
        if (collateralAmount == 0) return 0;

        uint256 collateralPrice = aaveOracle.getAssetPrice(address(collateralAsset));
        uint256 borrowPrice = aaveOracle.getAssetPrice(address(borrowAsset));

        uint256 collateralValueBase = (collateralAmount * collateralPrice) / (10 ** _collateralDecimals);
        uint256 maxDebtBase = (collateralValueBase * ltvBps) / BPS;
        return (maxDebtBase * (10 ** _borrowDecimals)) / borrowPrice;
    }

    function _collateralValueOf(uint256 borrowAmount) internal view returns (uint256) {
        uint256 collateralPrice = aaveOracle.getAssetPrice(address(collateralAsset));
        uint256 borrowPrice = aaveOracle.getAssetPrice(address(borrowAsset));

        uint256 valueBase = (borrowAmount * borrowPrice) / (10 ** _borrowDecimals);
        return (valueBase * (10 ** _collateralDecimals)) / collateralPrice;
    }

    function _persistentZero() internal returns (euint256 zero) {
        zero = Nox.toEuint256(0);
        Nox.allowThis(zero);
    }
}
