// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// Test token only. The live token comes from the launchpad.
contract MockXOHM {
    string public constant name = "xOHM";
    string public constant symbol = "xOHM";
    uint8 public constant decimals = 18;
    uint256 public totalSupply;
    uint256 public taxBps; // to test tokens that take a transfer tax
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    constructor(uint256 supply) { totalSupply = supply; balanceOf[msg.sender] = supply; }

    function setTax(uint256 bps) external { taxBps = bps; }
    function approve(address s, uint256 v) external returns (bool) { allowance[msg.sender][s] = v; return true; }
    function transfer(address to, uint256 v) external returns (bool) { _move(msg.sender, to, v); return true; }
    function transferFrom(address f, address to, uint256 v) external returns (bool) { allowance[f][msg.sender] -= v; _move(f, to, v); return true; }

    function _move(address f, address to, uint256 v) internal {
        balanceOf[f] -= v;
        uint256 tax = v * taxBps / 10000;
        balanceOf[to] += v - tax;
        totalSupply -= tax;
    }
}
