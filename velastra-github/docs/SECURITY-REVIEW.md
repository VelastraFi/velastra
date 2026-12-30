# Velastra security review

30 December 2026. Covers `contracts/VelastraLadder.sol`, the website in `web/`, and the deployment tools. It doesn't cover the vault prototype (see `VAULT-DESIGN.md`).

**This is an internal review, not an independent audit.** Claude wrote the code and also reviewed it, so it shares any blind spots. Don't describe Velastra as "audited" because of this document.

## Result

No open issue was found that lets someone take a user's coins or positions. The contract is on X Layer at `0xfE7BB809926B759daA9f7D13a0817791c356bC96` and matches the source below. The public site doesn't use it yet.

## What changed

| | First design | This design |
| --- | --- | --- |
| Who holds the positions | Velastra's contract | The user's own wallet |
| What a contract bug could reach | Everyone's deposits | Coins being deposited in that transaction, and any approval a user left open |
| Closing a ladder | Through Velastra | Directly on Uniswap |
| Admin | Could pause, set limits and move the fee wallet | None |
| Fee | 7.5% of trading fees | None |
| Contract size | 10,336 bytes | 4,505 bytes |

## Found and fixed

| Severity | Issue | Fix |
| --- | --- | --- |
| High | When a ladder closes, OKB rests briefly in Uniswap's contract before it is unwrapped, and anyone can take what is lying there. A hostile coin in the same ladder could take it while being paid out. A test shows the theft working. | OKB is only unwrapped when both coins are on Velastra's list. With any other coin, everything goes directly to the user as wrapped OKB. |
| Medium | In a small pool, someone could push the price while the user was approving a coin, and the ladder would open at a price the user never saw. | The site reads the price again after the approval and stops if it moved by more than about 1%. The contract also refuses a move of more than about 0.5% after that. |
| Medium | A shared link could open a pool of a fake coin with a familiar name. | Every pool with a coin that isn't on the list shows the full address and a warning. |
| Low | A hostile coin could create a position of its own in the middle of someone's ladder, so the app would group the wrong ones. | The contract refuses a ladder whose positions aren't numbered in sequence. |

## Known and accepted

- **No brakes.** There is no pause and there are no deposit limits. If a bug is found, the only remedies are closing deposits on the website, telling users to remove approvals, and deploying a new contract. Someone could still call the old one directly.
- **Risky coins.** Any coin with a Uniswap v3 pool can be used. It can become worthless, block selling, or freeze. The warning says so, but can't prevent it.
- **Coin issuers.** USDC, USD₮0 and USDG are controlled by their issuers, who can freeze or change them.
- **Positions that move.** If a user sends a position to another wallet, it leaves their Velastra portfolio. The new owner manages it on Uniswap.
- **Coins sent by mistake.** Coins sent directly to the contract can't be recovered.
- **Hosting.** Whoever controls the website could change what it asks wallets to sign. Protect the hosting and domain accounts with two-step sign-in.
- **Dependencies.** Velastra relies on X Layer, its Uniswap v3 deployment, and OpenZeppelin.
- **Market risk.** Ladders can end up worth less than simply holding the coins.

## How it was checked

- Slither 0.11.6: 8 findings, down from 36. The one marked High is the refund of a user's own unspent OKB to that user. The two marked Medium are return values that aren't needed.
- 20 contract tests on a copy of X Layer. They include a hostile coin that tries to re-enter, move the price, take another user's coins or positions and steal OKB, and three random runs of 60 steps with three users. After every random step the contract must hold no coin, no position and no open approval.
- 17 browser steps on the real release build with its security rules, using a simulated wallet. They include the hostile coin, a price pushed during an approval, and X Layer being unreachable.

## Before taking public deposits

1. An independent audit of the exact source below. It is short, so this should be a small job.
2. A small deposit and withdrawal with a real OKX Wallet.
3. Source published on OKLink, so anyone can check the contract.
4. Hosting that doesn't add its own script to the page.
5. A public contact for reporting security problems.

Source reviewed (SHA-256 of `contracts/VelastraLadder.sol`): `cb3955504d3335ba9d53e9ab3f5fc90d2159dfc6bdcb67e9b6a2d722975e0a3b`
