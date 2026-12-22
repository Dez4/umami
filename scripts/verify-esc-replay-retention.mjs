// Isolated PostgreSQL verification. Does not load .env or connect to a server.
// Supply an existing @electric-sql/pglite module URL via PGLITE_MODULE_URL if it
// is not installed locally. Only in-memory fictitious fixtures are created.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import ts from 'typescript';

const { PGlite } = await import(process.env.PGLITE_MODULE_URL || '@electric-sql/pglite');
const db = new PGlite();
const nodeRequire = createRequire(import.meta.url);
async function loadSource(relativePath, dependencies) {
  const source = await readFile(new URL(relativePath, import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  }).outputText;
  const module = { exports: {} };
  new Function('module', 'exports', 'require', compiled)(module, module.exports, name => {
    if (Object.hasOwn(dependencies, name)) return dependencies[name];
    if (name.startsWith('node:')) return nodeRequire(name);
    throw new Error(`Unexpected dependency: ${name}`);
  });
  return module.exports;
}
const policy = await loadSource('../src/lib/esc-replay-policy.ts', {
  '@/lib/db': { isRelationalOnly: () => true },
  '@/lib/recorder': { getRecorderConfig: x => x },
});
let failBookmarkDelete = false;
const prisma = {
  client: {
    $executeRaw(strings, ...params) {
      const sql = strings.reduce((all, part, index) => all + (index ? `$${index}` : '') + part, '');
      return { sql, params };
    },
    $transaction: operations =>
      db.transaction(async tx => {
        const results = [];
        for (const { sql, params } of operations) {
          if (failBookmarkDelete && sql.includes('DELETE FROM session_replay_saved'))
            throw new Error('Fictitious SQL failure');
          results.push((await tx.query(sql, params)).affectedRows);
        }
        return results;
      }),
  },
};
const { purgeExpiredEscReplays } = await loadSource('../src/queries/prisma/escReplayRetention.ts', {
  '@/lib/db': { isRelationalOnly: () => true },
  '@/lib/esc-replay-policy': policy,
  '@/lib/prisma': prisma,
});
const esc = policy.ESC_REPLAY_WEBSITE_ID;
const other = '22222222-2222-4222-8222-222222222222';
const now = new Date('2026-12-22T04:17:00Z');
const cutoff = '2026-12-15T04:17:00Z';
const old = '2026-12-15T04:16:59Z';
const fresh = '2026-12-15T04:17:01Z';

await db.exec(`
  CREATE TABLE session_replay (id text, website_id uuid, visit_id text, created_at timestamptz);
  CREATE TABLE session_replay_saved (id text, website_id uuid, visit_id text, created_at timestamptz);
  CREATE TABLE website_event (id text, website_id uuid);
`);
const chunks = [
  ['old', esc, 'old', old],
  ['boundary', esc, 'boundary', cutoff],
  ['null', esc, 'null', null],
  ['mixed-old', esc, 'mixed', old],
  ['mixed-fresh', esc, 'mixed', fresh],
  ['fresh', esc, 'fresh', fresh],
  ['other-old', other, 'other', old],
];
const bookmarks = [
  ['recent-save-of-old', esc, 'old', fresh],
  ['boundary', esc, 'boundary', cutoff],
  ['null', esc, 'null', null],
  ['mixed', esc, 'mixed', fresh],
  ['fresh', esc, 'fresh', fresh],
  ['orphan', esc, 'missing', fresh],
  ['other-old', other, 'other', old],
];
for (const record of chunks)
  await db.query('INSERT INTO session_replay VALUES ($1,$2,$3,$4)', record);
for (const record of bookmarks)
  await db.query('INSERT INTO session_replay_saved VALUES ($1,$2,$3,$4)', record);
await db.query('INSERT INTO website_event VALUES ($1,$2),($3,$4)', [
  'esc-aggregate',
  esc,
  'other-aggregate',
  other,
]);
const first = await purgeExpiredEscReplays(now);
assert.deepEqual(first, { chunks: 4, bookmarks: 4, cutoff: new Date(cutoff).toISOString() });
const ids = async table =>
  (await db.query(`SELECT id FROM ${table} ORDER BY id`)).rows.map(row => row.id);
assert.deepEqual(await ids('session_replay'), ['fresh', 'mixed-fresh', 'other-old']);
assert.deepEqual(await ids('session_replay_saved'), ['fresh', 'mixed', 'other-old']);
assert.deepEqual(await ids('website_event'), ['esc-aggregate', 'other-aggregate']);
const second = await purgeExpiredEscReplays(now);
assert.equal(second.chunks, 0);
assert.equal(second.bookmarks, 0);

await db.query('INSERT INTO session_replay VALUES ($1,$2,$3,$4)', [
  'rollback-test',
  esc,
  'rollback',
  old,
]);
failBookmarkDelete = true;
await assert.rejects(purgeExpiredEscReplays(now), /Fictitious SQL failure/);
assert((await ids('session_replay')).includes('rollback-test'));
const report = {
  database: 'PGlite PostgreSQL, memory only',
  productionAccess: false,
  verified: [
    '7-day UTC boundary',
    'server-created timestamps',
    'null timestamp deletion',
    'saved replay expiry',
    'orphan bookmark deletion',
    'mixed fresh/expired visit',
    'other website preservation',
    'aggregate preservation',
    'idempotency',
    'transaction rollback',
  ],
  firstCleanup: first,
  repeatedCleanup: second,
  result: 'PASS',
};
if (process.env.RETENTION_REPORT_PATH)
  await writeFile(process.env.RETENTION_REPORT_PATH, `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report, null, 2));
await db.close();
