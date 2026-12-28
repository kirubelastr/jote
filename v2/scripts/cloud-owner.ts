// Makes the first owner on Cloudflare, or gives the owner a new password:  npm run cloud:owner -- <name>
// Add the word paste to get the value to paste in the Cloudflare website, without signing in here.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { ADMIN_NAME, makePassword, newPassword } from '../src/admin.ts';

const name = (process.argv[2] ?? 'owner').toLowerCase();
if (!ADMIN_NAME.test(name)) { console.error('Use 2 to 20 letters or numbers for the name'); process.exit(1); }
const root = join(import.meta.dirname, '..'), password = newPassword(), value = `${name}:${await makePassword(password)}`;
if (process.argv[3] === 'paste') {
  console.log(`\n  In Cloudflare open the Worker jote, Settings, Variables and Secrets, Add.\n  Type:   Secret\n  Name:   OWNER\n  Value:  ${value}`);
} else {
  const { status } = spawnSync(process.execPath, [join(root, 'node_modules/wrangler/bin/wrangler.js'), 'secret', 'put', 'OWNER'],
    { cwd: root, input: value, stdio: ['pipe', 'inherit', 'inherit'] });
  if (status !== 0) { console.error('Cloudflare did not accept it. Sign in with: npx wrangler login'); process.exit(1); }
}
console.log(`\n  Name:      ${name} (owner)\n  Password:  ${password}\n\n  Write the password down now. Only a scrambled copy is kept, so it cannot be shown again.\n`);
