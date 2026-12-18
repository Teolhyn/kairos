# Getting started

Kairos runs on the Stellar testnet. Everything here uses test assets with no value.

## 1. Connect a wallet

| Wallet | What you need | Fees |
|---|---|---|
| **Passkey wallet** | A device with Face ID, Touch ID, Windows Hello or a security key | Kairos pays them |
| **Browser wallet** (Freighter, xBull, Lobstr…) | The extension, switched to testnet and funded with test XLM | You pay them in test XLM |

A passkey wallet is a smart contract account. Your passkey is its only signer, and it never leaves your device. You confirm each trade with your fingerprint or face. The wallet holds tokens directly, so it needs no trustlines and no XLM.

To use the same wallet on another device, choose **Use my passkey**. Your passkey manager syncs the passkey (iCloud Keychain, Google Password Manager, 1Password…).

## 2. Get test funds

Open the account menu and choose **Get test funds**.

Both get 25,000 USDC plus BTC, ETH, SOL and XRP.

- A passkey wallet also gets about 10,000 XLM. It takes about half a minute.
- A browser wallet first needs trustlines for these assets. Kairos adds them, and you approve that once.

You can ask once an hour.

## 3. Make a trade

- **Trade:** pick an underlying and an expiry, then click a price in the chain. The ticket shows the payoff at expiry and what you pay or receive. Small orders fill against the order book. For larger or multi-leg trades, ask for a quote (RFQ).
- **Directional:** choose up or down, by when and by how much. You get a spread: the most you can lose is what you pay, and the most you can make is known up front.
- **Vaults:** deposit and earn the premium the vault collects from selling options each round. You can also buy the options a vault is auctioning.

## 4. Follow it

**Portfolio** lists your positions with their value now, your P&L and what selling now would return. After expiry, anyone can settle a series against the Reflector oracle. Then **Redeem** pays you the intrinsic value. Writers get back their collateral minus what holders are owed.

## Reading the payoff chart

The horizontal axis is the underlying's price at expiry and the vertical axis is your profit or loss. Blue is profit and pink is loss. The solid line marked *spot* is today's price, and dotted lines mark the strikes (K).
