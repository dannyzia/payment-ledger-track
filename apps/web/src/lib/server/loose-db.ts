/**
 * A minimal typed view of one PostgREST query for the tables the hand-maintained
 * `database.types.ts` does not know yet (plan 024: `fee_heads`, `fee_head_rates`,
 * `students`).
 *
 * The generated types are the right default; widening them table by table while a plan
 * is still in review would put half-guessed shapes in a file other routes trust. This
 * helper keeps the guess at the call site, where the row type is written next to the
 * columns it selects, and the normal typed client stays untouched.
 */
export interface LooseResult {
  data: unknown;
  error: { message: string } | null;
}

export interface LooseQuery extends PromiseLike<LooseResult> {
  select(columns: string): LooseQuery;
  eq(column: string, value: string | number | boolean): LooseQuery;
  order(column: string, options?: { ascending?: boolean }): LooseQuery;
  limit(count: number): LooseQuery;
  maybeSingle(): PromiseLike<LooseResult>;
}

export function looseFrom(client: unknown, table: string): LooseQuery {
  return (client as { from: (name: string) => LooseQuery }).from(table);
}
