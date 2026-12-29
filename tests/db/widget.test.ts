import { createHash } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { comoAnonimo, comoUsuario, criarBanco, criarCenario, type Cenario } from "./harness";

let db: PGlite;
let c: Cenario;
const q = async <T = Record<string, unknown>>(sql: string, p: unknown[] = []) => (await db.query<T>(sql, p)).rows;
const um = async (sql: string, p: unknown[] = []) => (await q<{ id: string }>(sql, p))[0].id;
type Resumo = { pedidos: { total: number; itens: Record<string, string>[] }; cancelados: { total: number; itens: Record<string, string>[] } } | null;
const ler = (token: string | null) => comoAnonimo(db, async () => (await q<{ r: Resumo }>("select public.widget_resumo($1) as r", [token]))[0].r);

beforeAll(async () => {
  db = await criarBanco();
  c = await criarCenario(db);
  for (const [cl, t] of [[c.clinicaA, "token-a"], [c.clinicaB, "token-b"]])
    await q("insert into public.widget_acessos (clinica_id, token_hash, token_cifrado) values ($1,$2,'v1:x')", [cl, createHash("sha256").update(t).digest("hex")]);
});
afterAll(() => db.close());

describe("resumo do widget (0029)", () => {
  it("só com o código certo, e o navegador não lê a tabela", async () => {
    for (const t of ["errado", "", null]) expect(await ler(t)).toBeNull();
    await expect(comoAnonimo(db, () => q("select * from public.widget_acessos"))).rejects.toThrow(/permission denied/i);
    await expect(comoUsuario(db, c.adminA, () => q("select * from public.widget_acessos"))).rejects.toThrow(/permission denied/i);
    expect(await ler("token-a")).toMatchObject({ pedidos: { total: 0, itens: [] }, cancelados: { total: 0, itens: [] } });
  });
  it("traz pedidos em aberto e cancelamentos recentes da própria clínica, sem sobrenome nem telefone", async () => {
    const cli = await um("insert into public.clientes (clinica_id, nome, telefone_e164) values ($1,'Ana Souza','+5511911110000') returning id", [c.clinicaA]);
    const conv = await um("insert into public.conversas (clinica_id, cliente_id) values ($1,$2) returning id", [c.clinicaA, cli]);
    await q("select public.conversa_transferir($1, $2)", [conv, "Tratamento: Botox\nDescrição: quinta à tarde, alergia"]);
    const prof = await um("insert into public.profissionais (clinica_id, nome) values ($1,'Dra. A') returning id", [c.clinicaA]);
    const serv = await um("insert into public.servicos (clinica_id, nome, duracao_min, preco_centavos) values ($1,'Peeling',30,100) returning id", [c.clinicaA]);
    await q("insert into public.servico_profissionais (clinica_id, servico_id, profissional_id) values ($1,$2,$3)", [c.clinicaA, serv, prof]);
    const ag = await um("select public.agenda_criar($1,$2,$3,$4,((current_date + 5) + time '15:00') at time zone 'America/Sao_Paulo',null,'painel',true) as id", [c.clinicaA, cli, serv, prof]);
    expect((await ler("token-a"))?.cancelados.total).toBe(0);
    await q("select public.agenda_status($1,$2,'cancelado','cancelado_pelo_cliente')", [c.clinicaA, ag]);

    const r = await ler("token-a");
    expect(r?.pedidos).toMatchObject({ total: 1, itens: [{ nome: "Ana", texto: "Botox" }] });
    expect(r?.cancelados).toMatchObject({ total: 1, itens: [{ nome: "Ana", texto: "Peeling", quando: expect.stringMatching(/ 15:00$/), por: "pelo cliente" }] });
    expect(JSON.stringify(r)).not.toMatch(/Souza|9111|alergia/);
    expect((await ler("token-b"))?.pedidos.total).toBe(0);

    // respondido e cancelamento antigo saem da lista
    await q("update public.conversas set motivo_transbordo = null where id = $1", [conv]);
    await db.exec("alter table public.agendamentos disable trigger user; update public.agendamentos set cancelado_em = now() - interval '4 days'; alter table public.agendamentos enable trigger user;");
    expect(await ler("token-a")).toMatchObject({ pedidos: { total: 0 }, cancelados: { total: 0 } });

    await q("delete from public.widget_acessos where clinica_id = $1", [c.clinicaA]);
    expect(await ler("token-a")).toBeNull();
  });
});
