#!/usr/bin/env bash
# Deploy XOhmReserve to X Layer and load it.  usage: ./deploy.sh <xOHM token address> [reward xOHM to load]
# The key is read from ~/xohm-treasury-key.txt (or PK in the environment). That wallet pays gas, owns the reserve and receives bond OKB.
set -euo pipefail; cd "$(dirname "$0")"
TOKEN="${1:?token address}"; RPC="${RPC_URL:-https://rpc.xlayer.tech}"; KEYFILE="${KEYFILE:-$HOME/xohm-treasury-key.txt}"
PK="${PK:-$(grep -oE '0x[0-9a-fA-F]{64}' "$KEYFILE" | head -1)}"; ME=$(cast wallet address --private-key "$PK"); TREASURY="${TREASURY:-$ME}"
[ "$(cast call "$TOKEN" 'decimals()(uint8)' --rpc-url "$RPC")" = 18 ] || { echo "token must have 18 decimals"; exit 1; }
echo "deployer/owner $ME · treasury $TREASURY · gas balance $(cast balance "$ME" --ether --rpc-url "$RPC") OKB"
OUT=$(forge create src/XOhmReserve.sol:XOhmReserve --broadcast --rpc-url "$RPC" --private-key "$PK" --constructor-args "$TOKEN" "$TREASURY" "${RATE:-10000}")
ADDR=$(echo "$OUT" | grep -oE 'Deployed to: 0x[0-9a-fA-F]{40}' | cut -d' ' -f3); [ -n "$ADDR" ] || { echo "$OUT"; exit 1; }
echo "$ADDR" > reserve.addr; echo "XOhmReserve: $ADDR"
if [ -n "${2:-}" ]; then cast send "$TOKEN" 'transfer(address,uint256)' "$ADDR" "$(cast to-wei "$2")" --rpc-url "$RPC" --private-key "$PK" > /dev/null; echo "loaded $2 xOHM of rewards"; fi
echo "Next: set RESERVE_ADDR=$ADDR on the server, then run ./bonds.sh"
