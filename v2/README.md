# Jote

A wheel game for four players with free coins, a control desk that prints and scans tickets, and an admin site. It runs on a computer or on Cloudflare with the same rules, odds and tests.

## On this computer

Needs Node.js 24 or newer. There is nothing to install, and it works without internet: the public random draw is an extra.

    npm start                         run the game at http://localhost:8080
    npm run admin -- abel             make the owner "abel" and show the password once
    npm test                          run every test
    npm run speed                     measure speed on this computer
    npm run audit-ledger              check every coin and show the house result

The admin site is http://localhost:8081 and only opens on the computer that runs the game. Add the other admins there, on the Admins page. Running `npm run admin` again for the same name gives a new password. Logs are in `data/logs`, kept for 30 days.

To put this version online, run it behind an HTTPS proxy and see `.env.example`.

## Using the admin site

| Page | What it is for | Who |
|---|---|---|
| Control | Take shop bets, print tickets, spin, start waiting online tables | Cashier, owner |
| Tickets | Scan and pay tickets, search and filter every bet | Paying: cashier, owner. Looking: everyone |
| Money | Bets, payouts, house gain and tickets paid, for any day or range | Everyone |
| Today | Live numbers and system health. Pause betting and check every coin | Everyone. Buttons: owner |
| Players, Spins | Find a player or a spin. Block a player | Everyone. Blocking: owner |
| Problems, Admin record | Warnings, and everything admins did | Everyone |
| Admins | Add, change and remove admins | Owner |

**One round at the desk**

1. On **Control**, choose which of the four players play and the bet, then press **Take bets**.
2. Print the tickets and hand them out. **Open big screen** shows the wheels on a second screen.
3. Press **Spin**.
4. When a customer comes back, open **Tickets** and scan the ticket. Pay only when it says so, then press **Mark as paid**.

**Barcode scanner:** any USB or Bluetooth scanner that types like a keyboard works, set to a normal English keyboard and Code 128. There is nothing to install.

**Searching:** type a ticket, transaction or spin number, a player name or a table code. One number can match more than one of these, so all matches are shown. Click a row to see the bet and each of its transactions. The list never shows a ticket's full code, so nobody can mark a ticket as paid without having the paper.

**Cancelled bets:** scan each ticket afterwards to give its coins back.

**Money page:** a bet counts on the day of its spin. "Paid out" is what players won. "Tickets paid" is what cashiers have handed over, which can be on a later day. "Still to pay" is won but not collected.

**Second owner:** add one on the Admins page. From then on no single owner can make, change or remove an owner. The other owner approves on the same page within a day.

## On Cloudflare

You need a Cloudflare account. You do not need a separate database or any API key: the database is inside the game's Durable Object and is made on the first start. Cloudflare's D1 page stays empty. To see the tables, open Durable Objects, `jote_Jote`, Data Studio. Only look there: a change made by hand breaks the coin records. Cloudflare can restore this database to any time in the last 30 days.

    npm install
    npx wrangler login                sign in to your own account
    npm run cloud:deploy              put the game and the admin site online
    npm run cloud:owner -- abel       make the owner "abel" and show the password once

The game's `/admin` address only sends you on to the admin site. Its target is in `public/_redirects`.

You get two addresses: `jote.<you>.workers.dev` for players and `jote-admin.<you>.workers.dev` for admins. The computer version and the Cloudflare version have separate players and coins.

**Automatic updates from GitHub.** In the Cloudflare dashboard, open Workers & Pages, choose Create, connect this repository, and name the Worker `jote`. Leave the root directory and the build command empty, keep `npx wrangler deploy` as the deploy command and `main` as the branch. For the admin site, make a second Worker named `jote-admin` from the same repository, with the root directory `admin-site` and everything else as it is. Turn off builds for other branches in both. Put `jote` online first, because the admin site needs it. After that, each push to `main` puts the new version online by itself.

- **Protect the admin address.** Turn on Cloudflare Access for `jote-admin`, so only the emails you choose can reach the sign-in page.
- **Not signed in on this computer?** `npm run cloud:owner -- abel paste` shows the value to paste in the Cloudflare website instead.
- **The only secret** is `OWNER`, the first owner's name and scrambled password. `npm run cloud:owner` sets it. Running it again resets a lost owner password.
- **Settings** are in `wrangler.jsonc`: `CLOCK_MINUTES` decides when a day starts (180 is Ethiopia). Set `GAME_URL` if the game gets its own domain.
- **Going back in time:** Cloudflare can restore the database to any minute of the last 30 days.
- **Tests in Cloudflare's own runtime,** without publishing: `npm run cloud:test`. Types: `npm run types`.

**Free plan:** it runs there, and stops until midnight UTC after 100,000 requests in a day. One player online for an hour uses roughly 3,000 to 4,000, an open control desk 1,800, and a big screen about 2,500 or more. That is enough for testing or one quiet shop. For real use take the paid plan.
