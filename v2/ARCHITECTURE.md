# Jote: system design

A four-seat wheel game played with free coins. Up to four people share a table; the house plays every empty seat.

```
Phone browser ──HTTPS──> Proxy (Caddy / Cloudflare) ──> Supervisor ──> Game server (Node 24, TypeScript)
 draws the wheel          encryption, flood shield       restarts it      │ limits, sign-in, input checks
 never decides a result                                                   │ game rules, secure randomness
                                                                          ├─> SQLite file + hourly backups
                                                                          └─> drand public draws (optional extra)
```

The same game on Cloudflare:

```
Phone browser ──> Worker "jote" ────────┐ files, size and speed limits
                                       ├──> Durable Object "Jote": the whole game and its SQLite database
Admin browser ──> Worker "jote-admin" ─┘    one alarm starts the next spin or clean-up
```

`src/app.ts` is the game without a web server or disk. `src/server.ts` runs it on a computer, `cloudflare/game.ts` runs it on Cloudflare.

## Rules the design must never break

| Rule | How it is enforced |
|---|---|
| The browser never decides a result | It sends only seat, bet and a request id. Extra fields are ignored |
| Coins cannot appear or vanish | `Store.move` is the only way coins move, always from one account to another |
| A bet is charged once and paid once | Unique request id per bet; unique ledger line per payout |
| A paper ticket is paid once | Its code carries a secret signature, and the list of paid tickets allows each one a single time |
| No half-finished bet | Bet, result and payout are saved in database transactions, flushed to disk |
| Nobody can go below zero | Checked in the update and again by the database |
| The house can always pay | A bet is refused unless the house can cover the top prize on every open bet |
| No outside server can stop the game | The built-in randomizer can always finish a spin alone. A public draw is mixed in only when it answers in time |
| Results cannot be changed later | A secret is fingerprinted before betting and revealed after. The ledger is append-only and hash-chained |
| Secrets do not leak | The next secret never leaves the server, only its fingerprint. Session tokens are stored hashed. Unknown errors show a generic message |

## Files

| File | Job |
|---|---|
| `src/odds.ts` | Wheel slices and prizes. The only place the house edge is set |
| `src/fair.ts` | Secure random results that anyone can recompute |
| `src/beacon.ts` | Reads public draws from drand |
| `src/store.ts` | Database, ledger, audit |
| `src/games.ts` | Tables, seats, bets, spins, receipts |
| `src/app.ts` | The whole game behind one door: player sign-in, limits, routes |
| `src/server.ts` | Runs it on a computer: web servers, timers, backups |
| `src/node-db.ts` | SQLite in a file |
| `cloudflare/` | Runs it on Cloudflare: the two Workers, the Durable Object, their tests |
| `src/http.ts` | Shared web parts: headers, input checks, files |
| `src/desk.ts` | Control desk: a worker takes bets for four players, prints receipts and spins |
| `src/tickets.ts` | Checks paper tickets and pays each one once |
| `src/money.ts` | Coins per day, compared with the ledger |
| `src/admin.ts` | Admin side: sign-in, roles, reports, approvals |
| `src/log.ts`, `src/tracker.ts` | Log files, live health numbers |
| `admin/` | Admin screen. `barcode.js` is JsBarcode, copied from the first Jote |
| `public/` | Game screen. `wheel.js` draws the three wheels, `motion.js` decides how they turn, `verify.js` repeats the server's maths in the browser |
| `scripts/` | Start and restart, ledger audit, speed test |

## Wheels and odds

Every slice on a wheel is the same size and equally likely. Similar prizes are spread around the wheel. The player wheel has 12 slices: six pairs, four threes and two with all four players. Each of the three prize lists adds up to 600 tenths over 16 slices, so players get back 93.75% and the house keeps 6.25%. With equal slices a prize of 30x or 40x would land once in 16 spins and lose money, so the top prize is 10x. Change `VERSION` in `src/odds.ts` whenever the lists change.

## One spin

1. The table shows the fingerprint of the next secret.
2. Players bet. Coins move to the house at once.
3. One bet alone waits for a second player and can be cancelled; an admin can also start that table. The demo has its own closed tables: a person who tries it plays with a demo player that bets coins from the mint, and whose random id is not used in the result. Demo and online players can never sit at one table. Once two players have bet, betting closes 15 seconds after everyone seated has bet, at once when all four seats have bet, and 75 seconds later at most. The next public draw is chosen by number, 1 to 4 seconds ahead. The wheel turns while it waits. If the network is known to be down, it spins at once.
4. The result comes from the secret, the players' random ids and the public draw if there is one, mixed together. Payouts are saved in the same transaction.
5. Phones show the result and reveal the secret. "Check the last spin" repeats the maths and reads the public draw straight from drand.

## Public draws and blockchain

drand is a randomness network run jointly by independent organisations; blockchains such as Filecoin use it. It has no coin, fee or wallet. The server checks that each draw matches its signature's hash, but does not verify the signature mathematically (that needs an extra library). A false draw still could not be used to pick a winner, because the server's secret stays hidden until after the spin, and players' phones compare the draw with the network.

With a public draw, not even the house can know a result early. Without one, the result is still fixed by a secret locked before betting plus the players' random ids, so it cannot be changed, but someone running the server could work it out once the bets are in. Because a dishonest operator could block the public network on purpose, each spin records whether a draw was used, and players see it under "Check the last spin".

Coins and receipts are not on a blockchain. They are in the hash-chained ledger.

## Admin page

It never shares an address with the game. On a computer it only answers on that computer; to use it from elsewhere, use a VPN or an SSH tunnel. On Cloudflare it has its own address, which should sit behind Cloudflare Access.

- **Roles:** viewers look, cashiers also run the control desk, pay tickets and start waiting online tables, owners also pause betting and block players.
- **No one person in control:** once two owners have signed in, making, changing or removing an owner needs both. A password made by someone else works only until its user chooses their own. Until there is a second owner, the first one controls all admins.
- **Tickets:** a barcode scanner types the code. A ticket shows as won, lost, not spun, cancelled, already paid or not real. Paying writes who, when and how much, and that line can never be changed.
- **Money:** any day or range up to a year: bet, paid out, house gain, online and desk apart, tickets paid and still to pay. A bet counts on the day of its spin. Every amount is compared with the ledger. Everything in the demo is shown apart and not counted. The house balance does include it.
- **No power over results:** there is no way to choose a result or change a player's balance. Control desk players are topped up to exactly their bet from the mint and emptied before the next one, all in the ledger.
- **Sign-in:** passwords are stored as scrypt hashes, five tries then a wait, sessions end after 8 hours or 30 minutes without use. Requests from other websites or host names are refused.
- **Record:** every sign-in and action goes to an append-only table.
- **Big screen:** `/?watch=<desk code>` on the game's address shows the control desk's table and nothing else.

## Logs and tracking

`data/logs` holds one JSON line per spin, change, refusal, slow request, warning and error, at most 100 MB a day for 30 days. Passwords, session keys, secrets and network addresses are never logged; visitors appear as a code that changes at every start. Every answer carries an `X-Request-Id` that matches its log line. Warnings and errors, including ones from players' screens, also show on the admin page.

## When something fails

- **Connection drops:** the phone retries with the same request id, so it is never charged twice.
- **Server crashes:** the supervisor restarts it, and bets left open are spun within about a second.
- **drand is down or slow:** the server tries two relays for 4 seconds, then finishes with the built-in randomizer. For the next minute it does not wait at all, then it tries again.
- **Ledger does not add up at start:** all betting is locked until someone looks at it (`npm run audit-ledger`).
- **Cloudflare restarts the game:** the Worker asks again, and the alarm carries on with waiting spins. At each start the newest 500 ledger lines are checked; an owner can check every coin on the Today page.
- **Disk is lost:** restore the newest file in `data/backups`. Copy backups to another machine too.

## Limits to know about

- All coins come from one house, so one process (or one Durable Object) handles every bet.
- Whoever controls the computer, or the Cloudflare account, controls the program itself. Approvals protect against admins, not against that person. Protect that account with two-step sign-in and give it to as few people as possible.
- Results cannot be predicted by players or admins, but the odds and the way results are made are public on purpose: that is how players can check the game is fair.
- Guests sign in with a key kept in their browser. Clearing the browser loses the account.
- There are no payments. Real-money play needs a licence, identity and age checks, and an outside security review first.
