// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

interface IERC20 {
    function balanceOf(address) external view returns (uint256);
    function transfer(address, uint256) external returns (bool);
    function transferFrom(address, address, uint256) external returns (bool);
}

/// @title XOhmReserve — the OHM-style (3,3) reserve of X Layer.
/// @notice Stake xOHM, receive sxOHM that grows every 8h epoch; bond OKB for discounted, vesting xOHM.
///         Staked principal and owed bond payouts are held by this contract. The owner can tune the
///         reward rate and bond terms, and can withdraw only the free reward inventory: never stakes,
///         never xOHM owed to bonders. Unstaking can never be paused; each stake is held for one epoch
///         so a reward cannot be taken by staking seconds before a rebase. Stakers and recent activity
///         are readable from storage, so any node can serve them without a log index.
contract XOhmReserve {
    IERC20 public immutable xohm;
    address public owner;
    address payable public treasury;

    // ---- staking (sxOHM) ----
    uint256 public constant EPOCH = 8 hours;
    uint256 public constant MAX_RATE = 20000; // 2% per epoch, in millionths
    uint256 public index = 1e18; // xOHM per share
    uint256 public totalShares;
    mapping(address => uint256) public sharesOf;
    mapping(address => uint256) public heldUntil; // one epoch after the latest stake
    uint256 public rate; // reward per epoch, millionths of staked xOHM
    uint256 public nextEpoch;
    uint256 public epochNumber;

    // ---- bonds ----
    struct Bond { uint128 payout; uint128 claimed; uint64 start; uint64 end; }
    mapping(address => Bond[]) internal _bonds;
    uint256 public bondOwed; // payout not yet claimed, across all bonders
    bool public bondsOpen;
    uint256 public xohmPerOkb; // market price, xOHM wei per 1 OKB
    uint256 public priceUpdatedAt;
    uint256 public discountBps;
    uint256 public vestSeconds = 5 days;
    uint256 public maxPayout;
    uint256 public constant PRICE_TTL = 1 days;
    uint256 public constant MAX_DISCOUNT = 3000;

    // ---- readable ledger ----
    enum Kind { Stake, Unstake, Bond, Claim }
    struct Act { address who; Kind kind; uint64 time; uint128 amount; uint128 okb; }
    uint256 public constant TAPE = 32;
    Act[32] internal _tape; // ring buffer of the latest actions
    uint256 public actions; // total actions ever; the newest sits at (actions - 1) % TAPE
    address[] internal _stakers;
    mapping(address => uint256) internal _pos; // 1-based position in _stakers, 0 = not staking

    uint256 private _lock = 1;

    event Staked(address indexed who, uint256 amount, uint256 shares);
    event Unstaked(address indexed who, uint256 amount, uint256 shares);
    event Rebased(uint256 indexed epoch, uint256 reward, uint256 index);
    event Bonded(address indexed who, uint256 okb, uint256 payout, uint256 vestEnd);
    event Claimed(address indexed who, uint256 amount);
    event RateSet(uint256 rate);
    event BondTermsSet(bool open, uint256 xohmPerOkb, uint256 discountBps, uint256 vestSeconds, uint256 maxPayout);
    event FreeWithdrawn(address to, uint256 amount);
    event OwnerSet(address owner);
    event TreasurySet(address treasury);

    modifier onlyOwner() { require(msg.sender == owner, "owner"); _; }
    modifier lock() { require(_lock == 1, "lock"); _lock = 2; _; _lock = 1; }

    constructor(IERC20 _xohm, address payable _treasury, uint256 _rate) {
        require(_rate <= MAX_RATE, "rate");
        xohm = _xohm;
        owner = msg.sender;
        treasury = _treasury;
        rate = _rate;
        nextEpoch = block.timestamp + EPOCH;
    }

    // ================= views =================
    function staked() public view returns (uint256) { return totalShares * index / 1e18; }

    function balanceOf(address who) external view returns (uint256) { return sharesOf[who] * index / 1e18; }

    /// xOHM in the contract that is neither stake nor owed to bonders: the reward inventory.
    function free() public view returns (uint256) {
        uint256 bal = xohm.balanceOf(address(this));
        uint256 owed = staked() + bondOwed;
        return bal > owed ? bal - owed : 0;
    }

    /// Next epoch's reward as it stands now (capped by inventory).
    function nextReward() public view returns (uint256 r) {
        r = staked() * rate / 1e6;
        uint256 f = free();
        if (r > f) r = f;
    }

    function bondPrice() public view returns (uint256) { return xohmPerOkb * 10000 / (10000 - discountBps); }

    function bondsOf(address who) external view returns (Bond[] memory) { return _bonds[who]; }

    function claimable(address who) public view returns (uint256 sum) {
        Bond[] storage b = _bonds[who];
        for (uint256 i; i < b.length; i++) sum += _vested(b[i]) - b[i].claimed;
    }

    function _vested(Bond storage b) internal view returns (uint256) {
        if (block.timestamp >= b.end) return b.payout;
        return uint256(b.payout) * (block.timestamp - b.start) / (b.end - b.start);
    }

    function stakerCount() external view returns (uint256) { return _stakers.length; }

    /// A page of current stakers with their shares.
    function stakers(uint256 from, uint256 max) external view returns (address[] memory who, uint256[] memory shares) {
        uint256 len = _stakers.length;
        uint256 n = from >= len ? 0 : (len - from < max ? len - from : max);
        who = new address[](n);
        shares = new uint256[](n);
        for (uint256 i; i < n; i++) { who[i] = _stakers[from + i]; shares[i] = sharesOf[who[i]]; }
    }

    /// The latest actions, newest first (at most TAPE).
    function tape() external view returns (Act[] memory out) {
        uint256 n = actions < TAPE ? actions : TAPE;
        out = new Act[](n);
        for (uint256 i; i < n; i++) out[i] = _tape[(actions - 1 - i) % TAPE];
    }

    function _log(Kind k, uint256 amount, uint256 okb) internal {
        _tape[actions++ % TAPE] = Act(msg.sender, k, uint64(block.timestamp), uint128(amount), uint128(okb));
    }

    function _enter(address who) internal {
        if (_pos[who] == 0) { _stakers.push(who); _pos[who] = _stakers.length; }
    }

    function _leave(address who) internal {
        uint256 p = _pos[who];
        address last = _stakers[_stakers.length - 1];
        _stakers[p - 1] = last;
        _pos[last] = p;
        _stakers.pop();
        delete _pos[who];
    }

    // ================= staking =================
    /// Anyone may advance epochs. Catches up at most 30 epochs per call.
    function rebase() public {
        for (uint256 n; n < 30 && block.timestamp >= nextEpoch; n++) {
            uint256 s = staked();
            uint256 reward;
            if (s > 0) {
                reward = nextReward();
                index += index * reward / s; // rounds down: never promises more than it holds
            }
            nextEpoch += EPOCH;
            epochNumber++;
            emit Rebased(epochNumber, reward, index);
        }
    }

    function stake(uint256 amount) external lock {
        rebase();
        uint256 before = xohm.balanceOf(address(this));
        require(xohm.transferFrom(msg.sender, address(this), amount), "transfer");
        amount = xohm.balanceOf(address(this)) - before; // credit what arrived, so a transfer tax cannot unbalance the books
        uint256 sh = amount * 1e18 / index;
        require(sh > 0, "zero");
        _enter(msg.sender);
        sharesOf[msg.sender] += sh;
        totalShares += sh;
        heldUntil[msg.sender] = block.timestamp + EPOCH;
        _log(Kind.Stake, amount, 0);
        emit Staked(msg.sender, amount, sh);
    }

    function unstake(uint256 amount) external lock {
        require(block.timestamp >= heldUntil[msg.sender], "held");
        rebase();
        uint256 sh = (amount * 1e18 + index - 1) / index;
        require(sh > 0 && sh <= sharesOf[msg.sender], "balance");
        sharesOf[msg.sender] -= sh;
        if (sharesOf[msg.sender] == 0) _leave(msg.sender);
        totalShares -= sh;
        require(xohm.transfer(msg.sender, amount), "transfer");
        _log(Kind.Unstake, amount, 0);
        emit Unstaked(msg.sender, amount, sh);
    }

    function unstakeAll() external lock {
        require(block.timestamp >= heldUntil[msg.sender], "held");
        rebase();
        uint256 sh = sharesOf[msg.sender];
        uint256 amount = sh * index / 1e18;
        require(amount > 0, "balance");
        sharesOf[msg.sender] = 0;
        _leave(msg.sender);
        totalShares -= sh;
        require(xohm.transfer(msg.sender, amount), "transfer");
        _log(Kind.Unstake, amount, 0);
        emit Unstaked(msg.sender, amount, sh);
    }

    // ================= bonds =================
    function bond(uint256 minPayout) external payable lock {
        require(bondsOpen, "closed");
        require(block.timestamp <= priceUpdatedAt + PRICE_TTL, "stale price");
        rebase();
        uint256 payout = msg.value * bondPrice() / 1e18;
        require(payout >= minPayout && payout > 0, "slippage");
        require(payout <= maxPayout, "max payout");
        require(payout <= free(), "capacity");
        bondOwed += payout;
        uint64 end = uint64(block.timestamp + vestSeconds);
        _bonds[msg.sender].push(Bond(uint128(payout), 0, uint64(block.timestamp), end));
        (bool ok,) = treasury.call{value: msg.value}("");
        require(ok, "treasury");
        _log(Kind.Bond, payout, msg.value);
        emit Bonded(msg.sender, msg.value, payout, end);
    }

    function claim() external lock {
        Bond[] storage b = _bonds[msg.sender];
        uint256 sum;
        for (uint256 i; i < b.length; i++) {
            uint256 v = _vested(b[i]) - b[i].claimed;
            if (v > 0) { b[i].claimed += uint128(v); sum += v; }
        }
        require(sum > 0, "nothing");
        bondOwed -= sum;
        require(xohm.transfer(msg.sender, sum), "transfer");
        _log(Kind.Claim, sum, 0);
        emit Claimed(msg.sender, sum);
    }

    // ================= owner =================
    function setRate(uint256 r) external onlyOwner {
        require(r <= MAX_RATE, "rate");
        rebase();
        rate = r;
        emit RateSet(r);
    }

    function setBondTerms(bool open, uint256 _xohmPerOkb, uint256 _discountBps, uint256 _vest, uint256 _maxPayout)
        external onlyOwner
    {
        require(_discountBps <= MAX_DISCOUNT, "discount");
        require(_vest >= 1 days && _vest <= 30 days, "vest");
        bondsOpen = open;
        xohmPerOkb = _xohmPerOkb;
        priceUpdatedAt = block.timestamp;
        discountBps = _discountBps;
        vestSeconds = _vest;
        maxPayout = _maxPayout;
        emit BondTermsSet(open, _xohmPerOkb, _discountBps, _vest, _maxPayout);
    }

    /// Only the reward inventory can leave this way; stakes and owed bonds stay.
    function withdrawFree(address to, uint256 amount) external onlyOwner lock {
        rebase();
        require(amount <= free(), "not free");
        require(xohm.transfer(to, amount), "transfer");
        emit FreeWithdrawn(to, amount);
    }

    function setTreasury(address payable t) external onlyOwner { require(t != address(0)); treasury = t; emit TreasurySet(t); }

    function setOwner(address o) external onlyOwner { owner = o; emit OwnerSet(o); }
}
