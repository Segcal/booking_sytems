import { readFile, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
const example = await readFile(
  new URL('../.env.example', import.meta.url),
  'utf8',
);
try {
  await writeFile(
    new URL('../.env', import.meta.url),
    example.replace(
      /^JWT_SECRET=.*$/m,
      `JWT_SECRET=${randomBytes(48).toString('base64url')}`,
    ),
    { flag: 'wx', mode: 0o600 },
  );
  console.log(
    'Created .env with a random signing secret. Configure DATABASE_URL and SMTP for your environment.',
  );
} catch (error) {
  if (error.code !== 'EEXIST') throw error;
  console.log('An existing .env was preserved.');
}
