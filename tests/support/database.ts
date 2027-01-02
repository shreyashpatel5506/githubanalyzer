import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';

const migration = (name: string) => readFileSync(new URL(`../../supabase/migrations/${name}`, import.meta.url), 'utf8');

export const BASE_MIGRATION = '20260303_complete_saas_setup.sql';
export const PAYMENT_MIGRATION = '20261226_payment_reliability.sql';
export const REVIEW_MIGRATION = '20270102_release_review.sql';

/** The parts of a Supabase project that the migrations expect. */
const SUPABASE_STUB = `
CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
  $$ SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT current_user::text $$;
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT '{}'::jsonb $$;
GRANT USAGE ON SCHEMA public, auth TO anon, authenticated, service_role;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA auth TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;
`;

/** A real PostgreSQL (compiled to WebAssembly) with the project's own migrations. */
export async function createDatabase(migrations = [BASE_MIGRATION, PAYMENT_MIGRATION, REVIEW_MIGRATION]): Promise<PGlite> {
    const db = new PGlite({ extensions: { pgcrypto } });
    await db.exec(SUPABASE_STUB);
    for (const name of migrations) await db.exec(migration(name));
    return db;
}

export const REVIEW_ROLLBACK = '../rollback/20270102_release_review_rollback.sql';
export const PAYMENT_ROLLBACK = '../rollback/20261226_payment_reliability_rollback.sql';

export const applyMigration = (db: PGlite, name: string) => db.exec(migration(name));

const TABLES_SQL = `SELECT string_agg(format('%I', tablename), ', ') AS names FROM pg_tables
  WHERE schemaname = 'public' AND tablename NOT IN ('plans', 'features', 'plan_features')`;

export async function clearDatabase(db: PGlite): Promise<void> {
    const { rows } = await db.query<{ names: string }>(TABLES_SQL);
    await db.exec(`TRUNCATE ${rows[0].names} CASCADE`);
}

const ident = (name: string) => {
    if (!/^[a-z_][a-z0-9_]*$/i.test(name)) throw new Error(`Bad identifier: ${name}`);
    return `"${name}"`;
};

const OPERATORS: Record<string, string> = { eq: '=', neq: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=' };

function where(params: URLSearchParams, values: unknown[]): string {
    const conditions: string[] = [];
    for (const [key, raw] of params) {
        if (['select', 'order', 'limit', 'offset', 'on_conflict', 'columns'].includes(key)) continue;
        const [operator, ...rest] = raw.split('.');
        const value = rest.join('.');
        const column = `t.${ident(key)}`;
        if (raw === 'not.is.null') {
            conditions.push(`${column} IS NOT NULL`);
        } else if (operator === 'is') {
            conditions.push(`${column} IS ${value === 'null' ? 'NULL' : value === 'true' ? 'TRUE' : 'FALSE'}`);
        } else if (operator === 'in') {
            const items = [...value.slice(1, -1).matchAll(/"((?:[^"\\]|\\.)*)"|([^,]+)/g)].map((m) => m[1] ?? m[2]);
            values.push(items);
            conditions.push(`${column}::text = ANY($${values.length}::text[])`);
        } else if (OPERATORS[operator]) {
            values.push(value);
            conditions.push(`${column} ${OPERATORS[operator]} $${values.length}`);
        } else {
            throw new Error(`Unsupported filter: ${key}=${raw}`);
        }
    }
    return conditions.length > 0 ? ` WHERE ${conditions.join(' AND ')}` : '';
}

/** Supports plain columns, "*", a parent table such as repositories(name) and children(count). */
async function selectList(db: PGlite, table: string, select: string): Promise<string> {
    const parts = select.replace(/\s/g, '').match(/[^,()]+(?:\([^)]*\))?/g) || ['*'];
    const list: string[] = [];
    for (const part of parts) {
        const embed = part.match(/^(\w+)\(([^)]*)\)$/);
        if (!embed) {
            list.push(part === '*' ? 't.*' : `t.${ident(part)}`);
            continue;
        }
        const [, other, columns] = embed;
        const { rows } = await db.query<{ child: string; col: string }>(
            `SELECT c.conrelid::regclass::text AS child, a.attname AS col FROM pg_constraint c
             JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
             WHERE c.contype = 'f' AND ((c.conrelid = $1::regclass AND c.confrelid = $2::regclass)
                OR (c.conrelid = $2::regclass AND c.confrelid = $1::regclass)) LIMIT 1`, [table, other]);
        const { child, col } = rows[0];
        const fields = columns === '*' ? 'o.*' : columns.split(',').map((name) => `o.${ident(name)}`).join(', ');
        if (child === table) {
            list.push(`(SELECT row_to_json(x) FROM (SELECT ${fields} FROM ${ident(other)} o WHERE o.id = t.${ident(col)}) x) AS ${ident(other)}`);
        } else if (columns === 'count') {
            list.push(`(SELECT json_build_array(json_build_object('count', count(*))) FROM ${ident(other)} o WHERE o.${ident(col)} = t.id) AS ${ident(other)}`);
        } else {
            list.push(`(SELECT coalesce(json_agg(x), '[]') FROM (SELECT ${fields} FROM ${ident(other)} o WHERE o.${ident(col)} = t.id) x) AS ${ident(other)}`);
        }
    }
    return list.join(', ');
}

async function readBody(req: IncomingMessage): Promise<string> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks).toString();
}

export type DatabaseServer = {
    url: string;
    server: Server;
    /** Return true to answer a request with an outage error. */
    failWhen: ((method: string, path: string) => boolean) | null;
};

/**
 * Speaks the part of Supabase's REST API that the app uses, so tests run the
 * real supabase-js client and the real SQL functions as the service role.
 */
export async function startDatabaseServer(db: PGlite, port = 0): Promise<DatabaseServer> {
    const state: DatabaseServer = { url: '', server: null as unknown as Server, failWhen: null };
    const run = async (sql: string, values: unknown[]) => {
        const result = await db.transaction(async (tx) => {
            await tx.exec('SET LOCAL ROLE service_role');
            return tx.query<{ out: unknown }>(sql, values);
        });
        return result.rows[0]?.out;
    };

    state.server = createServer(async (req, res) => {
        const url = new URL(req.url!, 'http://localhost');
        const path = url.pathname.replace(/^\/(rest\/v1\/)?/, '');
        const method = req.method!;
        const send = (status: number, body?: unknown, headers: Record<string, string> = {}) => {
            res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
            res.end(body === undefined || method === 'HEAD' ? undefined : JSON.stringify(body));
        };
        try {
            const body = await readBody(req);
            if (state.failWhen?.(method, path)) return send(503, { message: 'database unavailable', code: 'TEST' });

            if (path === '_test/sql') {
                const { sql, params } = JSON.parse(body);
                return send(200, (await db.query(sql, params)).rows);
            }
            if (path === '_test/clear') {
                await clearDatabase(db);
                return send(200, {});
            }
            if (path.startsWith('rpc/')) {
                const args = JSON.parse(body || '{}');
                const names = Object.keys(args);
                const call = names.map((name, index) => `${ident(name)} => $${index + 1}`).join(', ');
                return send(200, await run(`SELECT to_json(${ident(path.slice(4))}(${call})) AS out`, names.map((name) => args[name])) ?? null);
            }

            const table = ident(path);
            const prefer = String(req.headers.prefer || '');
            const values: unknown[] = [];
            const columns = await selectList(db, path, url.searchParams.get('select') || '*');
            let rows: unknown[];

            if (method === 'GET' || method === 'HEAD') {
                const filter = where(url.searchParams, values);
                const order = url.searchParams.get('order')?.split(',').map((item) => {
                    const [column, direction] = item.split('.');
                    return `t.${ident(column)} ${direction === 'desc' ? 'DESC' : 'ASC'}`;
                }).join(', ');
                const limit = url.searchParams.get('limit');
                const offset = url.searchParams.get('offset');
                rows = method === 'HEAD' ? [] : await run(
                    `SELECT coalesce(json_agg(r), '[]') AS out FROM (SELECT ${columns} FROM ${table} t${filter}`
                    + `${order ? ` ORDER BY ${order}` : ''}${limit ? ` LIMIT ${Number(limit)}` : ''}${offset ? ` OFFSET ${Number(offset)}` : ''}) r`,
                    values) as unknown[];
                const total = prefer.includes('count=exact')
                    ? await run(`SELECT to_json(count(*)) AS out FROM ${table} t${filter}`, values) : '*';
                res.setHeader('Content-Range', `0-${Math.max(0, rows.length - 1)}/${total}`);
            } else {
                let sql: string;
                if (method === 'DELETE') {
                    sql = `DELETE FROM ${table} t${where(url.searchParams, values)} RETURNING ${columns}`;
                } else {
                    const input = JSON.parse(body);
                    const names = [...new Set((Array.isArray(input) ? input : [input]).flatMap(Object.keys))].map(ident);
                    if (method === 'PATCH') {
                        values.push(JSON.stringify(input));
                        const set = names.map((name) => `${name} = i.${name}`).join(', ');
                        sql = `UPDATE ${table} t SET ${set} FROM json_populate_record(NULL::${table}, $1) i${where(url.searchParams, values)} RETURNING ${columns}`;
                    } else {
                        values.push(JSON.stringify(Array.isArray(input) ? input : [input]));
                        const conflict = url.searchParams.get('on_conflict');
                        const upsert = conflict && prefer.includes('merge-duplicates')
                            ? ` ON CONFLICT (${conflict.split(',').map(ident)}) DO UPDATE SET ${names.map((name) => `${name} = EXCLUDED.${name}`).join(', ')}` : '';
                        sql = `INSERT INTO ${table} AS t (${names}) SELECT ${names} FROM json_populate_recordset(NULL::${table}, $1)${upsert} RETURNING ${columns}`;
                    }
                }
                rows = await run(`WITH r AS (${sql}) SELECT coalesce(json_agg(r), '[]') AS out FROM r`, values) as unknown[];
                if (!prefer.includes('return=representation')) return send(method === 'POST' ? 201 : 204);
            }

            if (String(req.headers.accept).includes('vnd.pgrst.object')) {
                if (rows.length !== 1) {
                    return send(406, { code: 'PGRST116', message: 'Cannot coerce the result to a single JSON object', details: `The result contains ${rows.length} rows` });
                }
                return send(200, rows[0]);
            }
            send(200, rows);
        } catch (error) {
            const { code, message } = error as { code?: string; message: string };
            send(code === '23505' ? 409 : 400, { code: code || 'TEST_SHIM', message });
        }
    });
    await new Promise<void>((resolve) => state.server.listen(port, '127.0.0.1', resolve));
    state.url = `http://127.0.0.1:${(state.server.address() as { port: number }).port}`;
    return state;
}
