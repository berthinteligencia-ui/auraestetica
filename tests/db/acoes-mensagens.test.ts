import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { comoUsuario, criarBanco, criarCenario, type Cenario } from "./harness";

let db: PGlite;
let c: Cenario;
let conv: string;
const JID = "5511911110001@s.whatsapp.net";
const q = async <T = Record<string, unknown>>(sql: string, p: unknown[] = []) => (await db.query<T>(sql, p)).rows;
const um = async (sql: string, p: unknown[] = []) => (await q<{ id: string }>(sql, p))[0].id;
const msg = (autor: string, wa: string, extras: string | null = null, conversa = conv) =>
  um("insert into public.mensagens (clinica_id, conversa_id, autor, provedor_id, provedor_extras, texto_cifrado, status, midia_mime, midia_caminho) values ($1,$2,$3,$4,$5::text[],'v1:original','enviada','application/pdf','a/'||$4) returning id", [c.clinicaA, conversa, autor, wa, extras]);
const evento = async (wa: string, celular: boolean, tipo: string, valor = "v1:novo", jids = [JID], clinica = c.clinicaA) =>
  (await q<{ ok: boolean }>("select public.mensagem_evento($1,$2::text[],$3,$4,$5,$6) as ok", [clinica, jids, wa, celular, tipo, valor]))[0].ok;
const ler = async (id: string) => (await q<Record<string, unknown>>("select * from public.mensagens where id = $1", [id]))[0];

beforeAll(async () => {
  db = await criarBanco();
  c = await criarCenario(db);
});
afterAll(() => db.close());
beforeEach(async () => {
  await db.exec("delete from public.conversas; delete from public.clientes; delete from public.midias_apagar;");
  const cli = await um("insert into public.clientes (clinica_id, nome, telefone_e164) values ($1,'Ana','+5511911110001') returning id", [c.clinicaA]);
  conv = await um("insert into public.conversas (clinica_id, cliente_id, jid) values ($1,$2,$3) returning id", [c.clinicaA, cli, JID]);
});

describe("eventos do WhatsApp", () => {
  it("o cliente edita e apaga só o que é dele, na própria conversa", async () => {
    const minha = await msg("usuario", "W1");
    const dele = await msg("cliente", "W2");
    for (const t of ["edicao", "apagada"]) {
      expect(await evento("W1", false, t)).toBe(false);
      expect(await evento("W2", false, t, "v1:x", ["5511900000000@s.whatsapp.net"])).toBe(false);
      expect(await evento("W2", false, t, "v1:x", [JID], c.clinicaB)).toBe(false);
    }
    expect((await ler(minha)).texto_cifrado).toBe("v1:original");
    expect(await evento("W2", false, "edicao")).toBe(true);
    expect(await ler(dele)).toMatchObject({ texto_cifrado: "v1:novo" });
    expect((await ler(dele)).editada_em).not.toBeNull();
  });
  it("apagada perde texto e arquivo, o arquivo vai para a exclusão e nada volta", async () => {
    const id = await msg("cliente", "W2");
    await q("update public.conversas set bot_pendente_em = now() where id = $1", [conv]);
    expect(await evento("W2", false, "apagada", "v1:vazio")).toBe(true);
    expect(await ler(id)).toMatchObject({ texto_cifrado: "v1:vazio", midia_mime: null, midia_caminho: null });
    expect(await q("select caminho from public.midias_apagar")).toEqual([{ caminho: "a/W2" }]);
    expect((await q("select bot_pendente_em, versao from public.conversas"))[0]).toEqual({ bot_pendente_em: null, versao: 1 });
    // reimportação e download que terminou depois
    await q("select public.conversa_importar($1,$2,$3::text[],'Ana',$4::jsonb)", [c.clinicaA, JID, ["+5511911110001"], JSON.stringify([{ id: "W2", celular: false, tipo: "midia", texto: "v1:y", quando: new Date().toISOString(), midia_mime: "image/png", midia_tamanho: 1, midia_ref: "v1:r" }])]);
    await q("update public.mensagens set midia_caminho = 'a/tarde' where id = $1", [id]);
    expect(await ler(id)).toMatchObject({ texto_cifrado: "v1:vazio", midia_mime: null, midia_ref_cifrada: null, midia_caminho: null });
    expect(await q("select 1 from public.midias_apagar where caminho = 'a/tarde'")).toHaveLength(1);
  });
  it("entregue/lida só avança e vale para qualquer parte da resposta", async () => {
    const id = await msg("bot", "W1", "{W1b,W1c}");
    expect(await evento("W1c", true, "entrega", "2")).toBe(true);
    expect(await evento("W1", true, "entrega", "1")).toBe(true);
    expect((await ler(id)).entrega).toBe(2);
    expect(await evento("W1b", true, "apagada")).toBe(false);
  });
  it("reação de cada lado fica separada e pode ser retirada", async () => {
    const id = await msg("usuario", "W1");
    await evento("W1", false, "reacao", "👍");
    await evento("W1", true, "reacao", "🙏");
    await evento("W1", false, "reacao", "");
    expect(await ler(id)).toMatchObject({ reacao_cliente: null, reacao_equipe: "🙏" });
  });
  it("citação só liga mensagens da mesma conversa; o navegador não chama as funções", async () => {
    const a = await msg("usuario", "W1", "{W1b}");
    const b = await msg("cliente", "W2");
    await q("select public.mensagem_contexto($1,'W2','W1b',true)", [conv]);
    expect(await ler(b)).toMatchObject({ resposta_a: a, encaminhada: true });
    await q("select public.mensagem_anotar($1, null, gen_random_uuid())", [b]);
    expect((await ler(b)).resposta_a).toBe(a);
    await expect(comoUsuario(db, c.adminA, () => evento("W1", true, "apagada"))).rejects.toThrow(/permission denied/i);
  });
});
