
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
        const dataRows = clone(rows).map(r => project(r, selectCols));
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
        const out = clone(db[table].filter(r => filters.every(f=>f(r)))).map(r=>project(r, selectCols));
        if (single) return { data: out[0] ?? null, error: null };
        return { data: out, error: null };
      }
      if (op === 'upsert') {
        const payloads = Array.isArray(upsertPayload) ? upsertPayload : [upsertPayload];
        for (const p of payloads) {
          const row = clone(p);
          const conflict = upsertOpts?.onConflict || 'id';
          const existing = db[table].find(r => r[conflict] === row[conflict]);
          if (existing) Object.assign(existing, row);
          else { if (!row.id) row.id = crypto.randomUUID(); db[table].push(row); }
        }
        return { data: null, error: null };
      }
      return { data: null, error: { message:'unsupported op' } };
    }

    return q;
  }

  function project(row: Row, cols: string) {
    if (!cols || cols === '*') return clone(row);
    // handle embeds like "establishments(name,kind)" minimally and simple cols
    // return full row for simplicity; handlers access known fields
    return clone(row);
  }

  return {
    auth: {
      getUser: async (token: string) => {
        const user = authUsers[token];
        if (!user) return { data: { user: null }, error: { message: 'invalid token' } };
        return { data: { user }, error: null };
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
