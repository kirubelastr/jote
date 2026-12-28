# Jote

A wheel game for four players. People play online on their phones, or at a shop where a worker takes the bets and hands out printed tickets with a barcode. It uses free coins with no cash value.

**Play it:** https://jote.dawn-pine-4c11.workers.dev

![Three wheels spinning](v2/docs/game-spinning.jpg)

The game is in the [`v2`](v2) folder. The files next to it are the first prototype, kept only for reference.

| Read this | For |
|---|---|
| This page | What Jote is and how it works |
| [v2/README.md](v2/README.md) | Running it, putting it on Cloudflare, using the admin pages |
| [v2/ARCHITECTURE.md](v2/ARCHITECTURE.md) | The design, the safety rules and every file |

## Start it

You need [Node.js 24](https://nodejs.org) or newer.

    cd v2
    npm start                    the game, http://localhost:8080
    npm run admin -- abel        makes the owner "abel" and shows the password once

The admin site is http://localhost:8081.

## What it looks like

Screenshots use sample data.

| Result | On a phone |
|---|---|
| ![Result of a spin](v2/docs/game-result.jpg) | <img src="v2/docs/game-phone.jpg" alt="The game on a phone" width="260"> |

**Control desk:** choose who plays, take the bets, print the tickets, spin.
![Control desk](v2/docs/control-desk.jpg)

**Tickets:** scan a barcode to check and pay a ticket, or type to search. Filter by state, place and date.
![Tickets page](v2/docs/tickets.jpg)

| Click a row for its details | A printed ticket |
|---|---|
| ![Ticket details](v2/docs/ticket-details.jpg) | <img src="v2/docs/ticket.jpg" alt="Printed ticket with number and barcode" width="260"> |

**Money:** bets, payouts and house gain for any day.
![Money page](v2/docs/money.jpg)

## Tech stack

| Part | What it uses | Why |
|---|---|---|
| Language | TypeScript, plain JavaScript in the browser | One language everywhere. Types catch mistakes before the game runs |
| Game screen | HTML, CSS and Canvas 2D, no framework | Small and quick to open on a cheap phone |
| Sound | Web Audio | Clicks and tones are made in the browser. Only the cheer is a file |
| Server online | Cloudflare Workers | Nothing to look after, close to the players, has a free plan |
| Server on a computer | Node.js 24 | Runs the TypeScript files directly, no build step |
| Database | SQLite, in a Cloudflare Durable Object online and in a file on a computer | Real transactions, so a bet is saved completely or not at all |
| Fair results | HMAC-SHA256, plus public draws from drand | Anyone can check a spin afterwards |
| Admin passwords | scrypt | Only a scrambled copy is kept |
| Barcodes | JsBarcode, Code 128 | Works with normal shop scanners |
| Tests | Node's own test runner, and the real Cloudflare runtime | Same rules checked in both places |
| Going online | GitHub, then Cloudflare Workers Builds | A push to `main` puts the new version online |

The running game needs no npm packages. TypeScript and Wrangler are only used to check and deploy it.

## Architecture

```mermaid
flowchart LR
  P[Player's phone] --> G[Game address]
  B[Big screen in the shop] --> G
  A[Admin or cashier] --> D[Admin address]
  S[Barcode scanner] --> A
  G --> C[Game rules]
  D --> C
  C --> DB[(Database: coins, bets, tickets, admin record)]
  R[Public random draw, optional] --> C
```

On a computer, the two addresses are two ports of one program and the database is a file. On Cloudflare, they are two Workers in front of one Durable Object that holds the game and its database. The game rules are the same code in both.

| Folder | What is in it |
|---|---|
| `v2/src` | The game rules, coins, tickets, reports and admin rights. The same code runs in both places |
| `v2/cloudflare` | The two Workers and the Durable Object |
| `v2/public` | The game screen |
| `v2/admin` | The admin screen |
| `v2/scripts` | Start, add an admin, check every coin, speed test |
| `v2/test`, `v2/cloudflare/test` | The tests |
| `wrangler.jsonc`, `admin-site` | Settings Cloudflare uses to build the game and the admin site from GitHub |

The game and the admin site go online as two separate Workers. A problem with one build does not stop the other. The admin Worker has no database of its own: it uses the one inside the game, so `jote` must be online first. Cloudflare Access stands in front of the admin address and lets in only the emails you allow. The game address has no admin page.

How to deploy the game and the admin site, together or one at a time, is in [v2/README.md](v2/README.md#on-cloudflare).

## Database

The game makes its own tables on the first start. There is no database to set up and no database password, because the database has no address on the internet. Only the two Workers can reach it.

```mermaid
erDiagram
  accounts ||--o{ sessions : "signs in with"
  accounts ||--o{ bets : places
  accounts ||--o| seats : "sits in"
  accounts ||--o{ ledger : "coins from and to"
  tables ||--o{ seats : has
  tables ||--o{ rounds : spins
  rounds ||--o{ bets : settles
  bets ||--o| ticket_payouts : "paid at the desk"
  admins ||--o{ admin_sessions : "signs in with"
```

| Table | What it keeps |
|---|---|
| `accounts` | Players, the house, and the source of free coins, each with a balance |
| `ledger` | Every movement of coins. Each line is chained to the one before |
| `tables`, `seats` | Open tables and who sits where |
| `rounds` | Each spin: its result and the numbers needed to check it |
| `bets` | Each bet: seat, amount, prize and state |
| `ticket_payouts` | Paper tickets that were paid, once each |
| `sessions`, `admin_sessions` | Who is signed in. Only a hash of each key is kept |
| `admins`, `approvals` | Admins, their roles, and changes waiting for a second owner |
| `admin_log` | Everything admins did |
| `events` | Warnings and errors |
| `meta` | Settings such as the ticket signing key |

The database itself refuses to change or delete lines in `ledger`, `ticket_payouts` and `admin_log`, and refuses to change a finished bet. Amounts are whole coins, never decimals.

## How one spin works

```mermaid
sequenceDiagram
  participant P as Players
  participant G as Game
  participant D as Database
  G->>P: Shows the fingerprint of a secret number
  P->>G: Bets, each with its own random id
  G->>D: Moves the coins from player to house
  Note over G: Betting closes
  G->>G: Mixes the secret, the players' ids and a public draw
  G->>D: Saves the result and all prizes together
  G->>P: Shows the result and the secret, so anyone can check it
```

1. Online, a spin needs two players who bet, or an admin who starts it. The house plays every empty seat. The game opens in the demo, where nothing has to be typed and a demo player joins you. The switch at the top right changes to online play.
2. Three wheels show the result: **who** gets paid, in **what order**, and **how much**.
3. The wheels give back 93.75% of all bets over many spins. The house keeps 6.25%. Single days go up and down.

## How a shop ticket works

```mermaid
flowchart TD
  A[Cashier takes the bets] --> B[Tickets print with a number and barcode]
  B --> C[Cashier spins the wheels]
  C --> D[Customer brings the ticket back]
  D --> E{Cashier scans it}
  E -->|Won| F[Pay, press Mark as paid]
  E -->|Bets were cancelled| G[Give the coins back]
  E -->|Lost, already paid or not real| H[Do not pay]
  F --> I[Saved for good: who, when, how much]
  G --> I
```

A ticket's barcode ends in a secret signature, so nobody can make one up from a ticket number. Each ticket can be paid once, even if two cashiers scan it at the same moment.

## How it is kept safe

- Phones only send a seat and a bet. The server decides every result, and no admin page can choose one or change a balance.
- Every coin moves in a record that only grows. Each line is locked to the one before it, so a change is noticed and betting stops.
- Results cannot be predicted by players or admins. They can be checked afterwards by anyone.
- Admins have three roles. Once there are two owners, changing an owner needs both.
- Every sign-in, payment and change by an admin is recorded.

What this cannot stop: a person who controls the computer or the Cloudflare account controls the program itself. Give that access to as few people as possible.

Built with TypeScript, SQLite and plain browser code. Playing for real money would need a licence, age and identity checks, and an outside security review first.
