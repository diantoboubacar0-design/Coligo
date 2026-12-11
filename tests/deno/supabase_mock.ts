
export type Row = Record<string, any>;
export type DB = { [table: string]: Row[] };

type QueryResult = { data: any; error: any; count?: number };

function clone<T>(v: T): T { return JSON.parse(JSON.stringify(v)); }

function getByPath(obj: any, path: string) {
  return path.split('.').reduce((a,k)=> (a==null?undefined:a[k]), obj);
}

export function makeSupabaseMock(state: { db: DB; authUsers?: Record<string, any> }) {
  const db = state.db;
  const authUsers = state.authUsers || {};
  const calls: any[] = [];
  let lastInserted: any = null;

  function tableApi(table: string) {
    let op: 'select'|'update'|'insert'|'upsert' = 'select';
    let filters: ((r: Row)=>boolean)[] = [];
    let selectCols = '*';
    let updatePayload: any = null;
    let insertPayload: any = null;
    let upsertPayload: any = null;
    let upsertOpts: any = null;
    let orderBy: {col:string; opts:any}|null = null;
    let limitN: number | null = null;
    let orExpr: string | null = null;
    const q: any = {
      select(cols='*') { selectCols = cols; if (op==='insert' || op==='upsert' || op==='update') return this; op='select'; return this; },
      update(payload: any) { op='update'; updatePayload = payload; return this; },
      insert(payload: any) { op='insert'; insertPayload = payload; return this; },
      upsert(payload: any, opts?: any) { op='upsert'; upsertPayload = payload; upsertOpts = opts; return this; },
      eq(col: string, val: any) { filters.push((r)=> getByPath(r,col) === val); return this; },
      in(col: string, vals: any[]) { filters.push((r)=> vals.includes(getByPath(r,col))); return this; },
      or(expr: string) { orExpr = expr; return this; },
      order(col: string, opts?: any) { orderBy = {col, opts}; return this; },
      limit(n: number) { limitN = n; return this; },
      maybeSingle() { return exec(true); },
      single() { return exec(true, true); },
      then(resolve: any, reject: any) { return exec(false).then(resolve, reject); },
    };

    function applyOr(rows: Row[]) {
      if (!orExpr) return rows;
      // support simple "a.eq.X,b.eq.Y"
      const parts = orExpr.split(',').map(s=>s.trim()).filter(Boolean);
      return rows.filter(r => parts.some(p => {
        const m = p.match(/^([^\.]+)\.eq\.(.+)$/);
        if (!m) return false;
        const col = m[1]; let val: any = m[2];
        // try number/uuid/string
        if (val === 'null') val = null;
        return String(getByPath(r,col)) === String(val);
      }));
    }

    async function exec(single: boolean, requireOne=false): Promise<QueryResult> {
      db[table] = db[table] || [];
      calls.push({ table, op, filters: filters.length, selectCols, updatePayload, insertPayload, upsertPayload, orExpr });
      let rows = db[table].filter(r => filters.every(f=>f(r)));
      rows = applyOr(rows);
      if (orderBy) {
        const {col, opts} = orderBy;
        rows = rows.slice().sort((a,b)=> {
          const av=getByPath(a,col); const bv=getByPath(b,col);
          if (av===bv) return 0;
          return (av>bv?1:-1) * (opts?.ascending===false?-1:1);
        });
      }
      if (limitN != null) rows = rows.slice(0, limitN);

      if (op === 'select') {
        const projected = rows.map(r => project(r, selectCols, table));
        const err = projected.find((r:any) => r && r.__select_error__);
        if (err) return { data: null, error: (err as any).__select_error__ };
        const dataRows = clone(projected);
        if (single) return { data: dataRows[0] ?? null, error: (requireOne && !dataRows[0]) ? { message:'not found' } : null };
        return { data: dataRows, error: null };
      }
      if (op === 'insert') {
        const payloads = Array.isArray(insertPayload) ? insertPayload : [insertPayload];
        for (const p of payloads) {
          const row = clone(p);
          // basic unique emulation for event_key
          if (table === 'coligo_payment_events' && row.event_key && db[table].some(r=>r.event_key===row.event_key)) {
            return { data: null, error: { code:'23505', message:'duplicate key value violates unique constraint' } };
          }
          if (!row.id) row.id = crypto.randomUUID();
          db[table].push(row);
          lastInserted = row;
        }
        const inserted = Array.isArray(insertPayload) ? clone(payloads) : clone(payloads[0]);
        if (single) return { data: Array.isArray(inserted)?inserted[0]:inserted, error: null };
        return { data: inserted, error: null };
      }
      if (op === 'update') {
        for (const r of db[table]) {
          if (filters.every(f=>f(r)) && (!orExpr || applyOr([r]).length>0)) {
            Object.assign(r, clone(updatePayload));
          }
        }
        const out = clone(db[table].filter(r => filters.every((f: (r: Row) => boolean) => f(r)))).map((r: Row) => project(r, selectCols, table));
        if (single) return { data: out[0] ?? null, error: null };
        return { data: out, error: null };
      }
      if (op === 'upsert') {
        const payloads = Array.isArray(upsertPayload) ? upsertPayload : [upsertPayload];
        const outs: any[] = [];
        for (const p of payloads) {
          const row = clone(p);
          const conflict = upsertOpts?.onConflict || 'id';
          if (!(conflict in row)) {
            // allow missing id on insert-like upsert
          }
          const existing = (conflict in row) ? db[table].find(r => r[conflict] === row[conflict]) : null;
          if (existing) { Object.assign(existing, row); outs.push(clone(existing)); }
          else { if (!row.id) row.id = crypto.randomUUID(); db[table].push(row); outs.push(clone(row)); }
        }
        const out = Array.isArray(upsertPayload) ? outs : outs[0];
        if (single) return { data: out[0] ?? out ?? null, error: null };
        return { data: out, error: null };
      }
      return { data: null, error: { message:'unsupported op' } };
    }

    return q;
  }

  function splitSelectCols(cols: string): string[] {
    const out: string[] = [];
    let cur = '';
    let depth = 0;
    for (const ch of cols) {
      if (ch === '(') depth++;
      if (ch === ')') depth = Math.max(0, depth - 1);
      if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; continue; }
      cur += ch;
    }
    if (cur.trim()) out.push(cur.trim());
    return out.filter(Boolean);
  }

  function project(row: Row, cols: string, table: string) {
    if (!cols || cols === '*') return clone(row);
    const out: any = {};
    for (const raw of splitSelectCols(cols)) {
      if (raw === '*') return clone(row);
      const embed = raw.match(/^([a-zA-Z0-9_]+)\s*\(([^)]*)\)\s*$/);
      if (embed) {
        const key = embed[1];
        if (!(key in row)) return { __select_error__: { message: `column ${table}.${key} does not exist`, code: '42703' } };
        out[key] = clone(row[key]);
        continue;
      }
      const alias = raw.match(/^([a-zA-Z0-9_]+)\s*:\s*([a-zA-Z0-9_\.]+)\s*$/);
      if (alias) {
        const name = alias[1];
        const src = alias[2];
        if (!(src in row)) return { __select_error__: { message: `column ${table}.${src} does not exist`, code: '42703' } };
        out[name] = clone(row[src]);
        continue;
      }
      if (raw.includes('.')) {
        const [head] = raw.split('.');
        if (!(head in row)) return { __select_error__: { message: `column ${table}.${head} does not exist`, code: '42703' } };
        out[head] = clone(row[head]);
        continue;
      }
      if (!(raw in row)) return { __select_error__: { message: `column ${table}.${raw} does not exist`, code: '42703' } };
      out[raw] = clone(row[raw]);
    }
    return out;
  }

  return {
    auth: {
      getUser: async (token: string) => {
        const user = authUsers[token];
        if (!user) return { data: { user: null }, error: { message: 'invalid token' } };
        return { data: { user }, error: null };
      },
      getClaims: async (token: string) => {
        if (!authUsers[token]) return { data: { claims: null }, error: { message: 'invalid token' } };
        return { data: { claims: { aal: token === 'token-admin' ? 'aal2' : 'aal1' } }, error: null };
      }
    },
    from: (table: string) => tableApi(table),
    _state: state,
    _calls: calls,
  };
}

export function setDefaultFinanceConfig(db: DB) {
  db.coligo_finance_config = db.coligo_finance_config || [{
    id: 1,
    saspay_fee_percent: 1.5,
    saspay_fee_fixed_xof: 0,
    fee_split_client_percent: 50,
    fee_split_merchant_percent: 50,
    coligo_commission_percent: 20,
    coligo_commission_base: 'delivery_fee',
  }];
  // also support id "default" lookup used by verify/webhook
  if (!db.coligo_finance_config.find((r:any)=>r.id==='default')) {
    db.coligo_finance_config.push({ ...db.coligo_finance_config[0], id:'default' });
  }
}
