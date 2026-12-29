"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { errosDoZod, mensagemErroBanco, valoresDoForm, type EstadoAcao } from "@/lib/acoes";
import { PODE_ADMINISTRAR } from "@/lib/auth/papeis";
import { exigirPerfilAcao } from "@/lib/auth/sessao";
import { somenteDigitos } from "@/lib/formatos/cpf";
import { criarClienteServidor } from "@/lib/supabase/server";
import { FUSOS } from "./fusos";

const vazioParaNull = (v: string) => (v === "" ? null : v);

const clinicaSchema = z.object({
  nome: z.string().trim().min(2, "Informe o nome da clínica").max(120),
  razao_social: z.string().trim().max(160).transform(vazioParaNull),
  cnpj: z
    .string()
    .transform(somenteDigitos)
    .refine((v) => v === "" || v.length === 14, "CNPJ deve ter 14 dígitos")
    .transform(vazioParaNull),
  telefone: z.string().trim().max(30).transform(vazioParaNull),
  email: z
    .string()
    .trim()
    .toLowerCase()
    .refine((v) => v === "" || z.email().safeParse(v).success, "E-mail inválido")
    .transform(vazioParaNull),
  ramo: z.string().trim().max(60).transform(vazioParaNull),
  fuso_horario: z.enum(FUSOS.map((f) => f.valor) as [string, ...string[]], { error: "Fuso horário inválido" }),
  endereco: z.object({
    cep: z.string().trim().max(10),
    logradouro: z.string().trim().max(160),
    numero: z.string().trim().max(20),
    complemento: z.string().trim().max(80),
    bairro: z.string().trim().max(80),
    cidade: z.string().trim().max(80),
    uf: z.string().trim().toUpperCase().max(2),
  }),
});

export async function salvarClinica(_: EstadoAcao, fd: FormData): Promise<EstadoAcao> {
  const perfil = await exigirPerfilAcao(PODE_ADMINISTRAR);
  const valores = valoresDoForm(fd);
  const s = (k: string) => String(fd.get(k) ?? "");
  const dados = clinicaSchema.safeParse({
    nome: s("nome"),
    razao_social: s("razao_social"),
    cnpj: s("cnpj"),
    telefone: s("telefone"),
    email: s("email"),
    ramo: s("ramo"),
    fuso_horario: s("fuso_horario"),
    endereco: {
      cep: s("cep"),
      logradouro: s("logradouro"),
      numero: s("numero"),
      complemento: s("complemento"),
      bairro: s("bairro"),
      cidade: s("cidade"),
      uf: s("uf"),
    },
  });
  if (!dados.success) return { erros: errosDoZod(dados.error), valores };

  const supabase = await criarClienteServidor();
  const { error } = await supabase.from("clinicas").update(dados.data).eq("id", perfil.clinicaId);
  if (error) return { erro: mensagemErroBanco(error), valores };

  revalidatePath("/", "layout");
  redirect("/configuracoes/clinica?salvo=1");
}
