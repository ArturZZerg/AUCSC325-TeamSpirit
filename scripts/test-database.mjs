import { spawnSync } from 'node:child_process';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptPath = fileURLToPath(import.meta.url);
const rootDirectory = path.dirname(path.dirname(scriptPath));
const apiDirectory = path.join(rootDirectory, 'apps', 'api');
const postgresImage = 'postgres:17-alpine';
const postgresUser = 'campusflow';
const postgresPassword = 'campusflow_test_only';
const postgresDatabase = 'campusflow_test';

const npmExecutable = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const npxExecutable = process.platform === 'win32' ? 'npx.cmd' : 'npx';

const run = (executable, args, options = {}) => {
  const needsWindowsShell = process.platform === 'win32' && (executable === npmExecutable || executable === npxExecutable);
  const result = spawnSync(executable, args, { cwd: rootDirectory, stdio: 'inherit', shell: needsWindowsShell, ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${executable} ${args.join(' ')} exited with status ${result.status ?? 'unknown'}`);
};

const output = (executable, args) => {
  const result = spawnSync(executable, args, { cwd: rootDirectory, encoding: 'utf8', shell: false });
  if (result.error) throw result.error;
  return result.status === 0 ? result.stdout.trim() : '';
};

const wait = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
const posixPath = value => value.split(path.sep).join('/');

/** Find suites that opt into the repository's DATABASE_URL guard. */
export async function findDatabaseTestFiles(directory = apiDirectory) {
  const entries = await readdir(path.join(directory, 'test'), { withFileTypes: true });
  const databaseMarker = /databaseSuite|withDatabase|process\.env\.DATABASE_URL|new PrismaClient\s*\(/;
  const files = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.spec.ts')) continue;
    const file = path.join(directory, 'test', entry.name);
    if (databaseMarker.test(await readFile(file, 'utf8'))) files.push(posixPath(path.join('test', entry.name)));
  }
  return files.sort();
}

const containerName = `campusflow-db-test-${process.pid}`;

async function main() {
  const forwardedJestArguments = process.argv.slice(2);
  const environment = {
    ...process.env,
    DATABASE_URL: 'placeholder',
  };
  let started = false;
  try {
    run('docker', [
      'run', '--detach', '--rm', '--name', containerName,
      '--env', `POSTGRES_USER=${postgresUser}`,
      '--env', `POSTGRES_PASSWORD=${postgresPassword}`,
      '--env', `POSTGRES_DB=${postgresDatabase}`,
      '--publish', '127.0.0.1::5432', postgresImage,
    ]);
    started = true;

    let port;
    for (let attempt = 0; attempt < 30 && !port; attempt += 1) {
      const mapping = output('docker', ['port', containerName, '5432/tcp']);
      port = mapping.match(/:(\d+)$/)?.[1];
      if (!port) await wait(1000);
    }
    if (!port) throw new Error('PostgreSQL did not publish a host port.');

    for (let attempt = 0; attempt < 30; attempt += 1) {
      const ready = spawnSync('docker', ['exec', containerName, 'pg_isready', '-U', postgresUser, '-d', postgresDatabase], { cwd: rootDirectory, stdio: 'ignore', shell: false });
      if (ready.status === 0) break;
      if (attempt === 29) throw new Error('PostgreSQL did not become ready within 30 seconds.');
      await wait(1000);
    }

    environment.DATABASE_URL = `postgresql://${postgresUser}:${postgresPassword}@127.0.0.1:${port}/${postgresDatabase}`;
    run(npmExecutable, ['run', 'db:generate'], { env: environment });
    run(npmExecutable, ['run', 'db:migrate'], { env: environment });

    const databaseTests = await findDatabaseTestFiles();
    if (!databaseTests.length) throw new Error('No database-backed API test suites were found.');
    console.log(`Running ${databaseTests.length} database-backed API test suites.`);
    run(npxExecutable, ['jest', '--runInBand', ...databaseTests, ...forwardedJestArguments], { cwd: apiDirectory, env: environment });
  } finally {
    if (started) {
      const cleanup = spawnSync('docker', ['rm', '--force', containerName], { cwd: rootDirectory, stdio: 'inherit', shell: false });
      if (cleanup.status !== 0) console.error(`Warning: could not remove disposable container ${containerName}.`);
    }
  }
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (invokedPath === scriptPath) {
  main().catch(error => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; });
}
