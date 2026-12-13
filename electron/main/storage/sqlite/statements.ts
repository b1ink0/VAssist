import type { DatabaseSync, StatementSync } from "node:sqlite";
import sql from "../../../../src/storage/sqlite/queries.json" with { type: "json" };

export { sql };

// One cache per connection. Only fixed statements and finite filter combinations
// enter the cache. All data, including category names, is bound separately.
export class CatalogSql {
  private readonly statements = new Map<string, StatementSync>();
  constructor(private readonly db: DatabaseSync) {}
  prepare(query: string) {
    let statement = this.statements.get(query);
    if (!statement) {
      statement = this.db.prepare(query);
      this.statements.set(query, statement);
    }
    return statement;
  }
  transaction(write: () => void) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      write();
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
}
