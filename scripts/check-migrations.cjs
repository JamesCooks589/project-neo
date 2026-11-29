// Fails when the Drizzle schema has changes without a committed migration.
const { spawnSync } = require('node:child_process');
const { resolve } = require('node:path');

const workspace = resolve(__dirname, '../packages/sqlite-store');
const generate = spawnSync(
  process.execPath,
  [process.env.npm_execpath, 'run', 'db:generate'],
  { cwd: workspace, encoding: 'utf8' },
);
if (generate.status !== 0) {
  process.stderr.write(generate.stdout + generate.stderr);
  process.exit(generate.status ?? 1);
}
const status = spawnSync(
  'git',
  ['status', '--porcelain', '--untracked-files=all', '--', 'drizzle'],
  { cwd: workspace, encoding: 'utf8' },
);
if (status.status !== 0) {
  process.stderr.write(status.stderr);
  process.exit(1);
}
if (status.stdout.trim() !== '') {
  process.stderr.write(
    'The database schema changed without a committed migration:\n' +
      status.stdout +
      'Run npm run db:generate and commit the result.\n',
  );
  process.exit(1);
}
console.log('Database migrations match the schema.');
