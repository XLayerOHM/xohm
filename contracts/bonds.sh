#!/usr/bin/env bash
# Post bond terms (run daily: the price expires after 24h).  usage: ./bonds.sh <xOHM per OKB | auto> <discount %> <vest days> <max xOHM per bond>
# auto = pool price from GeckoTerminal, OKB price from OKX.
set -euo pipefail; cd "$(dirname "$0")"; RPC="${RPC_URL:-https://rpc.xlayer.tech}"; KEYFILE="${KEYFILE:-$HOME/xohm-treasury-key.txt}"
PK="${PK:-$(grep -oE '0x[0-9a-fA-F]{64}' "$KEYFILE" | head -1)}"; R="${RESERVE_ADDR:-$(cat reserve.addr)}"; P="${1:?price}"
if [ "$P" = auto ]; then
  T=$(cast call "$R" 'xohm()(address)' --rpc-url "$RPC")
  P=$(node -e 'const g=(u)=>fetch(u).then(r=>r.json());Promise.all([g("https://api.geckoterminal.com/api/v2/networks/x-layer/tokens/"+process.argv[1].toLowerCase()),g("https://www.okx.com/api/v5/market/ticker?instId=OKB-USDT")]).then(([t,o])=>{const v=+o.data[0].last/+t.data.attributes.price_usd;if(!(v>0&&v<1e30))process.exit(1);console.log(v.toFixed(6))}).catch(()=>process.exit(1))' "$T") || { echo "no X Layer pool price found for $T, pass a number"; exit 1; }
fi
echo "1 OKB = $P xOHM · ${2:?discount}% off · ${3:?days} days · max ${4:?max} xOHM"
cast send "$R" 'setBondTerms(bool,uint256,uint256,uint256,uint256)' true "$(cast to-wei "$P")" "$(($2 * 100))" "$(($3 * 86400))" "$(cast to-wei "$4")" --rpc-url "$RPC" --private-key "$PK" > /dev/null && echo posted
