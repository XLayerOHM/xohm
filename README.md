# xOHM ($xOHM)

An OHM (3,3) fork on X Layer (chain 196). Stake xOHM and it compounds every 8 hours; bond OKB for discounted, vesting xOHM. `XOhmReserve` holds every stake and every bond payout, and the owner key cannot move either.

- `contracts/`: `XOhmReserve.sol`, tests (`forge test`), `deploy.sh`, `bonds.sh`
- `server/`: static site and a read-only API over X Layer. No keys, no funds, no database, no volume
- `client/`: the site
- `test/e2e.cjs`: drives the real app page with a test wallet on a local anvil (`npm i puppeteer-core`, then `anvil --port 8597 --chain-id 196`)

What the owner can do: set the reward rate (max 2% per epoch), set bond terms, withdraw unspent rewards, change the treasury address. What it cannot do: move stakes, move xOHM owed to bonders, pause unstaking or claims.

Server env: `RESERVE_ADDR` (required to go live), `SITE_URL`, `X_URL`, `GITHUB_URL`, `RPC_URL`, `CHAIN=testnet`.
