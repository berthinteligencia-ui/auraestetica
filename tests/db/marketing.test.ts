import { readFileSync } from "node:fs";
import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { comoAnonimo, comoUsuario, criarBanco, criarCenario, type Cenario } from "./harness";

let db: PGlite;
let c: Cenario;
const q = async <T extends object>(sql: string, p: unknown[] = []) => (await db.query<T>(sql, p)).rows;
const um = async <T extends object>(sql: string, p: unknown[] = []) => (await q<T>(sql, p))[0];
type Post = { id: string; status: string; versao: number; texto_final: string | null; aprovado_em: string | null; erro: string | null; midia_caminho: string | null };
type Trabalho = { tipo: string; id: string; clinica: string; reserva: string };
const post = (id: string) => um<Post>("select * from public.marketing_posts where id=$1", [id]);
const admin = <T>(fn: () => Promise<T>) => comoUsuario(db, c.adminA, fn);
const reservar = () => um<Trabalho>("select * from public.marketing_reservar()");
const novo = async (status = "aprovacao", midia: string | null = "a/b.jpg", clinica = c.clinicaA) =>
  (await um<{ id: string }>("insert into public.marketing_posts (clinica_id, formato, tema, legenda, hashtags, midia_caminho, midia_mime, status) values ($1,'imagem','Clareamento','Texto do post','{#saude}',$2,'image/jpeg',$3) returning id", [clinica, midia, status])).id;
const aprovar = (id: string, versao = 1, quando: string | null = null) => admin(() => db.query("select public.marketing_aprovar($1,$2,$3)", [id, versao, quando]));

beforeAll(async () => {
  db = await criarBanco();
  c = await criarCenario(db);
});
afterAll(() => db.close());
beforeEach(async () => {
  for (const t of ["atividades", "pedidos", "posts", "config", "instagram"]) await db.query(`delete from public.marketing_${t}`);
  await db.query("insert into public.marketing_config (clinica_id, assinatura) values ($1,'Dra. Ana · CRO-SP 123'), ($2,'Dr. Beto · CRM 9')", [c.clinicaA, c.clinicaB]);
});

describe("aprovação humana", () => {
  it("nada é publicado sem aprovação, nem por escrita direta do servidor", async () => {
    const id = await novo();
    for (const s of ["agendado", "publicando", "publicado"]) await expect(db.query("update public.marketing_posts set status=$2 where id=$1", [id, s])).rejects.toThrow(/marketing_so_publica_aprovado/);
    expect(await reservar()).toBeUndefined();
  });
  it("aprovar congela o texto com a identificação e as hashtags", async () => {
    const id = await novo();
    await aprovar(id);
    await db.query("update public.marketing_config set assinatura='Outra pessoa'");
    expect(await post(id)).toMatchObject({ status: "agendado", texto_final: "Texto do post\n\nDra. Ana · CRO-SP 123\n\n#saude" });
  });
  it("mudar texto ou mídia depois cancela a aprovação", async () => {
    const id = await novo();
    await aprovar(id);
    await admin(() => db.query("select public.marketing_editar($1,'Outro texto','{}','')", [id]));
    expect(await post(id)).toMatchObject({ status: "aprovacao", aprovado_em: null, texto_final: null, versao: 2 });
    await aprovar(id, 2);
    await db.query("update public.marketing_posts set midia_caminho='outra.jpg' where id=$1", [id]);
    expect((await post(id)).status).toBe("aprovacao");
  });
  it("recusa versão antiga, falta de mídia, data passada e texto grande demais", async () => {
    const id = await novo();
    await expect(aprovar(id, 9)).rejects.toThrow(/mudou depois/);
    await expect(aprovar(id, 1, "2020-01-01")).rejects.toThrow(/futuro/);
    await expect(aprovar(await novo("aprovacao", null))).rejects.toThrow(/foto ou o vídeo/);
    await db.query("update public.marketing_posts set legenda=repeat('a',2190) where id=$1", [id]);
    await expect(aprovar(id, 2)).rejects.toThrow(/2\.200/);
  });
  it("post já publicado não muda nem é descartado", async () => {
    const id = await novo();
    await aprovar(id);
    await db.query("update public.marketing_posts set status='publicado' where id=$1", [id]);
    await expect(db.query("update public.marketing_posts set legenda='x' where id=$1", [id])).rejects.toThrow(/já foi para o Instagram/);
    await expect(admin(() => db.query("select public.marketing_descartar($1)", [id]))).rejects.toThrow();
  });
});

describe("permissões", () => {
  it("só o administrador da própria clínica cria, aprova, refaz e descarta", async () => {
    const id = await novo();
    for (const u of [c.atendenteA, c.profissionalA, c.financeiroA, c.adminB])
      for (const sql of ["select public.marketing_aprovar($1,1)", "select public.marketing_descartar($1)", "select public.marketing_refazer($1,'',false)", "select public.marketing_editar($1,'x','{}','')"])
        await expect(comoUsuario(db, u, () => db.query(sql, [id]))).rejects.toThrow();
    await expect(comoUsuario(db, c.atendenteA, () => db.query("select public.marketing_pedir('plano')"))).rejects.toThrow(/permissão/);
    expect((await post(id)).status).toBe("aprovacao");
  });
  it("equipe lê só a própria clínica; ninguém escreve direto; o acesso ao Instagram é invisível", async () => {
    await novo();
    await novo("aprovacao", "x", c.clinicaB);
    const contar = (u: string) => comoUsuario(db, u, async () => (await q("select 1 from public.marketing_posts")).length);
    expect(await contar(c.adminA)).toBe(1);
    expect(await contar(c.atendenteA)).toBe(1);
    expect(await contar(c.profissionalA)).toBe(0);
    await expect(admin(() => db.query("update public.marketing_posts set status='descartado'"))).rejects.toThrow(/permission/);
    await expect(admin(() => db.query("select * from public.marketing_instagram"))).rejects.toThrow(/permission/);
    await expect(admin(() => db.query("select * from public.marketing_reservar()"))).rejects.toThrow(/permission/);
    await expect(admin(() => db.query("select public.marketing_gastar($1,null,0,'x')", [c.clinicaA]))).rejects.toThrow(/permission/);
    await expect(comoAnonimo(db, () => db.query("select * from public.marketing_posts"))).rejects.toThrow(/permission/);
    // atendente não muda a configuração
    await comoUsuario(db, c.atendenteA, () => db.query("update public.marketing_config set automatico=true"));
    expect(await q("select 1 from public.marketing_config where automatico")).toHaveLength(0);
  });
});

describe("fila da equipe", () => {
  it("um trabalho nunca é entregue duas vezes enquanto a reserva vale", async () => {
    const id = await novo("redacao", null);
    expect(await reservar()).toMatchObject({ tipo: "redacao", id, clinica: c.clinicaA });
    expect(await reservar()).toBeUndefined();
    await db.query("update public.marketing_posts set reservado_ate = now() - interval '1 minute'");
    expect((await reservar()).id).toBe(id);
  });
  it("publicação na hora marcada passa na frente e respeita a data", async () => {
    await novo("redacao", null);
    const id = await novo();
    await aprovar(id, 1, new Date(Date.now() + 3600_000).toISOString());
    expect((await reservar()).tipo).toBe("redacao");
    expect(await reservar()).toBeUndefined();
    await db.query("update public.marketing_posts set publicar_em = now() where id=$1", [id]);
    expect(await reservar()).toMatchObject({ tipo: "agendado", id });
  });
  it("servidor desligado por mais de um dia: não publica atrasado", async () => {
    const id = await novo();
    await aprovar(id);
    await db.query("update public.marketing_posts set publicar_em = now() - interval '25 hours'");
    expect(await reservar()).toBeUndefined();
    expect(await post(id)).toMatchObject({ status: "falhou", erro: expect.stringContaining("desligado") });
  });
  it("depois de 3 interrupções no mesmo passo para de insistir", async () => {
    const id = await novo("midia", null);
    await db.query("update public.marketing_posts set tentativas=3");
    expect(await reservar()).toBeUndefined();
    expect((await post(id)).status).toBe("falhou");
  });
  it("clique duplo não duplica o pedido, e a análise vem antes do plano", async () => {
    await admin(() => db.query("select public.marketing_pedir('plano','',2)"));
    await expect(admin(() => db.query("select public.marketing_pedir('plano','',2)"))).rejects.toThrow(/já está fazendo/);
    await admin(() => db.query("select public.marketing_pedir('analise')"));
    expect((await reservar()).tipo).toBe("analise");
    expect(await reservar()).toBeUndefined();
  });
  it("modo automático: uma vez por semana, e para se a aprovação estiver acumulada", async () => {
    const rodar = async () => (await um<{ n: number }>("select public.marketing_semana() as n")).n;
    expect(await rodar()).toBe(0);
    await db.query("update public.marketing_config set automatico=true, posts_semana=4 where clinica_id=$1", [c.clinicaA]);
    expect(await rodar()).toBe(1);
    expect(await rodar()).toBe(0);
    expect(await um("select quantidade from public.marketing_pedidos")).toEqual({ quantidade: 4 });
    await db.query("delete from public.marketing_pedidos");
    for (let i = 0; i < 10; i++) await novo();
    expect(await rodar()).toBe(0);
  });
  it("refazer mantém a mídia, e só passa a criar com IA quando pedido", async () => {
    const id = await novo();
    await admin(() => db.query("select public.marketing_refazer($1,'mais curto',false)", [id]));
    expect(await post(id)).toMatchObject({ status: "redacao", midia_caminho: "a/b.jpg" });
    await db.query("update public.marketing_posts set status='aprovacao', midia_propria=true");
    await admin(() => db.query("select public.marketing_refazer($1,'',true)", [id]));
    expect(await post(id)).toMatchObject({ status: "redacao", midia_caminho: null, midia_propria: false });
  });
});

it("teto mensal: anota antes e recusa o que passaria do limite; mês anterior não conta", async () => {
  await db.query("update public.marketing_config set limite_mensal_usd=1");
  const gastar = async (v: number) => (await um<{ r: number | null }>("select public.marketing_gastar($1,null,$2,'vídeo') as r", [c.clinicaA, v])).r !== null;
  expect(await gastar(0.6)).toBe(true);
  expect(await gastar(0.6)).toBe(false);
  expect(await gastar(0.4)).toBe(true);
  await db.query("update public.marketing_atividades set created_at = now() - interval '40 days'");
  expect(await gastar(1)).toBe(true);
});

describe("sem Instagram e carrossel", () => {
  const paginas = (n: number, desenhadas = true) => JSON.stringify(Array.from({ length: n }, (_, i) => ({ titulo: `T${i}`, texto: "x", ...(desenhadas ? { caminho: `a/${i}.jpg` } : {}) })));
  const carrossel = async (slides: string) => (await um<{ id: string }>("insert into public.marketing_posts (clinica_id, formato, tema, legenda, midia_caminho, midia_mime, status, slides) values ($1,'carrossel','Mitos','Texto','a/0.jpg','image/jpeg','aprovacao',$2) returning id", [c.clinicaA, slides])).id;
  it("cria e planeja sem configuração, com teto padrão; aprovar cobra a identificação do profissional", async () => {
    await db.query("delete from public.marketing_config");
    for (const f of ["imagem", "reel", "carrossel"]) await admin(() => db.query("select public.marketing_criar_post('Tema bom',$1,'',false)", [f]));
    await admin(() => db.query("select public.marketing_pedir('plano','',2)"));
    const gastar = async (v: number) => (await um<{ r: number | null }>("select public.marketing_gastar($1,null,$2,'x') as r", [c.clinicaA, v])).r !== null;
    expect([await gastar(9.9), await gastar(0.6)]).toEqual([true, false]);
    await expect(aprovar(await novo())).rejects.toThrow(/identificação do profissional/);
  });
  it("sem identificação, só aprova quem declara estar ciente, e isso fica gravado; as outras travas continuam", async () => {
    const ciente = (id: string, publiquei = false, u = c.adminA) => comoUsuario(db, u, () => db.query("select public.marketing_aprovar_ciente($1,1,null,$2)", [id, publiquei]));
    const comAssinatura = await novo();
    await ciente(comAssinatura);
    expect(await post(comAssinatura)).toMatchObject({ sem_identificacao: false, texto_final: "Texto do post\n\nDra. Ana · CRO-SP 123\n\n#saude" });
    await db.query("delete from public.marketing_config");
    const [a, b] = [await novo(), await novo()];
    for (const u of [c.atendenteA, c.adminB]) await expect(ciente(a, false, u)).rejects.toThrow();
    await expect(comoAnonimo(db, () => db.query("select public.marketing_aprovar_ciente($1,1)", [a]))).rejects.toThrow(/permission denied/);
    await expect(admin(() => db.query("select public.marketing_aprovar_interno($1,1,null,true)", [a]))).rejects.toThrow(/permission denied/);
    await expect(admin(() => db.query("select public.marketing_publiquei($1,1)", [a]))).rejects.toThrow(/identificação do profissional/);
    await expect(ciente(await novo("aprovacao", null))).rejects.toThrow(/foto ou o vídeo/);
    await ciente(a);
    expect(await post(a)).toMatchObject({ status: "agendado", sem_identificacao: true, aprovado_por: c.adminA, texto_final: "Texto do post\n\n#saude" });
    await ciente(b, true);
    expect(await post(b)).toMatchObject({ status: "publicado", sem_identificacao: true });
  });
  it("carrossel só é aprovado com as páginas desenhadas, e mudar uma página cancela a aprovação", async () => {
    await expect(aprovar(await carrossel(paginas(1)))).rejects.toThrow(/páginas do carrossel/);
    await expect(aprovar(await carrossel(paginas(3, false)))).rejects.toThrow(/páginas do carrossel/);
    const id = await carrossel(paginas(3));
    await aprovar(id);
    expect((await post(id)).status).toBe("agendado");
    await db.query("update public.marketing_posts set slides=$2 where id=$1", [id, paginas(4)]);
    expect(await post(id)).toMatchObject({ status: "aprovacao", aprovado_em: null, versao: 2 });
  });
  it("“já publiquei” congela o texto e nunca entra na fila de envio; só o administrador da clínica marca", async () => {
    const id = await novo();
    for (const u of [c.atendenteA, c.adminB]) await expect(comoUsuario(db, u, () => db.query("select public.marketing_publiquei($1,1)", [id]))).rejects.toThrow();
    await expect(admin(() => db.query("select public.marketing_publiquei($1,9)", [id]))).rejects.toThrow(/mudou depois/);
    await admin(() => db.query("select public.marketing_publiquei($1,1)", [id]));
    expect(await post(id)).toMatchObject({ status: "publicado", texto_final: expect.stringContaining("Dra. Ana") });
    expect(await reservar()).toBeUndefined();
  });
  it("refazer com foto nova limpa a capa e as páginas; sem ela, mantém", async () => {
    const id = await carrossel(paginas(3));
    await db.query("update public.marketing_posts set foto_capa='a/foto.jpg', midia_ia=true");
    await admin(() => db.query("select public.marketing_refazer($1,'',false)", [id]));
    expect(await um("select foto_capa, jsonb_array_length(slides) n from public.marketing_posts")).toEqual({ foto_capa: "a/foto.jpg", n: 3 });
    await db.query("update public.marketing_posts set status='aprovacao'");
    await admin(() => db.query("select public.marketing_refazer($1,'',true)", [id]));
    expect(await um("select foto_capa, jsonb_array_length(slides) n, midia_ia from public.marketing_posts")).toEqual({ foto_capa: null, n: 0, midia_ia: false });
  });
});

it("o arquivo de atualização e o tudo-em-um trazem as mesmas migrations, que podem rodar de novo", async () => {
  const lf = (f: string) => readFileSync(f, "utf8").replace(/\r\n/g, "\n").trimEnd();
  const atualizar = lf("supabase/atualizar-0030-e-0031.sql");
  for (const f of ["0030_marketing", "0031_marketing_carrossel"]) {
    const m = lf(`supabase/migrations/${f}.sql`);
    expect(atualizar).toContain(m);
    expect(lf("supabase/tudo-em-um.sql")).toContain(m);
  }
  const m32 = lf("supabase/migrations/0032_aprovar_sem_identificacao.sql");
  for (const f of ["atualizar-0032", "tudo-em-um"]) expect(lf(`supabase/${f}.sql`)).toContain(m32);
  await admin(() => db.query("select public.marketing_criar_post('Tema bom','carrossel','',false)")); // já com dados da 0031
  await db.exec(atualizar);
  for (let i = 0; i < 2; i++) await db.exec(lf("supabase/atualizar-0032.sql"));
  await db.query("delete from public.marketing_config");
  await admin(() => db.query("select public.marketing_criar_post('Tema bom','carrossel','',false)"));
});
