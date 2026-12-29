import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { cpfValido } from "@/lib/formatos/cpf";
import { EXPEDIENTE, NOMES, PROFISSIONAIS, SALAS, SERVICOS, USUARIOS, cpfValidoDe } from "../../scripts/dados-seed";
import { criarBanco } from "./harness";

describe("dados do seed", () => {
  it("geram CPFs válidos e distintos", () => {
    const cpfs = NOMES.map((_, i) => cpfValidoDe(i + 1));
    expect(cpfs.every(cpfValido)).toBe(true);
    expect(new Set(cpfs).size).toBe(cpfs.length);
  });

  it("respeitam todas as constraints do schema (inserção real no Postgres de teste)", async () => {
    const db = await criarBanco();
    const clinica = (await db.query<{ id: string }>("insert into public.clinicas (nome) values ('Clínica Demo') returning id")).rows[0].id;

    const ids = new Map<string, string>();
    for (const u of USUARIOS) {
      const id = randomUUID();
      ids.set(u.email, id);
      await db.query("insert into auth.users (id, email) values ($1,$2)", [id, u.email]);
      await db.query("insert into public.usuarios (id, clinica_id, nome, email, papel) values ($1,$2,$3,$4,$5)", [id, clinica, u.nome, u.email, u.papel]);
    }

    const profIds: string[] = [];
    for (const p of PROFISSIONAIS) {
      const usuario = (p as { usuario?: string }).usuario;
      const r = await db.query<{ id: string }>(
        "insert into public.profissionais (clinica_id, nome, especialidade, registro_conselho, cor, comissao_percentual, usuario_id) values ($1,$2,$3,$4,$5,$6,$7) returning id",
        [clinica, p.nome, p.especialidade, p.registro_conselho, p.cor, p.comissao_percentual, usuario ? ids.get(usuario) : null],
      );
      profIds.push(r.rows[0].id);
    }
    for (const p of profIds) for (const h of EXPEDIENTE) await db.query("insert into public.horarios_trabalho (clinica_id, profissional_id, dia_semana, hora_inicio, hora_fim) values ($1,$2,$3,$4,$5)", [clinica, p, h.dia_semana, h.hora_inicio, h.hora_fim]);
    for (const s of SALAS) await db.query("insert into public.salas (clinica_id, nome, descricao) values ($1,$2,$3)", [clinica, s.nome, s.descricao]);

    for (const s of SERVICOS) {
      const x = s as Record<string, unknown>;
      const r = await db.query<{ id: string }>(
        "insert into public.servicos (clinica_id, nome, duracao_min, intervalo_apos_min, preco_centavos, exige_sinal, sinal_tipo, sinal_percentual, sinal_centavos, orientacoes_preparo) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning id",
        [clinica, s.nome, s.duracao_min, x.intervalo_apos_min ?? 0, s.preco_centavos, s.exige_sinal, x.sinal_tipo ?? null, x.sinal_percentual ?? null, x.sinal_centavos ?? null, x.orientacoes_preparo ?? null],
      );
      await db.query("insert into public.servico_profissionais (clinica_id, servico_id, profissional_id) values ($1,$2,$3)", [clinica, r.rows[0].id, profIds[0]]);
    }

    const etapa = (await db.query<{ id: string }>("select id from public.etapas_funil where clinica_id=$1 and slug='novo'", [clinica])).rows[0].id;
    for (let i = 0; i < NOMES.length; i++) {
      const cpf = cpfValidoDe(i + 1);
      await db.query(
        "insert into public.clientes (clinica_id, nome, telefone_e164, cpf_cifrado, cpf_hash, data_nascimento, etapa_funil_id) values ($1,$2,$3,$4,$5,$6,$7)",
        [clinica, NOMES[i], `+55119${String(90000000 + i * 1111).padStart(8, "0")}`, `v1:${cpf}`, `h-${cpf}`, `19${70 + (i % 30)}-${String((i % 12) + 1).padStart(2, "0")}-${String((i % 27) + 1).padStart(2, "0")}`, etapa],
      );
    }
    // Expediente do seed não pode violar a exclusão de blocos sobrepostos
    const hs = await db.query<{ n: number }>("select count(*)::int n from public.horarios_trabalho");
    expect(hs.rows[0].n).toBe(PROFISSIONAIS.length * EXPEDIENTE.length);
    const n = await db.query<{ n: number }>("select count(*)::int n from public.clientes");
    expect(n.rows[0].n).toBe(NOMES.length);
    await db.close();
  });
});
