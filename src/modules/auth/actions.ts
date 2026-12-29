"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { errosDoZod, type EstadoAcao } from "@/lib/acoes";
import { excedeuLimite, ipDaRequisicao } from "@/lib/rate-limit";
import { criarClienteServidor } from "@/lib/supabase/server";
import { urlDoApp } from "@/lib/url";

const loginSchema = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email("E-mail inválido")),
  senha: z.string().min(1, "Informe a senha"),
});

export async function entrar(_: EstadoAcao, formData: FormData): Promise<EstadoAcao> {
  const dados = loginSchema.safeParse({ email: formData.get("email"), senha: formData.get("senha") });
  if (!dados.success) return { erros: errosDoZod(dados.error), valores: { email: String(formData.get("email") ?? "") } };

  const ip = await ipDaRequisicao();
  if (excedeuLimite(`login:${ip}`, 20, 15 * 60_000) || excedeuLimite(`login:${dados.data.email}`, 8, 15 * 60_000)) {
    return { erro: "Muitas tentativas. Aguarde alguns minutos e tente novamente.", valores: { email: dados.data.email } };
  }

  const supabase = await criarClienteServidor();
  const { error } = await supabase.auth.signInWithPassword({ email: dados.data.email, password: dados.data.senha });
  if (error) {
    const valores = { email: dados.data.email };
    if (error.code === "invalid_credentials") return { erro: "E-mail ou senha incorretos.", valores };
    // chave ou endereço do Supabase errado, limite de tentativas, banco fora do ar: a senha pode estar certa
    console.error("[login]", error.status, error.code ?? error.name, error.message.slice(0, 200));
    if (error.status === 429) return { erro: "Muitas tentativas. Aguarde alguns minutos e tente novamente.", valores };
    return { erro: "O sistema não conseguiu falar com o banco de dados. Sua senha pode estar certa: confira as chaves do Supabase na hospedagem.", valores };
  }

  await supabase.rpc("registrar_ultimo_acesso");
  redirect("/dashboard");
}

export async function sair() {
  const supabase = await criarClienteServidor();
  await supabase.auth.signOut();
  redirect("/login");
}

const recuperarSchema = z.object({ email: z.string().trim().toLowerCase().pipe(z.email("E-mail inválido")) });

export async function solicitarRecuperacao(_: EstadoAcao, formData: FormData): Promise<EstadoAcao> {
  const dados = recuperarSchema.safeParse({ email: formData.get("email") });
  if (!dados.success) return { erros: errosDoZod(dados.error) };

  const ip = await ipDaRequisicao();
  if (excedeuLimite(`recuperar:${ip}`, 5, 15 * 60_000)) {
    return { erro: "Muitas solicitações. Aguarde alguns minutos." };
  }

  const supabase = await criarClienteServidor();
  const base = urlDoApp();
  await supabase.auth.resetPasswordForEmail(dados.data.email, {
    redirectTo: `${base}/auth/confirm?next=/definir-senha`,
  });
  // Resposta idêntica exista o e-mail ou não (evita enumeração de usuários).
  return { ok: true, mensagem: "Se o e-mail estiver cadastrado, você receberá um link para redefinir a senha." };
}

const senhaSchema = z
  .object({
    senha: z
      .string()
      .min(10, "Use pelo menos 10 caracteres")
      .regex(/[A-Za-z]/, "Inclua letras")
      .regex(/\d/, "Inclua números"),
    confirmacao: z.string(),
  })
  .refine((d) => d.senha === d.confirmacao, { path: ["confirmacao"], message: "As senhas não conferem" });

export async function definirSenha(_: EstadoAcao, formData: FormData): Promise<EstadoAcao> {
  const dados = senhaSchema.safeParse({ senha: formData.get("senha"), confirmacao: formData.get("confirmacao") });
  if (!dados.success) return { erros: errosDoZod(dados.error) };

  const supabase = await criarClienteServidor();
  const { data } = await supabase.auth.getUser();
  if (!data.user) return { erro: "Link expirado. Solicite um novo." };

  const { error } = await supabase.auth.updateUser({ password: dados.data.senha });
  if (error) return { erro: "Não foi possível definir a senha. Tente uma senha diferente." };
  await supabase.rpc("registrar_ultimo_acesso");
  redirect("/dashboard");
}
