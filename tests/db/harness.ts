/**
 * Harness de testes de banco: sobe um Postgres (PGlite) em memória, instala um
 * "shim" mínimo do Supabase (schema auth, auth.uid(), roles e grants padrão)
 * e aplica as migrations REAIS de supabase/migrations, em ordem.
 *
 * O shim fica aqui (e não em migrations/) porque o Supabase real já fornece tudo isso.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { btree_gist } from "@electric-sql/pglite/contrib/btree_gist";
import { citext } from "@electric-sql/pglite/contrib/citext";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";

const MIGRATIONS_DIR = join(process.cwd(), "supabase", "migrations");

const SUPABASE_SHIM = `
  create role anon nologin;
  create role authenticated nologin;
  create role service_role nologin bypassrls;

  create schema auth;
  create table auth.users (id uuid primary key, email text);
  create function auth.uid() returns uuid language sql stable as $$
    select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
  $$;
  grant usage on schema auth to anon, authenticated, service_role;
  grant execute on function auth.uid() to anon, authenticated, service_role;

  -- Em um projeto Supabase novo, o schema public já concede tudo a estes roles
  grant usage on schema public to anon, authenticated, service_role;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
  alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
`;

export async function criarBanco(): Promise<PGlite> {
  const db = new PGlite({ extensions: { citext, pg_trgm, btree_gist, pgcrypto } });
  await db.exec(SUPABASE_SHIM);
  const arquivos = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql")).sort();
  for (const arquivo of arquivos) {
    try {
      await db.exec(readFileSync(join(MIGRATIONS_DIR, arquivo), "utf8"));
    } catch (e) {
      throw new Error(`Falha na migration ${arquivo}: ${(e as Error).message}`);
    }
  }
  return db;
}

/** Executa `fn` como um usuário autenticado (RLS ativa), simulando o JWT do Supabase. */
export async function comoUsuario<T>(db: PGlite, userId: string, fn: () => Promise<T>): Promise<T> {
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [userId]);
  await db.exec("set role authenticated");
  try {
    return await fn();
  } finally {
    await db.exec("reset role");
    await db.query("select set_config('request.jwt.claim.sub', '', false)");
  }
}

/** Executa `fn` como o role anônimo (sem login). */
export async function comoAnonimo<T>(db: PGlite, fn: () => Promise<T>): Promise<T> {
  await db.exec("set role anon");
  try {
    return await fn();
  } finally {
    await db.exec("reset role");
  }
}

export type Cenario = {
  clinicaA: string;
  clinicaB: string;
  adminA: string;
  atendenteA: string;
  profissionalA: string;
  financeiroA: string;
  adminB: string;
};

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** Cria 2 clínicas e usuários de cada papel na clínica A (e 1 admin na B). Roda como superusuário. */
export async function criarCenario(db: PGlite): Promise<Cenario> {
  const c: Cenario = {
    clinicaA: id(1),
    clinicaB: id(2),
    adminA: id(11),
    atendenteA: id(12),
    profissionalA: id(13),
    financeiroA: id(14),
    adminB: id(21),
  };
  await db.query("insert into public.clinicas (id, nome) values ($1,'Clínica A'), ($2,'Clínica B')", [
    c.clinicaA,
    c.clinicaB,
  ]);
  const usuarios: [string, string, string, string][] = [
    [c.adminA, c.clinicaA, "admin", "admin-a@teste.com"],
    [c.atendenteA, c.clinicaA, "atendente", "atendente-a@teste.com"],
    [c.profissionalA, c.clinicaA, "profissional", "prof-a@teste.com"],
    [c.financeiroA, c.clinicaA, "financeiro", "fin-a@teste.com"],
    [c.adminB, c.clinicaB, "admin", "admin-b@teste.com"],
  ];
  for (const [uid, clinica, papel, email] of usuarios) {
    await db.query("insert into auth.users (id, email) values ($1,$2)", [uid, email]);
    await db.query(
      "insert into public.usuarios (id, clinica_id, nome, email, papel) values ($1,$2,$3,$4,$5)",
      [uid, clinica, `Usuário ${papel}`, email, papel],
    );
  }
  return c;
}
