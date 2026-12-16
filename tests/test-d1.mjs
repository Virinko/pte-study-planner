import { DatabaseSync } from 'node:sqlite';

export class TestD1 {
  constructor() {
    this.db = new DatabaseSync(':memory:');
  }

  prepare(sql) {
    const statement = this.db.prepare(sql);
    const wrap = (params) => ({
      bind: (...values) => wrap(values),
      first: async () => statement.get(...params) ?? null,
      run: async () => this.execute(statement, sql, params),
      execute: () => this.execute(statement, sql, params),
    });
    return wrap([]);
  }

  execute(statement, sql, params) {
    if (/^\s*SELECT\b/i.test(sql)) {
      return { results: statement.all(...params), meta: { changes: 0 } };
    }
    const result = statement.run(...params);
    return { results: [], meta: { changes: Number(result.changes) } };
  }

  async batch(statements) {
    this.db.exec('BEGIN');
    try {
      const results = statements.map((statement) => statement.execute());
      this.db.exec('COMMIT');
      return results;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
}
