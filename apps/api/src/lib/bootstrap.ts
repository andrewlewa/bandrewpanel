import { query } from '../db.js';
import { env, isProd } from '../env.js';
import { hashPassword } from './crypto.js';

export async function bootstrapAdmin(log: (msg: string) => void = () => undefined): Promise<void> {
  const existing = await query<{ count: string }>("SELECT count(*)::text AS count FROM users WHERE role = 'admin'");
  if (Number(existing.rows[0]?.count ?? 0) > 0) return;
  const password = env.BOOTSTRAP_ADMIN_PASSWORD;
  await query(
    `INSERT INTO users (email, username, password_hash, role, status, full_name, must_change_password)
     VALUES ($1,$2,$3,'admin','active','Administrator',$4)`,
    [env.BOOTSTRAP_ADMIN_EMAIL, env.BOOTSTRAP_ADMIN_USERNAME, await hashPassword(password), isProd],
  );
  log(`created bootstrap administrator ${env.BOOTSTRAP_ADMIN_EMAIL}`);
}

export async function ensureDefaultSettings(): Promise<void> {
  await query(
    `INSERT INTO settings (key, value) VALUES
      ('branding.panel_name', $1::jsonb),
      ('server.profile', '"full"'::jsonb)
     ON CONFLICT (key) DO NOTHING`,
    [JSON.stringify(env.PANEL_NAME)],
  );
}
