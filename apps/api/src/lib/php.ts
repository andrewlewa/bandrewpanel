import { query } from '../db.js';
import { probeNode } from './agent.js';

const VERSION_RE = /^\d+\.\d+$/;

export function normalizePhpVersions(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((item): item is string => typeof item === 'string' && VERSION_RE.test(item)))]
    .sort((a, b) => {
      const [aMajor = 0, aMinor = 0] = a.split('.').map(Number);
      const [bMajor = 0, bMinor = 0] = b.split('.').map(Number);
      return (bMajor - aMajor) || (bMinor - aMinor);
    });
}

export async function phpVersionsForNode(nodeId: string): Promise<string[]> {
  const res = await query<{ capabilities: Record<string, unknown> }>('SELECT capabilities FROM nodes WHERE id = $1', [nodeId]);
  const cached = normalizePhpVersions(res.rows[0]?.capabilities?.php_versions);
  // Refresh from the agent so newly installed PHP versions appear without a
  // node edit. If the node is temporarily unreachable, keep the last snapshot.
  const probe = await probeNode(nodeId).catch(() => null);
  const live = normalizePhpVersions(probe?.health?.capabilities?.php_versions);
  return live.length ? live : cached;
}

export function choosePhpVersion(
  requested: string | null | undefined,
  packageVersions: string[] | null | undefined,
  installed: string[],
): string | null {
  const available = normalizePhpVersions(installed);
  if (!available.length) return null;
  if (requested && available.includes(requested)) return requested;
  const preferred = (packageVersions ?? []).find((version) => available.includes(version));
  return preferred ?? available[0] ?? null;
}

export async function defaultPhpNodeId(): Promise<string | null> {
  const res = await query<{ id: string }>("SELECT id FROM nodes WHERE status = 'online' ORDER BY is_default DESC, name LIMIT 1");
  return res.rows[0]?.id ?? null;
}
