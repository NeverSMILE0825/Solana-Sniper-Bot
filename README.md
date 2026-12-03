# Pump.fun simulation bot

This bot watches new Pump.fun coins and simulates entries with hard safety gates. It does not send transactions. `LIVE=true` is ignored.

Run it for more than 7 days. The report is the result: wallet PnL per coin, fees, slippage, and the live-unlock checklist. Passing that checklist still does not send an order.

## Run

1. Copy `.env.example` to `.env`.
2. Set `RPC_URL` to a Solana RPC that supports websocket program logs. The public RPC drops those logs.
3. Install and start:

```bash
npm install
npm test
npm run sim
```

Leave `npm run sim` running. Ctrl+C sells every simulated position on the latest curve and writes the report.

`MODE` in `.env` selects the rule set. `conservative` is the default: age, buyer, and holder gates stay tight, and mayhem coins are skipped. `scalping` papers an average of 0.5 SOL, more when the bid is thick and less when it is thin, and only after a coin is already up from its create price. Sells clip out: a winner keeps a runner, and a loser is reduced before the hard stop. Each open, clip, and close is written to `data/bot.log` with the confidence score. It does not read mint authorities or holder lists first, because those account calls overwhelm a public RPC; the trade row says the account check was skipped. Each position and skip is tagged with the mode. In scalping mode the same feed also papers three smaller books from `Solana_Three_Sniper_Bots_Cursor_Spec.md`: Selective (0.05 SOL), Scalper (0.02 SOL), and Launch (0.01 SOL). Those three are experiments for comparison. They are not recovered settings from any wallet, and they do not send transactions. The desk shows Mine beside those three. Click a card to filter the book, the skip list, and the activity tape. Switching mode means stopping the process and starting it again. The journal keeps both sessions.

While it is running, open the monitor:

```bash
npm run dashboard
```

Then open http://127.0.0.1:8787. `npm run report` still prints the same numbers in the terminal.

Creating `data/KILL` also stops the process.

## Where the numbers are

- `data/report.txt` is the readable report, rewritten about once a minute.
- `data/report.json` is the same report, including the equity curve.
- `data/trades.csv` is one row per coin, with prices, fees, PnL, and every fill.
- `data/journal.jsonl` is the audit log. Deleting it resets uptime and the trade count.

Uptime is time the process was actually running. A gap while it is stopped does not count. A crash counts only through the last heartbeat.

## What the PnL is

Wallet PnL is SOL spent minus SOL received. The curve fee is already inside those amounts. Each buy and sell also subtracts the configured priority fee.

The buy uses the pump.fun `buyExactSolIn` formula. The sell uses the constant-product output minus the fee. Until a live trade on that coin reports a fee, the fee is 0.95% protocol plus 0.30% creator. After that, the reported fee is used.

Entries wait at least 60 seconds, then wait two more slots (or up to 3 seconds) and fill behind the next trade. A shadow curve keeps our own impact and then follows later reserve changes. Open PnL is what a sell of the remaining tokens would return on that shadow curve.

Stops and targets use that wallet PnL. The default path is a hard stop at -15%, sell half at +25%, sell another 30% of the original size at +50%, and trail the rest by 10% from the peak. Positions also exit on a dev sell, a lead-buyer sell, a single sell over 20% of the curve, graduation, or 15 minutes.

## What it skips

It only considers coins created while it is watching, paired with SOL. It skips mayhem mode, mint or freeze authority, dangerous Token-2022 extensions, bundled create-slot buys, a top holder over 10%, thin trading, and curve progress outside 15–70%. One buy per coin. Default size is 0.05 SOL, at most 2 positions, and new entries stop for the UTC day after 0.1 SOL of simulated loss.
