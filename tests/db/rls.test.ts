import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { comoAnonimo, comoUsuario, criarBanco, criarCenario, type Cenario } from "./harness";

let db: PGlite;
let c: Cenario;

const TEL_A = "+5511999990001";
const TEL_B = "+5511999990002";

beforeAll(async () => {
  db = await criarBanco();
  c = await criarCenario(db);
  // Um cliente em cada clínica (inserido como superusuário)
  await db.query(
    "insert into public.clientes (clinica_id, nome, telefone_e164) values ($1,'Cliente A',$2),($3,'Cliente B',$4)",
    [c.clinicaA, TEL_A, c.clinicaB, TEL_B],
  );
});

afterAll(async () => {
  await db.close();
});

const rejeita = async (p: Promise<unknown>, padrao: RegExp) => {
  await expect(p).rejects.toThrow(padrao);
};

describe("migrations e provisionamento", () => {
  it("aplica todas as migrations e cria funil e tags padrão por clínica", async () => {
    const funil = await db.query<{ n: number }>(
      "select count(*)::int as n from public.etapas_funil where clinica_id = $1",
      [c.clinicaA],
    );
    expect(funil.rows[0].n).toBe(6);
    const tags = await db.query<{ n: number }>(
      "select count(*)::int as n from public.tags where clinica_id = $1",
      [c.clinicaB],
    );
    expect(tags.rows[0].n).toBe(5);
  });
});

describe("isolamento entre clínicas", () => {
  it("usuário da clínica A só enxerga dados da A", async () => {
    const r = await comoUsuario(db, c.adminA, () => db.query<{ nome: string }>("select nome from public.clientes"));
    expect(r.rows.map((x) => x.nome)).toEqual(["Cliente A"]);

    const u = await comoUsuario(db, c.adminA, () => db.query("select id from public.usuarios"));
    expect(u.rows).toHaveLength(4);

    const clin = await comoUsuario(db, c.adminA, () => db.query("select id from public.clinicas"));
    expect(clin.rows).toHaveLength(1);
  });

  it("não consegue inserir registro em outra clínica", async () => {
    await rejeita(
      comoUsuario(db, c.adminA, () =>
        db.query("insert into public.clientes (clinica_id, nome, telefone_e164) values ($1,'Invasor','+5511999990003')", [
          c.clinicaB,
        ]),
      ),
      /row-level security/i,
    );
  });

  it("não consegue alterar nem apagar dados de outra clínica (0 linhas afetadas)", async () => {
    const upd = await comoUsuario(db, c.adminA, () =>
      db.query("update public.clientes set nome = 'Hackeado' where clinica_id = $1", [c.clinicaB]),
    );
    expect(upd.affectedRows).toBe(0);
    const del = await comoUsuario(db, c.adminA, () =>
      db.query("delete from public.clientes where clinica_id = $1", [c.clinicaB]),
    );
    expect(del.affectedRows).toBe(0);
  });

  it("FK composta impede ligar serviço de uma clínica a profissional de outra", async () => {
    const s = await db.query<{ id: string }>(
      "insert into public.servicos (clinica_id, nome, duracao_min, preco_centavos) values ($1,'Limpeza',30,15000) returning id",
      [c.clinicaA],
    );
    const p = await db.query<{ id: string }>(
      "insert into public.profissionais (clinica_id, nome) values ($1,'Dra. B') returning id",
      [c.clinicaB],
    );
    await rejeita(
      db.query(
        "insert into public.servico_profissionais (clinica_id, servico_id, profissional_id) values ($1,$2,$3)",
        [c.clinicaA, s.rows[0].id, p.rows[0].id],
      ),
      /foreign key/i,
    );
  });

  it("usuário desativado não enxerga nada", async () => {
    await db.query("update public.usuarios set ativo = false where id = $1", [c.financeiroA]);
    const r = await comoUsuario(db, c.financeiroA, () => db.query("select id from public.clientes"));
    expect(r.rows).toHaveLength(0);
    await db.query("update public.usuarios set ativo = true where id = $1", [c.financeiroA]);
  });

  it("anônimo não acessa nenhuma tabela", async () => {
    await rejeita(comoAnonimo(db, () => db.query("select * from public.clientes")), /permission denied/i);
    await rejeita(comoAnonimo(db, () => db.query("select * from public.usuarios")), /permission denied/i);
  });
});

describe("matriz de papéis", () => {
  it("atendente cria cliente; profissional e financeiro não", async () => {
    await comoUsuario(db, c.atendenteA, () =>
      db.query("insert into public.clientes (clinica_id, nome, telefone_e164) values ($1,'Novo','+5511999990010')", [
        c.clinicaA,
      ]),
    );
    for (const uid of [c.profissionalA, c.financeiroA]) {
      await rejeita(
        comoUsuario(db, uid, () =>
          db.query("insert into public.clientes (clinica_id, nome, telefone_e164) values ($1,'X','+5511999990011')", [
            c.clinicaA,
          ]),
        ),
        /row-level security/i,
      );
    }
  });

  it("financeiro lê todos os clientes; profissional só os que atende (nenhum, sem agendamentos)", async () => {
    const fin = await comoUsuario(db, c.financeiroA, () => db.query("select id from public.clientes"));
    expect(fin.rows.length).toBeGreaterThan(0);
    const prof = await comoUsuario(db, c.profissionalA, () => db.query("select id from public.clientes"));
    expect(prof.rows).toHaveLength(0);
  });

  it("só admin escreve em serviços", async () => {
    const ins = (uid: string) =>
      comoUsuario(db, uid, () =>
        db.query(
          "insert into public.servicos (clinica_id, nome, duracao_min, preco_centavos) values ($1,'Clareamento',60,50000)",
          [c.clinicaA],
        ),
      );
    await rejeita(ins(c.atendenteA), /row-level security/i);
    await ins(c.adminA);
  });

  it("serviço que exige sinal precisa de tipo e valor", async () => {
    await rejeita(
      db.query(
        "insert into public.servicos (clinica_id, nome, duracao_min, preco_centavos, exige_sinal) values ($1,'S',30,100,true)",
        [c.clinicaA],
      ),
      /check constraint/i,
    );
  });

  it("sinal: exatamente um dos dois campos, coerente com o tipo, e nunca maior que o preço", async () => {
    const ins = (cols: string, vals: string) =>
      db.query(`insert into public.servicos (clinica_id, nome, duracao_min, preco_centavos, exige_sinal, ${cols}) values ($1,'Teste sinal',30,10000,true,${vals})`, [c.clinicaA]);
    await ins("sinal_tipo, sinal_percentual", "'percentual', 12.5");
    await ins("sinal_tipo, sinal_centavos", "'valor', 5000");
    await rejeita(ins("sinal_tipo, sinal_centavos", "'valor', 20000"), /check constraint/i); // maior que o preço
    await rejeita(ins("sinal_tipo, sinal_percentual", "'percentual', 150"), /check constraint/i);
    await rejeita(ins("sinal_tipo, sinal_percentual, sinal_centavos", "'percentual', 10, 500"), /check constraint/i); // os dois
    await rejeita(
      db.query("insert into public.servicos (clinica_id, nome, duracao_min, preco_centavos, sinal_percentual) values ($1,'Sem exigir',30,100,10)", [c.clinicaA]),
      /check constraint/i,
    ); // valor de sinal sem exigir sinal
  });

  it("anon não executa funções do sistema", async () => {
    for (const fn of ["public.auth_papel()", "public.auth_clinica_id()", "public.registrar_ultimo_acesso()", "public.tem_papel('admin')"]) {
      await rejeita(comoAnonimo(db, () => db.query(`select ${fn}`)), /permission denied/i);
    }
  });

  it("financeiro não lê consentimentos nem logs de auditoria", async () => {
    const r = await comoUsuario(db, c.financeiroA, () => db.query("select id from public.consentimentos"));
    expect(r.rows).toHaveLength(0);
    const l = await comoUsuario(db, c.financeiroA, () => db.query("select id from public.logs_auditoria"));
    expect(l.rows).toHaveLength(0);
  });
});

describe("usuários e papéis", () => {
  it("atendente não consegue mudar o próprio papel", async () => {
    const r = await comoUsuario(db, c.atendenteA, () =>
      db.query("update public.usuarios set papel = 'admin' where id = $1", [c.atendenteA]),
    );
    expect(r.affectedRows).toBe(0);
    const p = await db.query<{ papel: string }>("select papel from public.usuarios where id = $1", [c.atendenteA]);
    expect(p.rows[0].papel).toBe("atendente");
  });

  it("admin altera papel de outro usuário da própria clínica, mas não de outra", async () => {
    await comoUsuario(db, c.adminA, () =>
      db.query("update public.usuarios set papel = 'financeiro' where id = $1", [c.profissionalA]),
    );
    const outra = await comoUsuario(db, c.adminA, () =>
      db.query("update public.usuarios set papel = 'atendente' where id = $1", [c.adminB]),
    );
    expect(outra.affectedRows).toBe(0);
    await db.query("update public.usuarios set papel = 'profissional' where id = $1", [c.profissionalA]);
  });

  it("papel inexistente é recusado", async () => {
    await rejeita(
      db.query("update public.usuarios set papel = 'superuser' where id = $1", [c.atendenteA]),
      /foreign key/i,
    );
  });

  it("não deixa a clínica sem administrador", async () => {
    await rejeita(
      db.query("update public.usuarios set papel = 'atendente' where id = $1", [c.adminB]),
      /pelo menos um administrador/i,
    );
    await rejeita(db.query("update public.usuarios set ativo = false where id = $1", [c.adminB]), /administrador/i);
  });

  it("permite rebaixar um admin quando existe outro", async () => {
    await db.query("update public.usuarios set papel = 'admin' where id = $1", [c.atendenteA]);
    await db.query("update public.usuarios set papel = 'atendente' where id = $1", [c.adminA]);
    // restaura
    await db.query("update public.usuarios set papel = 'admin' where id = $1", [c.adminA]);
    await db.query("update public.usuarios set papel = 'atendente' where id = $1", [c.atendenteA]);
  });

  it("não permite trocar a clínica de um usuário", async () => {
    await rejeita(
      db.query("update public.usuarios set clinica_id = $1 where id = $2", [c.clinicaB, c.atendenteA]),
      /trocar o id ou a clínica|foreign key/i,
    );
  });

  it("atualizar_meu_perfil altera só nome/telefone do próprio usuário", async () => {
    await comoUsuario(db, c.atendenteA, () => db.query("select public.atualizar_meu_perfil('Maria Atendente','+5511988887777')"));
    const r = await db.query<{ nome: string; papel: string }>("select nome, papel from public.usuarios where id = $1", [
      c.atendenteA,
    ]);
    expect(r.rows[0]).toEqual({ nome: "Maria Atendente", papel: "atendente" });
  });

  it("meu_perfil devolve papel e clínica do usuário logado", async () => {
    const r = await comoUsuario(db, c.atendenteA, () =>
      db.query<{ papel: string; clinica_nome: string }>("select papel, clinica_nome from public.meu_perfil"),
    );
    expect(r.rows).toEqual([{ papel: "atendente", clinica_nome: "Clínica A" }]);
  });
});

describe("consentimentos, notas e auditoria", () => {
  let clienteId: string;

  beforeAll(async () => {
    const r = await db.query<{ id: string }>("select id from public.clientes where telefone_e164 = $1", [TEL_A]);
    clienteId = r.rows[0].id;
    // o profissional precisa atender o cliente para enxergá-lo (RLS)
    const p = await db.query<{ id: string }>(
      "insert into public.profissionais (clinica_id, nome, usuario_id) values ($1,'Dr. Vinculado',$2) returning id",
      [c.clinicaA, c.profissionalA],
    );
    const sv = await db.query<{ id: string }>(
      "insert into public.servicos (clinica_id, nome, duracao_min, preco_centavos) values ($1,'Consulta nota',30,10000) returning id",
      [c.clinicaA],
    );
    await db.query(
      "insert into public.agendamentos (clinica_id, cliente_id, profissional_id, servico_id, inicio, fim, preco_centavos) values ($1,$2,$3,$4, now() + interval '30 days', now() + interval '30 days 30 minutes', 10000)",
      [c.clinicaA, clienteId, p.rows[0].id, sv.rows[0].id],
    );
  });

  it("atendente registra consentimento com data/hora; registrado_por precisa ser ele mesmo", async () => {
    await comoUsuario(db, c.atendenteA, () =>
      db.query(
        "insert into public.consentimentos (clinica_id, cliente_id, tipo, concedido, versao_termo, canal, registrado_por) values ($1,$2,'tratamento_dados',true,'v1','painel',$3)",
        [c.clinicaA, clienteId, c.atendenteA],
      ),
    );
    await rejeita(
      comoUsuario(db, c.atendenteA, () =>
        db.query(
          "insert into public.consentimentos (clinica_id, cliente_id, tipo, concedido, versao_termo, canal, registrado_por) values ($1,$2,'marketing',true,'v1','painel',$3)",
          [c.clinicaA, clienteId, c.adminA],
        ),
      ),
      /row-level security/i,
    );
  });

  it("consentimentos são imutáveis, até para o superusuário", async () => {
    await rejeita(db.query("update public.consentimentos set concedido = false"), /imutável/i);
    await rejeita(db.query("delete from public.consentimentos"), /imutável/i);
    await rejeita(
      comoUsuario(db, c.atendenteA, () => db.query("delete from public.consentimentos")),
      /permission denied/i,
    );
  });

  it("notas internas: autor é o usuário logado e ninguém edita/apaga", async () => {
    await comoUsuario(db, c.profissionalA, () =>
      db.query(
        "insert into public.cliente_notas (clinica_id, cliente_id, autor_tipo, autor_id, texto_cifrado) values ($1,$2,'usuario',$3,'v1:cifrado')",
        [c.clinicaA, clienteId, c.profissionalA],
      ),
    );
    await rejeita(
      comoUsuario(db, c.profissionalA, () =>
        db.query(
          "insert into public.cliente_notas (clinica_id, cliente_id, autor_tipo, autor_id, texto_cifrado) values ($1,$2,'usuario',$3,'x')",
          [c.clinicaA, clienteId, c.adminA],
        ),
      ),
      /row-level security/i,
    );
    await rejeita(
      comoUsuario(db, c.profissionalA, () => db.query("update public.cliente_notas set texto_cifrado = 'y'")),
      /permission denied/i,
    );
    const fin = await comoUsuario(db, c.financeiroA, () => db.query("select id from public.cliente_notas"));
    expect(fin.rows).toHaveLength(0);
  });

  it("alteração de cliente gera log com o usuário; só admin lê os logs", async () => {
    await comoUsuario(db, c.atendenteA, () =>
      db.query("update public.clientes set email = 'maria@exemplo.com' where id = $1", [clienteId]),
    );
    const admin = await comoUsuario(db, c.adminA, () =>
      db.query<{ usuario_id: string; acao: string }>(
        "select usuario_id, acao from public.logs_auditoria where tabela = 'clientes' and registro_id = $1 and acao = 'UPDATE' and usuario_id is not null", // (o funil automático também gera UPDATE, sem usuário)
        [clienteId],
      ),
    );
    expect(admin.rows).toEqual([{ usuario_id: c.atendenteA, acao: "UPDATE" }]);

    // o log diz QUE o e-mail mudou, mas não guarda o valor (LGPD)
    const det = await db.query<{ depois: Record<string, unknown>; txt: string }>(
      "select depois, depois::text as txt from public.logs_auditoria where tabela='clientes' and registro_id=$1 and acao='UPDATE' and usuario_id is not null",
      [clienteId],
    );
    expect(det.rows[0].depois._campos_pessoais_alterados).toEqual(["email"]);
    expect(det.rows[0].txt).not.toContain("maria@exemplo.com");
    expect(det.rows[0].depois).toHaveProperty("status"); // campos não pessoais continuam auditados

    const aten = await comoUsuario(db, c.atendenteA, () => db.query("select id from public.logs_auditoria"));
    expect(aten.rows).toHaveLength(0);
  });

  it("logs de auditoria são imutáveis e isolados por clínica", async () => {
    await rejeita(db.query("delete from public.logs_auditoria"), /imutável/i);
    const outra = await comoUsuario(db, c.adminB, () =>
      db.query("select id from public.logs_auditoria where clinica_id = $1", [c.clinicaA]),
    );
    expect(outra.rows).toHaveLength(0);
  });

  it("registrar_evento grava leitura de ficha com o usuário logado", async () => {
    await comoUsuario(db, c.atendenteA, () =>
      db.query("select public.registrar_evento('LEITURA','clientes',$1)", [clienteId]),
    );
    const r = await db.query<{ usuario_id: string }>(
      "select usuario_id from public.logs_auditoria where acao = 'LEITURA' and registro_id = $1",
      [clienteId],
    );
    expect(r.rows[0].usuario_id).toBe(c.atendenteA);
  });
});

describe("LGPD: anonimização", () => {
  it("só admin anonimiza; remove dados pessoais, notas e tags, mantém consentimentos e gera log", async () => {
    const novo = await db.query<{ id: string }>(
      "insert into public.clientes (clinica_id, nome, telefone_e164, email, cpf_cifrado, cpf_hash, data_nascimento) values ($1,'Para Apagar','+5511999990050','a@b.com','v1:x','hash-apagar','1990-01-01') returning id",
      [c.clinicaA],
    );
    const cid = novo.rows[0].id;
    await db.query(
      "insert into public.consentimentos (clinica_id, cliente_id, tipo, concedido, versao_termo, canal) values ($1,$2,'tratamento_dados',true,'v1','presencial')",
      [c.clinicaA, cid],
    );
    await db.query(
      "insert into public.cliente_notas (clinica_id, cliente_id, autor_tipo, texto_cifrado) values ($1,$2,'sistema','v1:n')",
      [c.clinicaA, cid],
    );

    await rejeita(
      comoUsuario(db, c.atendenteA, () => db.query("select public.anonimizar_cliente($1)", [cid])),
      /Apenas administradores/i,
    );
    await rejeita(
      comoUsuario(db, c.adminB, () => db.query("select public.anonimizar_cliente($1)", [cid])),
      /não encontrado/i,
    );

    await comoUsuario(db, c.adminA, () => db.query("select public.anonimizar_cliente($1)", [cid]));

    const r = await db.query<Record<string, unknown>>("select * from public.clientes where id = $1", [cid]);
    expect(r.rows[0]).toMatchObject({
      nome: "Cliente anonimizado",
      email: null,
      cpf_cifrado: null,
      cpf_hash: null,
      data_nascimento: null,
      marketing_opt_out: true,
    });
    expect(r.rows[0].anonimizado_em).not.toBeNull();
    expect(String(r.rows[0].telefone_e164)).toMatch(/^\+999\d{9}$/);

    const notas = await db.query<{ n: number }>("select count(*)::int n from public.cliente_notas where cliente_id = $1", [cid]);
    expect(notas.rows[0].n).toBe(0);
    const cons = await db.query<{ n: number }>("select count(*)::int n from public.consentimentos where cliente_id = $1", [cid]);
    expect(cons.rows[0].n).toBe(1);
    const log = await db.query<{ usuario_id: string }>(
      "select usuario_id from public.logs_auditoria where acao = 'EXCLUSAO_LGPD' and registro_id = $1",
      [cid],
    );
    expect(log.rows).toEqual([{ usuario_id: c.adminA }]);

    // Nenhum dado pessoal pode sobrar nos logs imutáveis (nem do INSERT, nem do UPDATE)
    const logs = await db.query<{ texto: string }>(
      "select coalesce(antes::text,'') || coalesce(depois::text,'') as texto from public.logs_auditoria where registro_id = $1",
      [cid],
    );
    expect(logs.rows.length).toBeGreaterThan(0); // a trilha existe...
    const tudo = logs.rows.map((l) => l.texto).join("\n");
    for (const dado of ["Para Apagar", "+5511999990050", "a@b.com", "v1:x", "hash-apagar", "1990-01-01"]) {
      expect(tudo).not.toContain(dado); // ...mas sem os valores pessoais
    }

    // não anonimiza duas vezes
    await rejeita(
      comoUsuario(db, c.adminA, () => db.query("select public.anonimizar_cliente($1)", [cid])),
      /não encontrado/i,
    );
  });

  it("registrar_ultimo_acesso atualiza só o próprio usuário", async () => {
    await comoUsuario(db, c.atendenteA, () => db.query("select public.registrar_ultimo_acesso()"));
    const r = await db.query<{ id: string }>("select id from public.usuarios where ultimo_acesso is not null");
    expect(r.rows).toEqual([{ id: c.atendenteA }]);
  });
});

describe("clientes: integridade", () => {
  it("telefone deve estar em E.164 e ser único na clínica", async () => {
    await rejeita(
      db.query("insert into public.clientes (clinica_id, nome, telefone_e164) values ($1,'X','11999990001')", [
        c.clinicaA,
      ]),
      /check constraint/i,
    );
    await rejeita(
      db.query("insert into public.clientes (clinica_id, nome, telefone_e164) values ($1,'Dup',$2)", [
        c.clinicaA,
        TEL_A,
      ]),
      /unique|duplicate/i,
    );
  });

  it("o mesmo telefone pode existir em clínicas diferentes", async () => {
    await db.query("insert into public.clientes (clinica_id, nome, telefone_e164) values ($1,'Mesmo tel',$2)", [
      c.clinicaB,
      TEL_A,
    ]);
  });

  it("cpf_cifrado e cpf_hash andam juntos e o CPF é único por clínica", async () => {
    await rejeita(
      db.query(
        "insert into public.clientes (clinica_id, nome, telefone_e164, cpf_cifrado) values ($1,'X','+5511999990020','v1:abc')",
        [c.clinicaA],
      ),
      /check constraint/i,
    );
    await db.query(
      "insert into public.clientes (clinica_id, nome, telefone_e164, cpf_cifrado, cpf_hash) values ($1,'C1','+5511999990021','v1:a','h1')",
      [c.clinicaA],
    );
    await rejeita(
      db.query(
        "insert into public.clientes (clinica_id, nome, telefone_e164, cpf_cifrado, cpf_hash) values ($1,'C2','+5511999990022','v1:b','h1')",
        [c.clinicaA],
      ),
      /unique|duplicate/i,
    );
  });

  it("funil: etapa de outra clínica é recusada", async () => {
    const e = await db.query<{ id: string }>("select id from public.etapas_funil where clinica_id = $1 limit 1", [
      c.clinicaB,
    ]);
    await rejeita(
      db.query("update public.clientes set etapa_funil_id = $1 where telefone_e164 = $2 and clinica_id = $3", [
        e.rows[0].id,
        TEL_A,
        c.clinicaA,
      ]),
      /foreign key/i,
    );
  });
});
