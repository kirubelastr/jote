# Jote

A wheel game for four players. People play online on their phones, or at a shop where a worker takes the bets and hands out printed tickets with a barcode. It uses free coins with no cash value.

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

## How the parts fit together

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
