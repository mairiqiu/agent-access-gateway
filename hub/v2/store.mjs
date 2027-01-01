/** D1 is confined to the adapter; no SQL replicas or eventually-consistent reads. */
export function d1Store(db) {
  const q = (sql, args) => db.prepare(sql).bind(...args);
  return {
    one: (sql, ...args) => q(sql, args).first(),
    all: async (sql, ...args) => (await q(sql, args).all()).results,
    run: async (sql, ...args) => (await q(sql, args).run()).meta.changes,
    batch: async (stmts) => {
      await db.batch(stmts.map((s) => q(s.sql, s.args)));
    },
  };
}
