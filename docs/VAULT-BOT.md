# Run the vault bot

Vaults sell each round in an on-chain Dutch auction, and every step of a round is open to anyone:

| Step | Call | When |
|---|---|---|
| Start a round | `start_round(caller, series_id)` | The vault is idle and holds assets. The series must pass the vault's guards. |
| Buy | `buy(buyer, amount, price)` | The auction is selling. The buyer pays exactly `price` per option, which must be at least the auction's price when the transaction lands. |
| Re-price | `reprice()` | Spot moved past the guard while the strike is still out of the money. |
| Settle | `settle_round()` | After expiry, once the oracle has the expiry price. |

The vault bot does each step as soon as it is possible, so rounds run on time. It also **backstops** quiet auctions: once the price has sat at the floor for a grace period, it buys what is left. It has no special role. If it stops, anyone can take any of these steps, including from the Vaults page.

## Start

```sh
pnpm vault-bot
```

On the first run on testnet it writes `vault-bot.config.json`, creates a key in `.kairos-vault-bot-key`, funds the account with friendbot, adds trustlines and asks the faucet for test assets. Both files are gitignored.

## Configuration

```json
{
  "network": "testnet-auction",
  "secretEnv": "KAIROS_VAULT_BOT_SECRET",
  "keyFile": ".kairos-vault-bot-key",
  "vaults": [],
  "intervalSec": 30,
  "backstop": true,
  "floorGraceSec": 600,
  "maxSpend": { "XLM": 2000, "ETH": 0.5, "USDC": 500 },
  "autoSetup": true
}
```

| Key | What it does |
|---|---|
| `network` | Deployment file to use: `deployments/<network>.json`, or a path. |
| `secretEnv`, `keyFile` | Where the key comes from, as for the market maker. |
| `vaults` | Vault ids to run. Empty runs every vault in the deployment. |
| `intervalSec` | Pause between passes. |
| `backstop` | Buy what is left at the floor. Turn it off to let unsold rounds stay unsold. |
| `floorGraceSec` | How long the price must sit at the floor before the backstop buys. |
| `maxSpend` | Most the backstop spends per round, per asset, in whole units before the taker fee. Covered-call auctions are paid in the underlying, put auctions in USDC. |

## Which series a round sells

The bot picks the soonest expiry the vault accepts, then the strike closest to the money that is still inside the vault's OTM band, with a small margin so the choice still passes when the transaction lands. Any other series inside the band would pass the contract's checks too; this is the bot's policy, not a rule.

The bot also redeems the options it bought once their series settle.
