# Run the vault bot

Vaults sell each round in an on-chain Dutch auction, and every step of a round is open to anyone:

| Step | Call | When |
|---|---|---|
| Start a round | `start_round(caller, series_id)` | The vault is idle and holds assets. The series must pass the vault's guards. |
| Buy | `buy(buyer, amount, price)` | The auction is selling. The buyer pays exactly `price` per option, which must be at least the auction's price when the transaction lands. |
| Re-price | `reprice()` | Spot moved past the guard while the strike is still out of the money. |
| Settle | `settle_round()` | After expiry, once the oracle has the expiry price. |

The vault bot starts, re-prices and settles rounds as soon as each is possible, so rounds run on time. It never buys: the vault prices its options on-chain, and what nobody buys stays unsold. It has no special role. If it stops, anyone can take any of these steps, including from the Vaults page.

## Start

```sh
pnpm vault-bot
```

On the first run on testnet it writes `vault-bot.config.json`, creates a key in `.kairos-vault-bot-key`, funds the account with friendbot, adds trustlines and asks the faucet for test assets. Both files are gitignored.

## Configuration

```json
{
  "network": "testnet",
  "secretEnv": "KAIROS_VAULT_BOT_SECRET",
  "keyFile": ".kairos-vault-bot-key",
  "vaults": [],
  "intervalSec": 30,
  "autoSetup": true
}
```

| Key | What it does |
|---|---|
| `network` | Deployment file to use: `deployments/<network>.json`, or a path. The `NETWORK` environment variable overrides it. |
| `secretEnv`, `keyFile` | Where the key comes from, as for the market maker. |
| `vaults` | Vault ids to run. Empty runs every vault in the deployment. |
| `intervalSec` | Pause between passes. |
| `autoSetup` | Testnet only: fund the account with friendbot and add trustlines. The bot only pays transaction fees. |

## Which series a round sells

The bot picks the soonest expiry the vault accepts, then the strike closest to the money that is still inside the vault's OTM band, with a small margin so the choice still passes when the transaction lands. Any other series inside the band would pass the contract's checks too; this is the bot's policy, not a rule.

A start fails with error 22 (`VolUnavailable`) when the oracle has fewer recent records than the vault needs to measure volatility. The bot logs it once and tries again on the next pass.
