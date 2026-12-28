// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import "../src/XOhmReserve.sol";
import "../src/MockXOHM.sol";

interface Vm {
    function warp(uint256) external;
    function prank(address) external;
    function deal(address, uint256) external;
    function expectRevert(bytes calldata) external;
}

/// A treasury that tries to re-enter while it receives bond OKB.
contract Reenter {
    XOhmReserve public r;
    function set(XOhmReserve _r) external { r = _r; }
    receive() external payable { r.claim(); }
}

contract XOhmReserveTest {
    Vm constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    MockXOHM t;
    XOhmReserve r;
    address a = address(0xA11CE);
    address b = address(0xB0B);
    address payable tre = payable(address(0xBEEF));
    uint256 constant E = 1e18;
    uint256 clock = 1_800_000_000;

    function setUp() public {
        vm.warp(clock);
        t = new MockXOHM(1e9 * E);
        r = new XOhmReserve(IERC20(address(t)), tre, 10000);
        t.transfer(address(r), 1e8 * E);
        t.transfer(a, 1e7 * E);
        t.transfer(b, 1e7 * E);
        vm.prank(a); t.approve(address(r), type(uint256).max);
        vm.prank(b); t.approve(address(r), type(uint256).max);
        vm.deal(a, 1000 ether);
        r.setBondTerms(true, 1000 * E, 1000, 5 days, 1e6 * E);
    }

    function skip_(uint256 s) internal { clock += s; vm.warp(clock); }
    function near(uint256 x, uint256 y, uint256 d) internal pure { require(x > y ? x - y <= d : y - x <= d, "not near"); }
    function solvent() internal view { require(t.balanceOf(address(r)) >= r.staked() + r.bondOwed(), "insolvent"); }
    function stakeAs(address w, uint256 x) internal { vm.prank(w); r.stake(x); }

    function testStakeCompoundsUnstake() public {
        stakeAs(a, 1000 * E);
        skip_(8 hours); r.rebase();
        near(r.balanceOf(a), 1010 * E, 10);
        skip_(8 hours); r.rebase();
        near(r.balanceOf(a), 10201 * E / 10, 10);
        uint256 before = t.balanceOf(a);
        vm.prank(a); r.unstakeAll();
        near(t.balanceOf(a) - before, 10201 * E / 10, 10);
        require(r.sharesOf(a) == 0 && r.stakerCount() == 0);
        solvent();
    }

    function testHeldForOneEpoch() public {
        stakeAs(a, 100 * E);
        skip_(8 hours - 1);
        vm.expectRevert("held"); vm.prank(a); r.unstake(1 * E);
        skip_(1);
        vm.prank(a); r.unstake(1 * E);
        solvent();
    }

    function testCannotUnstakeMoreThanOwned() public {
        stakeAs(a, 100 * E); stakeAs(b, 100 * E);
        skip_(1 days);
        vm.expectRevert("balance"); vm.prank(a); r.unstake(200 * E);
    }

    function testRewardCappedByInventory() public {
        r.withdrawFree(address(this), r.free() - 5 * E);
        stakeAs(a, 1000 * E);
        skip_(8 hours); r.rebase();
        near(r.balanceOf(a), 1005 * E, 10);
        skip_(8 hours); r.rebase();
        near(r.balanceOf(a), 1005 * E, 10);
        vm.prank(a); r.unstakeAll();
        solvent();
    }

    function testCatchUpIsBounded() public {
        stakeAs(a, 1000 * E);
        skip_(40 * 8 hours);
        r.rebase(); require(r.epochNumber() == 30);
        r.rebase(); require(r.epochNumber() == 40);
        solvent();
    }

    function testBondVestsAndPaysTreasury() public {
        uint256 q = r.bondPrice();
        vm.prank(a); r.bond{value: 9 ether}(9 * q);
        require(tre.balance == 9 ether);
        near(r.bondOwed(), 10000 * E, 1e6);
        skip_(5 days / 2);
        near(r.claimable(a), 5000 * E, 1e6);
        uint256 before = t.balanceOf(a);
        vm.prank(a); r.claim();
        skip_(5 days);
        vm.prank(a); r.claim();
        near(t.balanceOf(a) - before, 10000 * E, 1e6);
        require(r.bondOwed() == 0);
        vm.expectRevert("nothing"); vm.prank(a); r.claim();
    }

    function testBondGuards() public {
        uint256 q = r.bondPrice();
        vm.expectRevert("slippage"); vm.prank(a); r.bond{value: 1 ether}(q + 1);
        r.setBondTerms(true, 1000 * E, 0, 5 days, 10 * E);
        vm.expectRevert("max payout"); vm.prank(a); r.bond{value: 1 ether}(0);
        r.setBondTerms(true, 1000 * E, 0, 5 days, 1e6 * E);
        skip_(1 days + 1);
        vm.expectRevert("stale price"); vm.prank(a); r.bond{value: 1 ether}(0);
        r.setBondTerms(false, 1000 * E, 0, 5 days, 1e6 * E);
        vm.expectRevert("closed"); vm.prank(a); r.bond{value: 1 ether}(0);
    }

    function testBondNeedsInventory() public {
        r.withdrawFree(address(this), r.free() - 10 * E);
        vm.expectRevert("capacity"); vm.prank(a); r.bond{value: 1 ether}(0);
    }

    function testOwnerCannotTakeStakesOrBonds() public {
        stakeAs(a, 5000 * E);
        vm.prank(a); r.bond{value: 1 ether}(0);
        uint256 f = r.free();
        vm.expectRevert("not free"); r.withdrawFree(address(this), f + 1);
        r.withdrawFree(address(this), f);
        require(t.balanceOf(address(r)) == r.staked() + r.bondOwed(), "exact");
        skip_(6 days);
        vm.prank(a); r.claim();
        vm.prank(a); r.unstakeAll();
        solvent();
    }

    function testOnlyOwner() public {
        vm.expectRevert("owner"); vm.prank(a); r.setRate(1);
        vm.expectRevert("owner"); vm.prank(a); r.withdrawFree(a, 1);
        vm.expectRevert("owner"); vm.prank(a); r.setBondTerms(true, 1, 0, 1 days, 1);
        vm.expectRevert("owner"); vm.prank(a); r.setTreasury(payable(a));
        vm.expectRevert("owner"); vm.prank(a); r.setOwner(a);
    }

    function testOwnerCaps() public {
        vm.expectRevert("rate"); r.setRate(20001);
        vm.expectRevert("discount"); r.setBondTerms(true, 1, 3001, 5 days, 1);
        vm.expectRevert("vest"); r.setBondTerms(true, 1, 0, 1 hours, 1);
    }

    function testTransferTaxKeepsBooksRight() public {
        t.setTax(500);
        stakeAs(a, 1000 * E);
        near(r.balanceOf(a), 950 * E, 10);
        solvent();
    }

    function testStakerListAndTape() public {
        stakeAs(a, 10 * E); stakeAs(b, 20 * E); stakeAs(a, 5 * E);
        require(r.stakerCount() == 2);
        skip_(8 hours);
        vm.prank(a); r.unstakeAll();
        (address[] memory w, uint256[] memory s) = r.stakers(0, 10);
        require(w.length == 1 && w[0] == b && s[0] == 20 * E, "list");
        (w, s) = r.stakers(5, 10); require(w.length == 0);
        XOhmReserve.Act[] memory x = r.tape();
        require(x.length == 4 && x[0].kind == XOhmReserve.Kind.Unstake && x[0].who == a && x[3].amount == 10 * E, "tape");
        for (uint256 i; i < 40; i++) stakeAs(b, 1 * E);
        require(r.tape().length == 32);
    }

    function testReentrancyBlocked() public {
        vm.prank(a); r.bond{value: 1 ether}(0);
        Reenter z = new Reenter(); z.set(r); r.setTreasury(payable(address(z)));
        vm.expectRevert("treasury"); vm.prank(a); r.bond{value: 1 ether}(0);
    }

    function testFuzzSolvent(uint96[8] memory amt, uint32[8] memory dt, uint8[8] memory op) public {
        for (uint256 i; i < 8; i++) {
            address w = op[i] & 1 == 0 ? a : b;
            uint256 k = (op[i] >> 1) % 5;
            uint256 x = uint256(amt[i]) % (1e6 * E) + 1e6;
            if (k == 0 && t.balanceOf(w) >= x) { stakeAs(w, x); }
            else if (k == 1 && r.balanceOf(w) > 1e6 && clock >= r.heldUntil(w)) { vm.prank(w); r.unstakeAll(); }
            else if (k == 2 && clock <= r.priceUpdatedAt() + 1 days) { vm.prank(a); r.bond{value: x % 100 ether + 1}(0); }
            else if (k == 3 && r.claimable(a) > 0) { vm.prank(a); r.claim(); }
            else if (k == 4) { r.rebase(); r.withdrawFree(address(this), r.free() / 2); }
            skip_(dt[i] % 3 days);
            r.rebase();
            solvent();
        }
    }
}
