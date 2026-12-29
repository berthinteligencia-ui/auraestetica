/**
 * Seed de DEMONSTRAÇÃO: cria a "Clínica Demo" com um usuário de cada papel,
 * 3 profissionais, 2 salas, 6 serviços e 15 clientes (CPF e notas cifrados).
 *
 *   npm run seed                 # cria (ignora se a clínica demo já existir)
 *   npm run seed -- --dry-run    # só mostra o plano, sem tocar no banco
 *
 * NÃO use em produção. Senha dos usuários demo: SEED_SENHA (ou gerada e exibida uma vez).
 */
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { cifrar } from "../src/lib/crypto/aesgcm";
import { hashCpf } from "../src/lib/crypto/hmac";
import { clienteAdmin } from "./_comum";
import { cpfValidoDe, NOMES, ORIGENS, PROFISSIONAIS, SALAS, SERVICOS, USUARIOS, EXPEDIENTE } from "./dados-seed";

const NOME_CLINICA = "Clínica Demo";
const DRY = process.argv.includes("--dry-run");

async function main() {
  if (existsSync(".env.local")) process.loadEnvFile(".env.local");
  const senha = process.env.SEED_SENHA ?? `${randomBytes(6).toString("hex")}Aa1`;

  if (DRY) {
    // valida a cadeia de cifragem/hash sem tocar no banco
    process.env.ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
    process.env.CPF_HASH_PEPPER ??= randomBytes(16).toString("hex");
    const amostra = cpfValidoDe(1);
    console.log(`[dry-run] ${USUARIOS.length} usuários, ${PROFISSIONAIS.length} profissionais, ${SALAS.length} salas, ${SERVICOS.length} serviços, ${NOMES.length} clientes`);
    console.log(`[dry-run] CPF de amostra ${amostra} -> cifrado ${cifrar(amostra).slice(0, 14)}… hash ${hashCpf(amostra).slice(0, 12)}…`);
    return;
  }

  const admin = clienteAdmin();
  const { data: existente } = await admin.from("clinicas").select("id").eq("nome", NOME_CLINICA).maybeSingle();
  if (existente) {
    console.log(`A "${NOME_CLINICA}" já existe — nada a fazer.`);
    return;
  }

  const { data: clinica, error: eC } = await admin.from("clinicas").insert({ nome: NOME_CLINICA, ramo: "Odontologia e fisioterapia", telefone: "(11) 3333-4444", endereco: { logradouro: "Rua das Flores", numero: "100", bairro: "Centro", cidade: "São Paulo", uf: "SP", cep: "01000-000" } }).select("id").single();
  if (eC) throw new Error(eC.message);
  const clinicaId = clinica.id as string;

  const ids = new Map<string, string>();
  for (const u of USUARIOS) {
    const { data, error } = await admin.auth.admin.createUser({ email: u.email, password: senha, email_confirm: true, user_metadata: { nome: u.nome } });
    if (error || !data.user) throw new Error(`Usuário ${u.email}: ${error?.message}`);
    ids.set(u.email, data.user.id);
    const { error: e2 } = await admin.from("usuarios").insert({ id: data.user.id, clinica_id: clinicaId, nome: u.nome, email: u.email, papel: u.papel });
    if (e2) throw new Error(e2.message);
  }

  const profIds: string[] = [];
  for (const p of PROFISSIONAIS) {
    const { usuario, ...resto } = p as typeof p & { usuario?: string };
    const { data, error } = await admin.from("profissionais").insert({ ...resto, clinica_id: clinicaId, usuario_id: usuario ? ids.get(usuario) : null }).select("id").single();
    if (error) throw new Error(error.message);
    profIds.push(data.id);
  }
  const { error: eH } = await admin.from("horarios_trabalho").insert(profIds.flatMap((p) => EXPEDIENTE.map((h) => ({ ...h, clinica_id: clinicaId, profissional_id: p }))));
  if (eH) throw new Error(eH.message);
  const { error: eS } = await admin.from("salas").insert(SALAS.map((s) => ({ ...s, clinica_id: clinicaId })));
  if (eS) throw new Error(eS.message);

  for (const s of SERVICOS) {
    const { data, error } = await admin.from("servicos").insert({ ...s, clinica_id: clinicaId }).select("id").single();
    if (error) throw new Error(error.message);
    const fisio = s.nome.includes("fisioterapia");
    const habilitados = fisio ? [profIds[2]] : profIds.slice(0, 2);
    await admin.from("servico_profissionais").insert(habilitados.map((p) => ({ clinica_id: clinicaId, servico_id: data.id, profissional_id: p })));
  }

  const { data: etapas } = await admin.from("etapas_funil").select("id, slug").eq("clinica_id", clinicaId);
  const etapa = (slug: string) => etapas?.find((e) => e.slug === slug)?.id ?? null;
  const slugs = ["novo", "em_conversa", "agendado", "compareceu", "recorrente"];

  const clientes = NOMES.map((nome, i) => {
    const cpf = cpfValidoDe(i + 1);
    return {
      clinica_id: clinicaId,
      nome,
      telefone_e164: `+55119${String(90000000 + i * 1111).padStart(8, "0")}`,
      email: i % 3 === 0 ? `${nome.split(" ")[0].toLowerCase()}@example.com` : null,
      cpf_cifrado: cifrar(cpf),
      cpf_hash: hashCpf(cpf),
      data_nascimento: `19${70 + (i % 30)}-${String((i % 12) + 1).padStart(2, "0")}-${String((i % 27) + 1).padStart(2, "0")}`,
      origem: ORIGENS[i % ORIGENS.length],
      status: i < 4 ? "lead" : "ativo",
      etapa_funil_id: etapa(slugs[i % slugs.length]),
      responsavel_id: ids.get("atendente.demo@example.com"),
    };
  });
  const { data: criados, error: eCli } = await admin.from("clientes").insert(clientes).select("id");
  if (eCli) throw new Error(eCli.message);
  await admin.from("consentimentos").insert(criados!.map((c) => ({ clinica_id: clinicaId, cliente_id: c.id, tipo: "tratamento_dados", concedido: true, versao_termo: "v1", canal: "presencial", registrado_por: ids.get("atendente.demo@example.com") })));

  // Alguns agendamentos de exemplo nos próximos dias úteis (usa as regras reais do banco).
  const { data: servs } = await admin.from("servicos").select("id, nome").eq("clinica_id", clinicaId).in("nome", ["Consulta de avaliação", "Retorno"]);
  const consulta = servs?.find((x) => x.nome === "Consulta de avaliação")?.id;
  if (consulta) {
    const dias: string[] = [];
    for (let d = new Date(); dias.length < 3; d = new Date(d.getTime() + 86400000)) {
      if (d.getTime() - Date.now() > 3 * 3600000 && d.getUTCDay() >= 1 && d.getUTCDay() <= 5) dias.push(d.toISOString().slice(0, 10));
    }
    const horas = ["13:00", "14:00", "17:00"]; // UTC; em São Paulo (UTC-3) = 10h, 11h e 14h, dentro do expediente
    for (let i = 0; i < dias.length; i++) {
      const { error } = await admin.rpc("agenda_criar", { p_clinica: clinicaId, p_cliente: criados![i].id, p_servico: consulta, p_profissional: profIds[0], p_inicio: `${dias[i]}T${horas[i]}:00Z`, p_origem: "painel", p_encaixe: true });
      if (error) console.warn("  (agendamento de exemplo ignorado: " + error.message + ")");
    }
  }

  console.log(`✔ ${NOME_CLINICA} criada.\n  Usuários (senha: ${senha}):`);
  USUARIOS.forEach((u) => console.log(`   - ${u.papel.padEnd(12)} ${u.email}`));
}

main().catch((e) => {
  console.error(e.message ?? e);
  process.exit(1);
});
