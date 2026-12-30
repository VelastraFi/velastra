# Velastra

Pick a price range and a shape, and put liquidity to work on X Layer, with positions held in your own wallet.

Velastra opens up to 40 Uniswap v3 positions in one transaction, sized to follow the shape you choose. For X Layer's Post-Quantum Season, it adds an optional vault: taking a position out at once needs your wallet and a second, post-quantum key, checked by X Layer's own ML-DSA-65 verifier.

- Website: https://velastrafi.com (view-only for now)
- X: https://x.com/VelastraFi
- Demo video: https://x.com/VelastraFi/status/2138243695539568821. The app part was recorded with test funds on a local copy of X Layer.

## Status

| Part | State |
| --- | --- |
| Ladder contract | On X Layer mainnet: `0xfE7BB809926B759daA9f7D13a0817791c356bC96` (deployed in transaction `0x57d4af2874ed9266ff0e18ca9ddbcc85caeafe1ac7d99adf5e0e128b594e6a30`) |
| App | Works with the contract. The public site is closed to deposits |
| Post-quantum vault | Tested prototype. Not deployed, and not in the app yet |
| Independent audit | None yet. Don't use this with money you can't afford to lose |

## How it uses X Layer's post-quantum features

`contracts/VelastraVault.sol` calls the native ML-DSA-65 (FIPS 204) verifier at `0x786c617965720000000000000000000000000100`.

| Who signs | What they can do |
| --- | --- |
| Wallet and post-quantum key | Take positions out at once |
| Wallet alone | Collect fees at once, or start an exit that waits 3 to 90 days. The post-quantum key can cancel it |
| Post-quantum key alone | Start an exit that waits, for a lost or retired wallet key |

Each signature covers one exact action on one vault and works once. The wallet's exit doesn't use the verifier, so positions aren't stuck if a key is lost or the verifier is switched off. The full rules and their limits are in [docs/VAULT-DESIGN.md](docs/VAULT-DESIGN.md).

## Check it yourself

You need Node.js 22 or newer (tested with 24). Nothing below needs a wallet or sends a transaction to X Layer.

```bash
npm ci
```

**1. The tests**, on a local copy of X Layer at block 79850000. The public chain data they read is saved in `test/chain-data.tgz`, because X Layer's free node limits how much can be downloaded at once.

```bash
npm test
```

**2. The vault against X Layer's real verifier.** One read-only call on current mainnet state creates a vault, opens five positions with the deployed ladder contract, locks them, tries a forged signature, and releases them with the right key.

```bash
npm run check:vault
```

**3. The deployed ladder contract against this source.**

```bash
npm run check:ladder
```

## Run the app

Start a local copy of X Layer:

```bash
npm run node
```

In a second terminal, deploy to it and start the app at http://localhost:5180, using the "Use test wallet" button:

```bash
npm run deploy:local
```

```bash
npm run dev
```

## What's where

| Path | What it is |
| --- | --- |
| `contracts/VelastraLadder.sol` | Opens the positions, straight to the user's wallet. No owner, fee, pause or upgrade |
| `contracts/VelastraVault.sol` | The vault prototype |
| `web/` | The app. `vault-key.js` creates post-quantum keys and signs with them; `uniswap.js` collects and closes directly on Uniswap |
| `test/`, `contracts/test/` | Contract tests, including hostile coins and theft of either key |
| `test-browser/` | The release build in headless Chrome with a simulated wallet (macOS) |
| `scripts/` | The checks above, and local tools |
| `deploy/` | The page used to deploy the ladder contract from a wallet |
| `docs/` | Vault design, and the internal security review |
