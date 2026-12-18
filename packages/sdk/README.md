# @kairos/sdk

TypeScript client for the Kairos contracts. It gives you typed reads and writes, contract errors you can read, the same fixed-point math the contracts use, a Black-Scholes pricer and the RFQ signing helpers. The UI, the relay and the bots all use it.

```ts
import { KairosClient, Side, TimeInForce, keypairSigner, toUnits, type Deployment } from "@kairos/sdk";
import { Keypair } from "@stellar/stellar-sdk";
import { readFileSync } from "node:fs";

const deployment = JSON.parse(readFileSync("deployments/testnet.json", "utf8")) as Deployment;

const kp = Keypair.fromSecret(process.env.SECRET!);
const kairos = new KairosClient(deployment, keypairSigner(kp, deployment.networkPassphrase));

const [series] = (await kairos.listSeries()).filter((s) => s.underlying === "XLM");
const top = await kairos.top(series.id);
await kairos.placeOrder(series.id, Side.Buy, BigInt(top.ask), toUnits(10), TimeInForce.Ioc);
console.log(await kairos.positions(kp.publicKey()));
```

## Signers

- **`Signer`**: a Stellar account (`G…`) that signs whole transactions. Use `keypairSigner` for a key, or wrap a browser wallet.
- **`SmartSigner`**: a contract account (`C…`), such as a passkey wallet. It signs only its own authorization entries. `sponsor` then hands the call to a fee payer, such as the relay's `POST /sponsor`. See `apps/web/src/lib/passkey.ts` for the passkey version and `apps/relay/src/test-wallet.ts` for an Ed25519 one.

Amounts are 7-decimal fixed-point `bigint`s. Use `toUnits` and `fromUnits` to convert them.
