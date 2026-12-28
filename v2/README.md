# Jote

Needs Node.js 24 or newer. There is nothing to install.
It works without internet too: the public random draw is an extra that is skipped when it cannot be reached.

    npm start               run the game at http://localhost:8080
    npm run admin           make an admin and show the password once
    npm test                run every test
    npm run speed           measure speed on this computer
    npm run audit-ledger    check every coin and show the house result

The admin page is at http://localhost:8081 and only opens on the computer that runs the game. More admins:

    npm run admin -- sara cashier     control desk, spins and players
    npm run admin -- abel viewer      can only look

Logs are in `data/logs`, one file per day, kept for 30 days.

To put it online, run it behind an HTTPS proxy and see `.env.example`. The design is in `ARCHITECTURE.md`.
