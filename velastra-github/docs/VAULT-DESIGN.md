# Velastra vault: design

Status on 30 December 2026: a tested prototype. It is not deployed, not in the app, and not audited.

## What it does

The vault is optional. You move your Uniswap v3 positions into your own vault contract. Taking them out at once then needs two things:

1. a transaction from your wallet, and
2. a signature from a second key, using ML-DSA-65, a post-quantum signature standard (FIPS 204).

X Layer checks that second signature itself, with a verifier built into the chain. If someone steals your wallet key, or one day breaks it with a quantum computer, that key alone can't take the positions out straight away.

## The rules

| Who | What they can do | When |
| --- | --- | --- |
| Wallet and second key together | Send positions to any address | At once |
| Wallet alone | Collect trading fees to the wallet | At once |
| Wallet alone | Start an exit | Ready after the wait. The second key can cancel it |
| Second key alone | Start an exit to any address | Ready after the wait |
| Anyone else, including Velastra | Nothing, except finishing an exit that is already ready | |

You choose the wait when you create the vault, from 3 to 90 days. The app will suggest 7. A finished wait can be used for 14 days, then has to be started again.

The vault has no admin, no fee, no pause and no upgrade.

### Why there is a wait

Without it, losing the second key would lock your positions forever. X Layer can also switch its verifier off, and that would lock every vault. The wallet's exit doesn't use the verifier, so it works in both cases.

| What goes wrong | What happens |
| --- | --- |
| Wallet key stolen | The thief can take fees and start an exit. You cancel that exit with the second key, or use both keys to move the positions first |
| Second key stolen | The thief can start an exit. You use both keys to move the positions first |
| Second key lost | Start the wallet's exit and wait |
| Wallet lost, or its key retired by X Layer | Start the second key's exit to a new address and wait. Any wallet can submit it |
| X Layer's verifier switched off | Start the wallet's exit and wait |
| Both keys stolen | The positions can be taken. Nothing in the vault prevents this |
| Both keys lost | The positions are locked for good |

## What it doesn't protect

- **Anything outside the vault:** other coins in the wallet, and the fees you collect, are protected only by the wallet.
- **An exit you don't notice:** if a thief has your wallet key and you don't react during the wait, they get the positions. The app needs to show a clear warning, and you need to look.
- **A bad website or an infected computer:** if both keys are used on one infected computer, both can be stolen.
- **Uniswap, the coins and X Layer:** the vault adds no protection against problems there, or against trading losses.

So the accurate claim is "taking a position out needs a second, post-quantum key". Velastra shouldn't be described as "quantum secure" or "quantum proof".

## How it works

- **One contract per person** (`contracts/VelastraVault.sol`). The owner, the second key's fingerprint and the wait are fixed at creation.
- **The second key's fingerprint** is stored, not the full 1,952-byte key. The key is sent with each use and compared with it.
- **Each signature covers one exact action:** the chain, the vault, the positions, the destination, a random number and a deadline. It works once and can't be redirected.
- **Locking** is a normal transfer of the position into the vault. Uniswap clears approvals made before that.
- **Closing** takes two steps: release to your wallet, then close on Uniswap as the app does now. The vault never handles the coins inside a position.

### Where the second key lives

It has to be created separately from the wallet. A key derived from a wallet signature would add nothing, because whoever has the wallet could derive it too.

For the first version, the app would create the key in the browser and save it as a file encrypted with a password. The vault would only be created once you had reopened that file successfully. You would keep the file somewhere other than the computer with the wallet. Signing on a second device would be stronger and can come later.

## What was tested

| Check | Result |
| --- | --- |
| 10 tests on a local copy of X Layer: theft of either key, loss of either key, verifier off, reused or altered signatures, old approvals, fees, unsafe settings | All pass. Signatures are checked in JavaScript there, because the local copy doesn't include X Layer's verifier |
| Full flow against X Layer's current mainnet state, in one read-only call: create a vault, open 5 positions with Velastra's real contract, lock them, try a forged signature, release with the right key | Forged signature refused, right key accepted |
| OKX's official signing library (`okx/xlayer-sdk`) against the vault's keys and signatures | Same keys, each accepts the other's signatures, and X Layer mainnet accepts a signature made with it |
| Cost of a release | About 321,000 gas for 5 positions, plus the cost of sending the signature. About 0.00001 OKB at the current price |

To repeat them, from the main folder:

```bash
npx hardhat test test/vault.test.js
```

```bash
npm run check:vault
```

The second one signs and sends nothing.

It hasn't had an independent audit. Until it has, it should only ever hold small amounts.
