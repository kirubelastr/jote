// Adds an admin or gives a new password:  npm run admin -- <name> [owner|cashier|viewer]
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { ADMIN_NAME, newPassword, saveAdmin } from '../src/admin.ts';
import { openStore } from '../src/node-db.ts';

const name = (process.argv[2] ?? 'owner').toLowerCase(), role = process.argv[3] ?? 'owner';
if (role !== 'owner' && role !== 'cashier' && role !== 'viewer') { console.error('The role must be owner, cashier or viewer'); process.exit(1); }
if (!ADMIN_NAME.test(name)) { console.error('Use 2 to 20 letters or numbers for the name'); process.exit(1); }
const dir = process.env.DATA_DIR || join(import.meta.dirname, '..', 'data');
mkdirSync(dir, { recursive: true });
const store = openStore(join(dir, 'game.db'));
const password = newPassword();
await saveAdmin(store, name, role, password);
store.db.close();
console.log(`\n  Admin page:  http://localhost:${process.env.ADMIN_PORT || 8081}\n  Name:        ${name} (${role})\n  Password:    ${password}\n\n  Write the password down now. It is not saved anywhere and cannot be shown again.\n`);
