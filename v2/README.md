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

You get two addresses. The computer version and the Cloudflare version have separate players and coins.

### The two Workers

| | Game | Admin |
|---|---|---|
| Worker | `jote` | `jote-admin` |
| Address | `jote.<you>.workers.dev` | `jote-admin.<you>.workers.dev` |
| Who can open it | Everyone | Only the emails allowed in Cloudflare Access, then an admin name and password |
| Screens | `v2/public` | `v2/admin` |
| Worker code | `v2/cloudflare/game.ts` | `v2/cloudflare/admin.ts` |
| Settings | `v2/wrangler.jsonc`, and `wrangler.jsonc` for GitHub | `v2/wrangler.admin.jsonc`, and `admin-site/wrangler.jsonc` for GitHub |
| Database and rules | Holds them | Has none, it asks `jote` |
| Secret | `OWNER` | None |

They are separate so that the public address has no admin pages to attack, and the admin address can be locked without touching the game. The game address has no `/admin` page: it answers "Not found".

### Deploy from GitHub

This is the normal way. Each push to `main` builds both Workers, and one failed build does not stop the other. To set it up, open Workers & Pages in the Cloudflare dashboard, choose Create and connect this repository, once for each Worker. Make `jote` first, because the admin site needs it.

| Setting | Game | Admin |
|---|---|---|
| Worker name | `jote` | `jote-admin` |
| Root directory | empty | `admin-site` |
| Build command | empty | empty |
| Deploy command | `npx wrangler deploy` | `npx wrangler deploy` |
| Branch | `main` | `main` |
| Builds for other branches | off | off |

### Deploy one of them by hand

Run these in the `v2` folder. `npx wrangler whoami` shows which Cloudflare account they will use.

    npm run cloud:game                put only the game online
    npm run cloud:admin               put only the admin site online
    npm run cloud:deploy              put both online, the game first

| You changed | Deploy |
|---|---|
| The game screen, `v2/public` | Game |
| The admin screen, `v2/admin` | Admin |
| Rules, coins, tickets, reports or admin rights, `v2/src` | Game, because the rules and the database are there |
| Both a rule and the admin screen that shows it | Both, the game first |

To go back to an older version, open the Worker in the dashboard, then Deployments, and choose Rollback. This changes the code and not the database.

**Never delete the Worker `jote`.** It holds every player and coin. `jote-admin` holds no data and can be made again.

### Lock the admin address

Cloudflare Access asks for an email and sends a code to it before anyone sees the admin site. After that comes the normal admin sign-in.

1. Open Workers & Pages, `jote-admin`, Access, and choose Protect this Worker behind Access.
2. Choose All traffic, and allow only the emails of your admins.

To let in a cashier or another admin, open Zero Trust, Access controls, Policies, and add their email to the allowed list. Then make their admin name on the Admins page. Do both, and undo both when they leave. An Access sign-in lasts 24 hours. If an open page then stops answering, open it again.

### Good to know

- **Not signed in on this computer?** `npm run cloud:owner -- abel paste` shows the value to paste in the Cloudflare website instead.
- **The only secret** is `OWNER`, the first owner's name and scrambled password. `npm run cloud:owner` sets it. Running it again resets a lost owner password.
- **Settings** are in `wrangler.jsonc`: `CLOCK_MINUTES` decides when a day starts (180 is Ethiopia). Set `GAME_URL` if the game gets its own domain.
- **Going back in time:** Cloudflare can restore the database to any minute of the last 30 days.
- **Tests in Cloudflare's own runtime,** without publishing: `npm run cloud:test`. Types: `npm run types`.

**Free plan:** it runs there, and stops until midnight UTC after 100,000 requests in a day. One player online for an hour uses roughly 3,000 to 4,000, an open control desk 1,800, and a big screen about 2,500 or more. That is enough for testing or one quiet shop. For real use take the paid plan.
