import { execSync } from 'child_process';
import path from 'path';

export default function globalSetup(): void {
  const databaseUrl =
    process.env.TEST_DATABASE_URL ??
    'postgresql://tomato:tomato_dev_password@127.0.0.1:5432/tomato_test?schema=public';

  execSync('npx prisma migrate deploy', {
    cwd: path.resolve(__dirname, '..'),
    env: { ...process.env, DATABASE_URL: databaseUrl },
    stdio: 'pipe',
  });
}