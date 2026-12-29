# Run your own market maker

Anyone can quote the Kairos order book. The repo includes a market-making bot. It keeps a bid and an ask resting around model fair value on the options closest to the money, moves them as the price moves, and collects expired positions. You need one config file and one command.

The bot talks to the chain directly. It reads series and oracle prices from the contracts, and it signs with your own key. It does not need the relay, the keeper or any admin key.

## Start

**You need:** Node 22 or later and pnpm. Rust and the stellar CLI are not needed.

```sh
git clone https://github.com/Teolhyn/kairos.git && cd kairos
pnpm kairos --goal maker
```

It asks what to quote, writes the config and starts the bot with the hosted faucet. To skip the questions and use the defaults:

```sh
pnpm install
FAUCET_URL=https://kairos.hynnaconsulting.fi/api pnpm maker
```

On the first run on testnet, `pnpm maker` does the setup for you:

1. Writes `maker.config.json` with the defaults below.
2. Creates a key in `.kairos-maker-key`, readable only by you.
3. Funds the account with XLM from friendbot.
4. Adds trustlines for the test assets.
5. Asks the faucet for test USDC and underlyings.

It then quotes until you press Ctrl-C. On exit it cancels its open orders.

Both files are gitignored. Edit the config and restart to change what you quote.

```sh
pnpm maker                        # quote until Ctrl-C, then cancel all orders
pnpm maker --config eth.json      # use another config file
pnpm maker --cancel-all           # cancel every open order of the account and exit
```

To run several bots, give each its own config file, with its own key file and underlyings.

## Configuration

`maker.config.json`, with the defaults:

```json
{
  "network": "testnet",
  "secretEnv": "KAIROS_MAKER_SECRET",
  "keyFile": ".kairos-maker-key",
  "underlyings": ["XLM", "ETH"],
  "size": { "XLM": 500, "BTC": 0.05, "ETH": 0.5, "SOL": 10, "XRP": 500 },
  "expiries": 2,
  "seriesPerUnderlying": 12,
  "spreadBps": 1200,
  "spotMove": 0.005,
  "volatility": {},
  "intervalSec": 60,
  "cancelOnExit": true,
  "autoSetup": true
}
```

Any key you leave out takes its default.

| Key | What it does |
|---|---|
| `network` | Which deployment to trade on: `testnet` reads `deployments/testnet.json`. A path to another deployment file also works. |
| `secretEnv` | Environment variable that holds your secret key (`S…`). If it is set, it wins over the key file. |
| `keyFile` | File that holds the secret key when the variable is unset. It is resolved next to the config. On testnet the bot creates it if it is missing. On any other network, set the variable instead. |
| `underlyings` | Assets to quote. They must be listed in the deployment: XLM, BTC, ETH, SOL and XRP on testnet. |
| `size` | Size of each quote, in options (one option is one unit of the underlying). |
| `expiries` | How many of the nearest expiries to quote. Expiries less than an hour away are skipped. |
| `seriesPerUnderlying` | Calls and puts quoted per underlying, closest to the money first, split evenly over the expiries. The book allows 50 open orders per account, so one account quotes at most 24 two-sided series in total. The bot lowers this if needed and tells you. |
| `spreadBps` | Full bid-ask width around fair value, in basis points of fair value. 1200 means fair ± 6%. |
| `spotMove` | Extra width for options that move a lot with the price. Each side is at least what this fractional spot move does to the option (\|delta\| × spot × `spotMove`), so in-the-money quotes are not picked off between passes. |
| `volatility` | Annualized base volatility per underlying, such as `{ "ETH": 0.7 }`. It replaces the model's default for that asset. This is the main pricing knob. |
| `intervalSec` | Pause between quoting passes. |
| `cancelOnExit` | Cancel all open orders on Ctrl-C. |
| `autoSetup` | Testnet only: create, fund, add trustlines and use the faucet when needed. |

## How it quotes

Each pass:

1. Reads the account's open orders. Fills and manual cancels are picked up, and orders on series it no longer quotes are cancelled.
2. Picks the calls and puts closest to spot in the nearest `expiries`.
3. Prices each one with Black-Scholes. The volatility is the base volatility plus a skew by moneyness, with the oracle price as spot. Bid and ask are fair value minus and plus half the spread.
4. Pulls quotes first where fair value has moved close to them or through them, because those are the ones a taker could pick off. Then it refreshes quotes that drifted more than about 1.6 half-spreads away from fair value. Other quotes stay where they are.
5. Pulls quotes on options worth too little to rest. The book has a minimum order value: `min_notional` is 0.10 USDC on testnet.

Every order is post-only, so the bot never takes liquidity. If fair value has already moved through the other side of the book, the order is refused instead of crossing.

Selling uses `sell_to_open`. It mints new options against your collateral and offers them in one step:

| You quote | Locked while the order rests |
|---|---|
| Bid on a call or put | The premium, in USDC |
| Ask on a call | The underlying, one unit per option |
| Ask on a put | The strike in USDC, per option |

Make sure the account holds enough of each. Quotes the account cannot fund fail, the failure is logged, and the bot carries on.

The testnet faucet gives 25,000 USDC, 0.5 BTC, 5 ETH, 50 SOL and 2,000 XRP, once per hour. Friendbot gives 10,000 XLM. Size your quotes so that calls times size fits in the underlying you hold.

The faucet runs in the relay: `relayUrl` in the deployment file, `http://localhost:8790` by default. For the live testnet venue, set `FAUCET_URL=https://kairos.hynnaconsulting.fi/api`, as above. For your own venue, keep `pnpm dev` running.

After expiry the bot redeems the options it holds and settles the ones it wrote, so the collateral comes back for the next round.

## Mainnet and your own deployment

The bot reads everything from a deployment file. To use another deployment, point `network` at that file. Set `autoSetup` to `false` and provide the key through `secretEnv`:

```sh
KAIROS_MAKER_SECRET=S... pnpm maker --config mainnet.json
```

The model in `packages/sdk/src/pricing.ts` is a demo model: it uses a fixed volatility surface and no market data. A real desk should feed `volatility` from its own estimates, or replace `fair` in `apps/relay/src/bot.ts` with its own pricer. The quoting logic in `apps/relay/src/book-quoter.ts` takes any fair-value function.

## Costs

Each placement and each cancel is one transaction. On testnet a placement costs about 0.1 XLM in fees and rent, and a cancel costs less. A pass that requotes 24 series on both sides costs a few XLM. Most passes touch only the quotes that moved. Raise `intervalSec` or widen `spreadBps` if you want fewer requotes.
