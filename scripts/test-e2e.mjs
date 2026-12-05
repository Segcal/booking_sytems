import 'reflect-metadata';
import EmbeddedPostgres from 'embedded-postgres';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
async function stopDatabase(database, directory) {
  if (process.platform === 'win32' && database.process) {
    // pg_ctl asks the postmaster to stop all children; force-killing the parent can orphan them on Windows.
    const { pg_ctl: control } = await import('@embedded-postgres/windows-x64');
    const command = spawn(
      control,
      ['-D', resolve(directory, 'db'), 'stop', '-m', 'fast', '-w'],
      { windowsHide: true, stdio: 'ignore' },
    );
    const [code] = await once(command, 'exit');
    if (code !== 0)
      throw new Error('Failed to stop the temporary PostgreSQL server');
    database.process = undefined;
  } else await database.stop();
}
async function freePort() {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  await new Promise((done) => server.close(done));
  return port;
}

await mkdir('tmp', { recursive: true });
const directory = await mkdtemp(resolve('tmp', 'booking-e2e-'));
let postgres, api, smtp;
let output = '';
try {
  let databaseUrl = process.env.TEST_DATABASE_URL;
  if (!databaseUrl) {
    console.log('Starting isolated PostgreSQL test server...');
    const port = await freePort();
    const password = randomBytes(24).toString('hex');
    postgres = new EmbeddedPostgres({
      databaseDir: resolve(directory, 'db'),
      user: 'postgres',
      password,
      port,
      persistent: true,
      autoRehydrateSymlinks: true,
      initdbFlags: ['--encoding=UTF8', '--locale=C'],
      postgresFlags: ['-h', '127.0.0.1'],
      onLog: () => {},
      onError: () => {},
    });
    await postgres.initialise();
    await postgres.start();
    await postgres.createDatabase('booking_test');
    databaseUrl = `postgresql://postgres:${password}@127.0.0.1:${port}/booking_test`;
  }
  const port = await freePort();
  const env = {
    ...process.env,
    NODE_ENV: 'test',
    PORT: String(port),
    DATABASE_URL: databaseUrl,
    JWT_SECRET: randomBytes(48).toString('base64url'),
    MAIL_TRANSPORT: 'file',
    MAIL_DIRECTORY: resolve(directory, 'mail'),
    FRONTEND_URL: 'http://localhost:5173',
    CORS_ORIGINS: 'http://localhost:5173',
    THROTTLE_LIMIT: '10000',
    TEST_API_URL: `http://127.0.0.1:${port}`,
    TEST_MAIL_DIRECTORY: resolve(directory, 'mail'),
    TEST_DATABASE_URL: databaseUrl,
  };
  if (process.argv.includes('--production')) {
    // A loopback SMTP receiver exercises the real transport without sending external mail.
    await mkdir(env.TEST_MAIL_DIRECTORY, { recursive: true });
    smtp = createServer((socket) => {
      socket.setEncoding('utf8');
      socket.write('220 localhost ESMTP booking-test\r\n');
      let buffer = '',
        message = '',
        inData = false,
        pending = Promise.resolve();
      socket.on('data', (chunk) => {
        buffer += chunk;
        pending = pending
          .then(async () => {
            while (buffer.includes('\r\n')) {
              const index = buffer.indexOf('\r\n'),
                line = buffer.slice(0, index);
              buffer = buffer.slice(index + 2);
              if (inData) {
                if (line === '.') {
                  await writeFile(
                    resolve(env.TEST_MAIL_DIRECTORY, `${randomUUID()}.eml`),
                    message,
                  );
                  message = '';
                  inData = false;
                  socket.write('250 2.0.0 queued\r\n');
                } else message += `${line.replace(/^\.\./, '.')}\r\n`;
              } else if (/^(EHLO|HELO)/i.test(line))
                socket.write('250-localhost\r\n250 SIZE 1048576\r\n');
              else if (/^DATA/i.test(line)) {
                inData = true;
                socket.write('354 Send message\r\n');
              } else if (/^QUIT/i.test(line)) socket.end('221 Bye\r\n');
              else socket.write('250 OK\r\n');
            }
          })
          .catch(() => socket.destroy());
      });
    });
    smtp.listen(0, '127.0.0.1');
    await once(smtp, 'listening');
    Object.assign(env, {
      NODE_ENV: 'production',
      MAIL_TRANSPORT: 'smtp',
      SMTP_HOST: '127.0.0.1',
      SMTP_PORT: String(smtp.address().port),
      SMTP_SECURE: 'false',
      SMTP_USER: '',
      SMTP_PASSWORD: '',
    });
  }
  process.env.DATABASE_URL = databaseUrl;
  console.log('Applying database migrations...');
  const source = require('../dist/database/data-source.js').default;
  await source.initialize();
  await source.runMigrations();
  await source.destroy();
  api = spawn(process.execPath, ['dist/main.js'], {
    env,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  api.stdout.on('data', (data) => {
    output += data;
  });
  api.stderr.on('data', (data) => {
    output += data;
  });
  let ready = false;
  for (let attempt = 0; attempt < 300; attempt++) {
    if (api.exitCode !== null)
      throw new Error(`API exited during startup:\n${output}`);
    try {
      ready = (
        await fetch(`${env.TEST_API_URL}/ready`, {
          signal: AbortSignal.timeout(1000),
        })
      ).ok;
    } catch {}
    if (ready) break;
    await new Promise((done) => setTimeout(done, 100));
  }
  if (!ready) throw new Error(`API did not become ready:\n${output}`);
  console.log('API ready; running end-to-end tests...');
  const jest = spawn(
    process.execPath,
    [
      '--experimental-vm-modules',
      'node_modules/jest/bin/jest.js',
      '--config',
      'test/jest-e2e.json',
      '--runInBand',
    ],
    { env, windowsHide: true, stdio: 'inherit' },
  );
  const [code] = await once(jest, 'exit');
  process.exitCode = code ?? 1;
  if (code) console.error(output.slice(-12000));
} finally {
  if (api && api.exitCode === null) {
    const stopped = once(api, 'exit');
    api.kill('SIGTERM');
    await stopped;
  }
  if (postgres) await stopDatabase(postgres, directory);
  if (smtp) await new Promise((done) => smtp.close(done));
  console.log(`Test database and email artifacts: ${directory}`);
}
