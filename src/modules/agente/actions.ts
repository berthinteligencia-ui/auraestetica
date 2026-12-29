"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { errosDoZod, mensagemErroBanco, valoresDoForm, type EstadoAcao } from "@/lib/acoes";
import { PODE_ADMINISTRAR } from "@/lib/auth/papeis";
import { exigirPerfilAcao } from "@/lib/auth/sessao";
import { criarClienteServidor } from "@/lib/supabase/server";
import { listarModelos, testarIa } from "./agente";
import { apagarChave, gravarIa, iaDaClinica, lerChave } from "./dados";
import { ehProvedor, ErroIa, MODELO_VALIDO, type ModeloIa, type Provedor } from "./ia";

const schema = z.object({
  ativo: z.boolean(),
  pode_agendar: z.boolean(),
  nome: z.string().trim().min(1, "Informe o nome").max(40, "No máximo 40 caracteres"),
  instrucoes: z.string().trim().max(6000, "No máximo 6.000 caracteres"),
  comportamento: z.string().trim().max(3000, "No máximo 3.000 caracteres").optional(),
  limite_diario: z.coerce.number({ error: "Informe um número" }).int("Informe um número inteiro").min(1, "Mínimo 1").max(200, "Máximo 200"),
});

export async function salvarAgente(_: EstadoAcao, fd: FormData): Promise<EstadoAcao> {
  const perfil = await exigirPerfilAcao(PODE_ADMINISTRAR);
  const valores = valoresDoForm(fd);
  const s = (k: string) => String(fd.get(k) ?? "");
  // sem a migration 0034 a tela não mostra o campo: ele fica fora da gravação
  const comportamento = fd.has("comportamento") ? { comportamento: s("comportamento") } : {};
  const dados = schema.safeParse({ ...comportamento, ativo: fd.get("ativo") === "on", pode_agendar: fd.get("pode_agendar") === "on", nome: s("nome"), instrucoes: s("instrucoes"), limite_diario: s("limite_diario") });
  if (!dados.success) return { erros: errosDoZod(dados.error), valores };
  if (dados.data.ativo && !(await iaDaClinica(perfil.clinicaId))) return { erro: "Para ligar o assistente, escolha a IA e salve a chave de API acima.", valores };
  const { error } = await (await criarClienteServidor()).from("config_agente").update(dados.data).eq("clinica_id", perfil.clinicaId);
  if (error) return { erro: mensagemErroBanco(error), valores };
  revalidatePath("/configuracoes/agente");
  redirect("/configuracoes/agente?salvo=1");
}

export type ResultadoIa = { ok: boolean; erro?: string };

const explicar = (e: unknown): string => {
  if (e instanceof ErroIa) return e.message;
  const m = e instanceof Error ? e.message : "";
  if (/schema cache|does not exist/i.test(m)) return "O banco de dados está desatualizado: rode no Supabase a migration 0022.";
  console.error("[agente] configurar IA:", m.slice(0, 200));
  return "Não foi possível concluir. Tente novamente.";
};

/** Chave digitada agora ou a já salva. Nunca volta para o navegador. */
async function resolverChave(clinicaId: string, provedor: Provedor, digitada: string): Promise<string> {
  const nova = String(digitada ?? "").trim();
  if (nova) {
    if (!/^[\x21-\x7e]{20,300}$/.test(nova)) throw new ErroIa("Esta chave não parece completa. Copie de novo, sem espaços.");
    return nova;
  }
  const salva = await lerChave(clinicaId, provedor);
  if (!salva) throw new ErroIa("Cole a chave de API.");
  return salva;
}

export async function buscarModelos(provedor: Provedor, chave: string): Promise<{ modelos: ModeloIa[]; erro?: string }> {
  const perfil = await exigirPerfilAcao(PODE_ADMINISTRAR);
  if (!ehProvedor(provedor)) return { modelos: [], erro: "Escolha a IA." };
  try {
    const modelos = await listarModelos(provedor, await resolverChave(perfil.clinicaId, provedor, chave));
    return modelos.length ? { modelos } : { modelos, erro: "Esta conta não tem modelos disponíveis para conversa." };
  } catch (e) {
    return { modelos: [], erro: explicar(e) };
  }
}

/** Testa a chave com o modelo escolhido e só então grava. */
export async function salvarIa(provedor: Provedor, chave: string, modelo: string): Promise<ResultadoIa> {
  const perfil = await exigirPerfilAcao(PODE_ADMINISTRAR);
  if (!ehProvedor(provedor)) return { ok: false, erro: "Escolha a IA." };
  if (!MODELO_VALIDO.test(String(modelo))) return { ok: false, erro: "Escolha o modelo." };
  try {
    const ia = { provedor, modelo, chave: await resolverChave(perfil.clinicaId, provedor, chave) };
    await testarIa(ia);
    await gravarIa(perfil.clinicaId, ia, Boolean(String(chave ?? "").trim()));
  } catch (e) {
    return { ok: false, erro: explicar(e) };
  }
  revalidatePath("/configuracoes/agente");
  return { ok: true };
}

export async function removerChave(provedor: Provedor): Promise<ResultadoIa> {
  const perfil = await exigirPerfilAcao(PODE_ADMINISTRAR);
  if (!ehProvedor(provedor)) return { ok: false, erro: "Escolha a IA." };
  try {
    await apagarChave(perfil.clinicaId, provedor);
  } catch (e) {
    return { ok: false, erro: explicar(e) };
  }
  revalidatePath("/configuracoes/agente");
  return { ok: true };
}
