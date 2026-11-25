import { Umzug, SequelizeStorage } from 'umzug';
import { sequelize } from './sequelize.js';
import * as initial from './migrations/001-initial-schema.js';
import * as cognito from './migrations/002-cognito-sessions.js';
import * as documents from './migrations/003-document-uploads.js';

export const migrator = new Umzug({
  migrations: [
    { name: '001-initial-schema', ...initial },
    { name: '002-cognito-sessions', ...cognito },
    // Explicit registration makes this migration work in both tsx and compiled JS.
    // Already recorded migrations are skipped; app startup does not alter tables.
    { name: '003-document-uploads', ...documents },
  ],
  context: sequelize.getQueryInterface(),
  storage: new SequelizeStorage({ sequelize }),
  logger: undefined,
});

export async function migrate() {
  await sequelize.authenticate();
  return migrator.up();
}
