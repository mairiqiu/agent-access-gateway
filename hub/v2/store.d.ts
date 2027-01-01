/** Cloud-neutral SQLite transaction port. Writes are single-primary; reads must be strongly consistent. */
export type Value = string | number | null;
export interface Statement {
  sql: string;
  args: Value[];
}
export interface AtomicStore {
  one<T extends object>(sql: string, ...args: Value[]): Promise<T | null>;
  all<T extends object>(sql: string, ...args: Value[]): Promise<T[]>;
  run(sql: string, ...args: Value[]): Promise<number>;
  batch(statements: Statement[]): Promise<void>; // all succeed, or all roll back
}
