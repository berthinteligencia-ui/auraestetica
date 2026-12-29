import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { criarBanco, criarCenario, type Cenario } from "./harness";

let db: PGlite;
let c: Cenario;
const q = async <T = Record<string, unknown>>(sql: string, p: unknown[] = []) => (await db.query<T>(sql, p)).rows;
const um = async (sql: string, p: unknown[] = []) => (await q<{ id: string }>(sql, p))[0].id;

beforeAll(async () => {
  db = await criarBanco();
  c = await criarCenario(db);
});
afterAll(() => db.close());

describe("assistente sempre na conversa (0026)", () => {
  it("o arquivo que o usuário roda é igual à migration e pode ser rodado de novo", async () => {
    const { readFileSync } = await import("node:fs");
    const unico = readFileSync("supabase/atualizar-0026-e-0027.sql", "utf8");
    expect(unico).toContain(readFileSync("supabase/migrations/0026_ia_sempre.sql", "utf8"));
    expect(unico).toContain(readFileSync("supabase/migrations/0027_cliente_aceita_horario.sql", "utf8"));
    await db.exec(unico);
  });
  it("o pedido sobrevive às respostas do assistente e a equipe ainda o responde sem citar", async () => {
    await q("update public.config_agente set ativo = true");
    await q("insert into public.alerta_numeros (clinica_id, nome, telefone_e164, eventos) values ($1,'Rita','+5573999990000','{atendimento}')", [c.clinicaA]);
    const cli = await um("insert into public.clientes (clinica_id, nome, telefone_e164) values ($1,'Ana','+5511911110000') returning id", [c.clinicaA]);
    const conv = await um("insert into public.conversas (clinica_id, cliente_id) values ($1,$2) returning id", [c.clinicaA, cli]);
    const avisos = async () => (await q<{ n: number }>("select count(*)::int as n from public.alertas"))[0].n;

    await q("select public.conversa_transferir($1, 'Quer quinta')", [conv]);
    // o cliente escreve de novo: o app devolve ao assistente, que responde
    await q("update public.conversas set modo = 'bot', bot_reserva = gen_random_uuid() where id = $1", [conv]);
    await q("select public.conversa_bot_liberar(id, bot_reserva, versao, 'v1:ok') from public.conversas where id = $1", [conv]);
    expect((await q("select modo, motivo_transbordo, nao_lidas from public.conversas where id = $1", [conv]))[0]).toEqual({ modo: "bot", motivo_transbordo: "Quer quinta", nao_lidas: 1 });
    expect(await avisos()).toBe(1);

    await q("update public.alertas set status = 'enviado'");
    await q("select public.conversa_transferir($1, 'Quer quinta')", [conv]);
    expect(await avisos()).toBe(1);
    await q("select public.conversa_transferir($1, 'Agora quer sexta')", [conv]);
    expect(await avisos()).toBe(2);

    await q("update public.conversas set modo = 'bot' where id = $1", [conv]);
    const [r] = await q<{ resultado: string }>("select * from public.alerta_responder($1, array['+5573999990000'], null, 'R1', 'v1:quinta 15h')", [c.clinicaA]);
    expect(r.resultado).toBe("ok");
  });
});
