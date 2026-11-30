// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import { Funding, Action, ActionKind, Limits } from "../src/interfaces/Types.sol";
import { ISpoke, V4AccountData, V4Reserve } from "../src/interfaces/Protocols.sol";
import { PositionAccount } from "../src/PositionAccount.sol";
import { PositionFactory } from "../src/PositionFactory.sol";
import { MockHub, TestToken } from "./PositionAccount.t.sol";
import { PropertyVm } from "./helpers/PositionTestSupport.sol";

/// @notice Deterministic V4 venue for testing account-level margin across multiple reserves.
/// @dev Uses fixed USD prices, an 80% collateral factor, and one-to-one shares. Interest and caps are omitted.
contract MarginSpoke is ISpoke {
    struct Reserve {
        TestToken token;
        uint256 usdPrice;
        bool collateral;
    }

    MockHub private immutable hub = new MockHub();
    Reserve[] private reserves;
    mapping(address => mapping(uint256 => uint256)) public supplied;
    mapping(address => mapping(uint256 => uint256)) private debt;
    mapping(address => mapping(uint256 => bool)) private enabled;

    error UnsafePosition();

    function addReserve(
        TestToken token,
        uint256 usdPrice,
        bool collateral
    ) external {
        reserves.push(Reserve(token, usdPrice, collateral));
    }

    function getReserve(
        uint256 reserveId
    ) external view returns (V4Reserve memory data) {
        TestToken token = reserves[reserveId].token;
        data.underlying = address(token);
        data.hub = address(hub);
        data.assetId = uint16(reserveId);
        data.decimals = token.decimals();
    }

    function supply(
        uint256 reserveId,
        uint256 amount,
        address user
    ) external returns (uint256, uint256) {
        Reserve storage reserve = reserves[reserveId];
        require(reserve.collateral, "invalid supply reserve");
        require(reserve.token.transferFrom(msg.sender, address(this), amount), "supply transfer");
        supplied[user][reserveId] += amount;
        return (amount, amount);
    }

    function withdraw(
        uint256 reserveId,
        uint256 amount,
        address user
    ) external returns (uint256, uint256) {
        require(user == msg.sender, "invalid caller");
        uint256 balance = supplied[user][reserveId];
        uint256 withdrawn = amount < balance ? amount : balance;
        supplied[user][reserveId] = balance - withdrawn;
        _checkHealth(user);
        require(reserves[reserveId].token.transfer(msg.sender, withdrawn), "withdraw transfer");
        return (withdrawn, withdrawn);
    }

    function borrow(
        uint256 reserveId,
        uint256 amount,
        address user
    ) external returns (uint256, uint256) {
        Reserve storage reserve = reserves[reserveId];
        require(!reserve.collateral && user == msg.sender, "invalid borrow");
        debt[user][reserveId] += amount;
        _checkHealth(user);
        require(reserve.token.transfer(msg.sender, amount), "borrow transfer");
        return (amount, amount);
    }

    function repay(
        uint256 reserveId,
        uint256 amount,
        address user
    ) external returns (uint256, uint256) {
        uint256 owed = debt[user][reserveId];
        uint256 repaid = amount < owed ? amount : owed;
        require(reserves[reserveId].token.transferFrom(msg.sender, address(this), repaid), "repay transfer");
        debt[user][reserveId] = owed - repaid;
        return (repaid, repaid);
    }

    function setUsingAsCollateral(
        uint256 reserveId,
        bool useAsCollateral,
        address user
    ) external {
        require(reserves[reserveId].collateral && user == msg.sender, "invalid collateral");
        enabled[user][reserveId] = useAsCollateral;
        _checkHealth(user);
    }

    function updateUserRiskPremium(
        address
    ) external { }

    function updateUserDynamicConfig(
        address
    ) external { }

    function getUserTotalDebt(
        uint256 reserveId,
        address user
    ) external view returns (uint256) {
        return debt[user][reserveId];
    }

    function getUserAccountData(
        address user
    ) public view returns (V4AccountData memory data) {
        // Accumulate in 18-decimal USD before converting to the Spoke's value scales.
        uint256 collateralUsd;
        uint256 debtUsd;
        for (uint256 i; i < reserves.length; ++i) {
            Reserve storage reserve = reserves[i];
            uint256 collateralAmount = supplied[user][i];
            if (enabled[user][i] && collateralAmount != 0) {
                collateralUsd += collateralAmount * reserve.usdPrice / (10 ** reserve.token.decimals());
                ++data.activeCollateralCount;
            }
            uint256 debtAmount = debt[user][i];
            if (debtAmount != 0) {
                debtUsd += debtAmount * reserve.usdPrice / (10 ** reserve.token.decimals());
                ++data.borrowCount;
            }
        }
        data.avgCollateralFactor = collateralUsd == 0 ? 0 : 0.8e18;
        data.totalCollateralValue = collateralUsd * 1e8;
        data.totalDebtValueRay = debtUsd * 1e35;
        data.healthFactor = debtUsd == 0 ? type(uint256).max : collateralUsd * data.avgCollateralFactor / debtUsd;
    }

    function _checkHealth(
        address user
    ) private view {
        if (getUserAccountData(user).healthFactor < 1e18) revert UnsafePosition();
    }
}

/// @notice Exercises the same factory and account entry points for all three margin layouts.
contract MarginLayoutsTest {
    PropertyVm private constant vm = PropertyVm(address(uint160(uint256(keccak256("hevm cheat code")))));
    uint256 private constant WETH = 0;
    uint256 private constant WBTC = 1;
    uint256 private constant STETH = 2;
    uint256 private constant CBBTC = 3;
    uint256 private constant USDC = 4;
    uint256 private constant USDT = 5;
    uint256 private constant USDG = 6;

    PositionFactory private factory;
    MarginSpoke private spoke;
    TestToken[7] private tokens;

    function setUp() external {
        factory = new PositionFactory();
        spoke = new MarginSpoke();
        _list(WETH, "WETH", 18, 2_000e18, true, 1e18);
        _list(WBTC, "WBTC", 8, 60_000e18, true, 2_500_000);
        _list(STETH, "stETH", 18, 2_000e18, true, 1e18);
        _list(CBBTC, "cbBTC", 8, 60_000e18, true, 2_500_000);
        _list(USDC, "USDC", 6, 1e18, false, 10_000e6);
        _list(USDT, "USDT", 6, 1e18, false, 10_000e6);
        _list(USDG, "USDG", 6, 1e18, false, 10_000e6);
    }

    /// @notice WETH, WBTC, and stETH jointly back one USDC debt.
    function testCrossCollateralMarginSharesBorrowingPower() external {
        Action[] memory open = new Action[](4);
        open[0] = _action(ActionKind.SUPPLY, WETH, 1e18);
        open[1] = _action(ActionKind.SUPPLY, WBTC, 2_500_000);
        open[2] = _action(ActionKind.SUPPLY, STETH, 1e18);
        open[3] = _action(ActionKind.BORROW, USDC, 3_000e6);
        PositionAccount account = _open("cross", open);

        V4AccountData memory risk = spoke.getUserAccountData(address(account));
        require(risk.activeCollateralCount == 3 && risk.borrowCount == 1, "three collateral reserves, one debt");
        require(risk.totalCollateralValue == 5_500e26 && risk.totalDebtValueRay == 3_000e53, "combined values");
        require(risk.healthFactor == _ratio(4_400, 3_000), "shared health factor");
        require(tokens[USDC].balanceOf(address(this)) == 3_000e6, "USDC paid to owner");

        // Removing WBTC takes the position below its configured floor of 1.25.
        Action[] memory withdraw = _singleAction(ActionKind.WITHDRAW, WBTC, type(uint256).max);
        vm.expectRevert(abi.encodeWithSelector(PositionAccount.Unhealthy.selector, _ratio(3_200, 3_000), 1.25e18));
        account.execute(new Funding[](0), withdraw, _limits());
        require(spoke.supplied(address(account), WBTC) == 2_500_000, "failed withdrawal restored WBTC");
        require(tokens[WBTC].balanceOf(address(this)) == 0, "failed withdrawal did not pay owner");
    }

    /// @notice The WETH/USDC and WBTC/USDT positions have separate borrowing limits.
    function testIsolatedCollateralMarginKeepsPositionsSeparate() external {
        Action[] memory open = new Action[](2);
        open[0] = _action(ActionKind.SUPPLY, WETH, 1e18);
        open[1] = _action(ActionKind.BORROW, USDC, 650e6);
        PositionAccount ethPosition = _open("isolated-eth", open);
        open[0] = _action(ActionKind.SUPPLY, WBTC, 2_500_000);
        open[1] = _action(ActionKind.BORROW, USDT, 600e6);
        PositionAccount btcPosition = _open("isolated-btc", open);

        require(address(ethPosition) != address(btcPosition), "each position has its own account");
        require(spoke.supplied(address(ethPosition), WBTC) == 0, "WBTC only backs BTC position");
        require(spoke.supplied(address(btcPosition), WETH) == 0, "WETH only backs ETH position");
        require(spoke.getUserTotalDebt(USDT, address(ethPosition)) == 0, "USDT only owed by BTC position");
        require(spoke.getUserTotalDebt(USDC, address(btcPosition)) == 0, "USDC only owed by ETH position");
        require(spoke.getUserAccountData(address(ethPosition)).healthFactor == _ratio(1_600, 650), "ETH health");
        require(spoke.getUserAccountData(address(btcPosition)).healthFactor == 2e18, "BTC health");

        // This amount would fit if BTC collateral were shared with the ETH position.
        Action[] memory borrow = _singleAction(ActionKind.BORROW, USDC, 1_100e6);
        vm.expectRevert(MarginSpoke.UnsafePosition.selector);
        ethPosition.execute(new Funding[](0), borrow, _limits());
        require(spoke.getUserTotalDebt(USDC, address(ethPosition)) == 650e6, "failed borrow preserved USDC debt");
        require(spoke.getUserTotalDebt(USDT, address(btcPosition)) == 600e6, "other account preserved USDT debt");
        require(spoke.getUserAccountData(address(btcPosition)).healthFactor == 2e18, "other account health unchanged");
    }

    /// @notice Each group pools its own collateral and debts. A second token uses the group's remaining capacity.
    function testGroupedIsolatedPositionsSupportIndependentMultiAssetDebt() external {
        Action[] memory open = new Action[](3);
        open[0] = _action(ActionKind.SUPPLY, WETH, 1e18);
        open[1] = _action(ActionKind.SUPPLY, STETH, 1e18);
        open[2] = _action(ActionKind.BORROW, USDC, 1_200e6);
        PositionAccount groupA = _open("group-a", open);
        require(spoke.getUserAccountData(address(groupA)).healthFactor == _ratio(3_200, 1_200), "pre-borrow health");
        groupA.execute(new Funding[](0), _singleAction(ActionKind.BORROW, USDT, 800e6), _limits());

        open[0] = _action(ActionKind.SUPPLY, WBTC, 2_500_000);
        open[1] = _action(ActionKind.SUPPLY, CBBTC, 2_500_000);
        open[2] = _action(ActionKind.BORROW, USDG, 900e6);
        PositionAccount groupB = _open("group-b", open);
        groupB.execute(new Funding[](0), _singleAction(ActionKind.BORROW, USDT, 700e6), _limits());

        _assertGroup(groupA, 4_000e26, 2_000e53, 1.6e18);
        _assertGroup(groupB, 3_000e26, 1_600e53, 1.5e18);
        require(spoke.getUserTotalDebt(USDC, address(groupA)) == 1_200e6, "group A USDC");
        require(spoke.getUserTotalDebt(USDG, address(groupB)) == 900e6, "group B USDG");
        require(spoke.getUserTotalDebt(USDT, address(groupA)) == 800e6, "group A USDT");
        require(spoke.getUserTotalDebt(USDT, address(groupB)) == 700e6, "group B USDT");
        require(tokens[USDT].balanceOf(address(this)) == 1_500e6, "both USDT draws paid to owner");

        // A $2,800 debt would fall below the 1.25 floor even with a healthy second group.
        Action[] memory borrow = _singleAction(ActionKind.BORROW, USDT, 800e6);
        vm.expectRevert(abi.encodeWithSelector(PositionAccount.Unhealthy.selector, _ratio(3_200, 2_800), 1.25e18));
        groupA.execute(new Funding[](0), borrow, _limits());
        require(spoke.getUserTotalDebt(USDT, address(groupA)) == 800e6, "rejected draw restored group A USDT");
        require(tokens[USDT].balanceOf(address(this)) == 1_500e6, "rejected draw restored owner balance");

        Funding[] memory funding = new Funding[](1);
        funding[0] = Funding(address(tokens[USDT]), 800e6);
        tokens[USDT].approve(address(groupA), 800e6);
        groupA.execute(funding, _singleAction(ActionKind.REPAY, USDT, type(uint256).max), _limits());
        require(spoke.getUserTotalDebt(USDT, address(groupA)) == 0, "group A USDT repaid");
        require(spoke.getUserTotalDebt(USDC, address(groupA)) == 1_200e6, "group A USDC remained open");
        require(spoke.getUserTotalDebt(USDT, address(groupB)) == 700e6, "group B USDT remained open");
        _assertGroup(groupB, 3_000e26, 1_600e53, 1.5e18);
    }

    function _list(
        uint256 id,
        string memory symbol,
        uint8 decimals,
        uint256 usdPrice,
        bool collateral,
        uint256 balance
    ) private {
        TestToken token = new TestToken(symbol, decimals);
        tokens[id] = token;
        spoke.addReserve(token, usdPrice, collateral);
        token.mint(collateral ? address(this) : address(spoke), balance);
    }

    /// @dev Opening actions consist of collateral supplies followed by the initial borrow.
    function _open(
        bytes32 salt,
        Action[] memory actions
    ) private returns (PositionAccount) {
        address predicted = factory.predictPosition(address(this), 4, address(spoke), salt);
        Funding[] memory funding = new Funding[](actions.length - 1);
        for (uint256 i; i < funding.length; ++i) {
            Action memory supply = actions[i];
            funding[i] = Funding(supply.token, supply.amount);
            TestToken(supply.token).approve(predicted, supply.amount);
        }
        return PositionAccount(factory.createPosition(4, address(spoke), salt, funding, actions, _limits()));
    }

    function _action(
        uint8 kind,
        uint256 reserve,
        uint256 amount
    ) private view returns (Action memory) {
        return Action(kind, address(tokens[reserve]), reserve, amount, kind == ActionKind.SUPPLY);
    }

    function _singleAction(
        uint8 kind,
        uint256 reserve,
        uint256 amount
    ) private view returns (Action[] memory actions) {
        actions = new Action[](1);
        actions[0] = _action(kind, reserve, amount);
    }

    function _assertGroup(
        PositionAccount group,
        uint256 collateral,
        uint256 debt,
        uint256 health
    ) private view {
        V4AccountData memory risk = spoke.getUserAccountData(address(group));
        require(risk.activeCollateralCount == 2 && risk.borrowCount == 2, "two collateral and two debt reserves");
        require(risk.totalCollateralValue == collateral && risk.totalDebtValueRay == debt, "group's aggregate values");
        require(risk.healthFactor == health, "group's health factor");
    }

    function _ratio(
        uint256 collateral,
        uint256 debt
    ) private pure returns (uint256) {
        return collateral * 1e18 / debt;
    }

    function _limits() private pure returns (Limits memory) {
        return Limits(type(uint256).max, 1.25e18, 1e26);
    }
}
