// Fausse base « à la Supabase » pour les tests : tables en mémoire, filtres
// eq / in / not is null / lt / or(is.null,lt.) et upsert sur clé de conflit.
// Réservé aux tests (jamais importé par la fonction déployée).

type Row = Record<string, any>;

function readPath(row: Row, column: string) {
  const json = column.match(/^(\w+)->>(\w+)$/);
  if (json) {
    const value = row[json[1]]?.[json[2]];
    return value === undefined || value === null ? null : String(value);
  }
  return row[column];
}

class Query implements PromiseLike<{ data: any; error: null }> {
  private filters: Array<(row: Row) => boolean> = [];
  private action: "select" | "update" | "upsert" = "select";
  private payload: any = null;
  private conflict: string[] = [];
  private max = Infinity;
  private single = false;

  constructor(
    private db: FakeDb,
    private table: string,
  ) {}

  select() {
    return this;
  }
  order() {
    return this;
  }
  limit(count: number) {
    this.max = count;
    return this;
  }
  eq(column: string, value: unknown) {
    this.filters.push((row) => readPath(row, column) === value);
    return this;
  }
  in(column: string, values: unknown[]) {
    this.filters.push((row) => values.includes(readPath(row, column)));
    return this;
  }
  not(column: string, operator: string, value: unknown) {
    if (operator === "is" && value === null)
      this.filters.push((row) => readPath(row, column) !== null);
    return this;
  }
  lt(column: string, value: string) {
    this.filters.push((row) => readPath(row, column) !== null && readPath(row, column) < value);
    return this;
  }
  or(expression: string) {
    const match = expression.match(/^([\w>-]+)\.is\.null,\1\.lt\.(.+)$/);
    if (match) {
      this.filters.push((row) => {
        const value = readPath(row, match[1]);
        return value === null || value < match[2];
      });
    }
    return this;
  }
  maybeSingle() {
    this.single = true;
    return this;
  }
  update(values: Row) {
    this.action = "update";
    this.payload = values;
    return this;
  }
  upsert(values: Row | Row[], options?: { onConflict?: string }) {
    this.action = "upsert";
    this.payload = Array.isArray(values) ? values : [values];
    this.conflict = (options?.onConflict ?? "id").split(",");
    return this;
  }

  private run() {
    const rows = this.db.rows(this.table);
    if (this.action === "upsert") {
      for (const value of this.payload as Row[]) {
        const found = rows.find((row) => this.conflict.every((key) => row[key] === value[key]));
        if (found) Object.assign(found, value);
        else rows.push({ id: `${this.table}-${rows.length + 1}`, ...structuredClone(value) });
      }
      return null;
    }
    const matching = rows.filter((row) => this.filters.every((filter) => filter(row)));
    if (this.action === "update") {
      for (const row of matching) Object.assign(row, structuredClone(this.payload));
      return null;
    }
    const data = structuredClone(matching.slice(0, this.max));
    return this.single ? (data[0] ?? null) : data;
  }

  then<A, B>(
    resolve?: ((value: { data: any; error: null }) => A | PromiseLike<A>) | null,
    reject?: ((reason: unknown) => B | PromiseLike<B>) | null,
  ) {
    return Promise.resolve({ data: this.run(), error: null }).then(resolve, reject);
  }
}

export class FakeDb {
  tables = new Map<string, Row[]>();
  rpcCalls: string[] = [];
  /** Réponses simulées des fonctions SQL (par défaut : null). */
  rpcResults: Record<string, unknown> = {};

  constructor(seed: Record<string, Row[]> = {}) {
    for (const [table, rows] of Object.entries(seed)) this.tables.set(table, structuredClone(rows));
  }

  rows(table: string) {
    if (!this.tables.has(table)) this.tables.set(table, []);
    return this.tables.get(table) as Row[];
  }

  from(table: string) {
    return new Query(this, table);
  }

  async rpc(name: string) {
    this.rpcCalls.push(name);
    return { data: this.rpcResults[name] ?? null, error: null };
  }
}
