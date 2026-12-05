import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { EXPECTED_PUBLIC_TABLES } from '../../scripts/ops/restore-drill';

/**
 * The drill asserts every name in `EXPECTED_PUBLIC_TABLES` is present in the
 * restored dump, so a name missing from the array is a table the drill silently
 * stops checking. Read the real `create table` statements instead of keeping a
 * second hand-written list that can drift the way the array already did.
 */
function tablesCreatedByMigrations(): string[] {
  const dir = path.join(process.cwd(), 'supabase', 'migrations');
  const names = new Set<string>();
  for (const file of fs.readdirSync(dir).filter((n) => n.endsWith('.sql'))) {
    const sql = fs.readFileSync(path.join(dir, file), 'utf8');
    for (const match of sql.matchAll(
      /create table (?:if not exists )?(?:public\.)?([a-z_]+)\s*\(/gi,
    )) {
      names.add(match[1]);
    }
  }
  return [...names].sort();
}

describe('restore drill expected public tables', () => {
  it('lists exactly the 20 public tables the migrations create', () => {
    const migrated = tablesCreatedByMigrations();
    expect(migrated).toHaveLength(20);
    expect([...EXPECTED_PUBLIC_TABLES].sort()).toEqual(migrated);
  });

  it('includes the multi-tenant root tables', () => {
    expect(EXPECTED_PUBLIC_TABLES).toContain('centers');
    expect(EXPECTED_PUBLIC_TABLES).toContain('center_counters');
  });

  it('lists no table twice', () => {
    expect(new Set(EXPECTED_PUBLIC_TABLES).size).toBe(EXPECTED_PUBLIC_TABLES.length);
  });
});
