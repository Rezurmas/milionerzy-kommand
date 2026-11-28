'use strict';
// Zakłada konto organizatora albo zmienia hasło istniejącego.
// Użycie: npm run create-admin -- <login> <hasło>
const config = require('../server/config');
const dbModule = require('../server/db');
const auth = require('../server/auth');

async function main() {
  const [login, password] = process.argv.slice(2);
  if (!login || !password) {
    console.error('Użycie: npm run create-admin -- <login> <hasło>');
    process.exit(2);
  }
  const problem = auth.checkCredentials(login, password);
  if (problem) { console.error(problem); process.exit(2); }

  const db = dbModule.open(config.dbFile);
  const ctx = { config, db };
  try {
    const user = db.users.byLogin(login);
    if (user) {
      await auth.setPassword(ctx, user.id, password);
      console.log(`Zmieniono hasło konta „${login}” (stare sesje wylogowane). Baza: ${config.dbFile}`);
    } else {
      await auth.createUser(ctx, login, password);
      console.log(`Założono konto „${login}” z przykładowym zestawem. Baza: ${config.dbFile}`);
    }
  } finally {
    db.close();
  }
}

main().catch((e) => { console.error(e.message || e); process.exit(1); });
