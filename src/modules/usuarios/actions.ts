"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { errosDoZod, mensagemErroBanco, valoresDoForm, type EstadoAcao } from "@/lib/acoes";
import { PAPEIS, PODE_ADMINISTRAR } from "@/lib/auth/papeis";
import { exigirPerfilAcao } from "@/lib/auth/sessao";
import { criarClienteAdmin } from "@/lib/supabase/admin";
import { criarClienteServidor } from "@/lib/supabase/server";

const conviteSchema = z.object({
  nome: z.string().trim().min(2, "Informe o nome").max(120),
  email: z.string().trim().toLowerCase().pipe(z.email("E-mail inválido")),
  papel: z.enum(PAPEIS, { error: "Escolha o perfil" }),
});

/** Convida um usuário por e-mail. Usa a service role, por isso valida o papel de admin antes. */
export async function convidarUsuario(_: EstadoAcao, fd: FormData): Promise<EstadoAcao> {
  const perfil = await exigirPerfilAcao(PODE_ADMINISTRAR);
  const valores = valoresDoForm(fd);
  const dados = conviteSchema.safeParse({ nome: fd.get("nome"), email: fd.get("email"), papel: fd.get("papel") });
  if (!dados.success) return { erros: errosDoZod(dados.error), valores };
  const { nome, email, papel } = dados.data;

  const admin = criarClienteAdmin();
  const base = process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000";
  const { data, error } = await admin.auth.admin.inviteUserByEmail(email, {
    redirectTo: `${base}/auth/confirm?next=/definir-senha`,
    data: { nome },
  });
  if (error || !data.user) {
    const jaExiste = /already|registered|exists/i.test(error?.message ?? "");
    return { erro: jaExiste ? "Este e-mail já possui cadastro." : "Não foi possível enviar o convite.", valores };
  }

  const { error: erroUsuario } = await admin.from("usuarios").insert({
    id: data.user.id,
    clinica_id: perfil.clinicaId,
    nome,
    email,
    papel,
    convidado_por: perfil.id,
  });
  if (erroUsuario) {
    // não deixa conta de login "órfã" (sem vínculo com a clínica)
    await admin.auth.admin.deleteUser(data.user.id);
    return { erro: mensagemErroBanco(erroUsuario), valores };
  }

  revalidatePath("/configuracoes/usuarios");
  redirect("/configuracoes/usuarios?convidado=1");
}

const edicaoSchema = z.object({
  nome: z.string().trim().min(2, "Informe o nome").max(120),
  papel: z.enum(PAPEIS, { error: "Escolha o perfil" }),
  ativo: z.boolean(),
});

export async function atualizarUsuario(id: string, _: EstadoAcao, fd: FormData): Promise<EstadoAcao> {
  const perfil = await exigirPerfilAcao(PODE_ADMINISTRAR);
  if (!z.uuid().safeParse(id).success) return { erro: "Usuário inválido." };
  const valores = valoresDoForm(fd);
  const dados = edicaoSchema.safeParse({ nome: fd.get("nome"), papel: fd.get("papel"), ativo: fd.get("ativo") === "on" });
  if (!dados.success) return { erros: errosDoZod(dados.error), valores };

  if (id === perfil.id && (dados.data.papel !== perfil.papel || !dados.data.ativo)) {
    return { erro: "Você não pode alterar o próprio perfil nem se desativar. Peça a outro administrador.", valores };
  }

  const supabase = await criarClienteServidor();
  const { data, error } = await supabase.from("usuarios").update(dados.data).eq("id", id).select("id");
  if (error) return { erro: mensagemErroBanco(error), valores };
  if (!data?.length) return { erro: "Usuário não encontrado.", valores };

  revalidatePath("/configuracoes/usuarios");
  redirect("/configuracoes/usuarios?salvo=1");
}

/** Exclui usuário da clínica quando ainda não há vínculos (profissional, agenda ou histórico). */
export async function excluirUsuario(id: string): Promise<EstadoAcao> {
  const perfil = await exigirPerfilAcao(PODE_ADMINISTRAR);
  if (!z.uuid().safeParse(id).success) return { erro: "Usuário inválido." };
  if (id === perfil.id) return { erro: "Você não pode excluir o próprio usuário. Peça a outro administrador." };

  const admin = criarClienteAdmin();
  const { data: alvo } = await admin
    .from("usuarios")
    .select("id, papel, ativo")
    .eq("id", id)
    .eq("clinica_id", perfil.clinicaId)
    .maybeSingle();

  if (!alvo) return { erro: "Usuário não encontrado." };

  if (alvo.papel === "admin" && alvo.ativo) {
    const { count } = await admin
      .from("usuarios")
      .select("id", { count: "exact", head: true })
      .eq("clinica_id", perfil.clinicaId)
      .eq("papel", "admin")
      .eq("ativo", true)
      .neq("id", id);
    if ((count ?? 0) === 0) {
      return { erro: "A clínica precisa ter pelo menos um administrador ativo." };
    }
  }

  const vinculos = await Promise.all([
    admin.from("profissionais").select("id", { count: "exact", head: true }).eq("usuario_id", id).limit(1),
    admin.from("agendamentos").select("id", { count: "exact", head: true }).eq("criado_por", id).limit(1),
    admin.from("bloqueios").select("id", { count: "exact", head: true }).eq("criado_por", id).limit(1),
    admin.from("lista_espera").select("id", { count: "exact", head: true }).eq("criado_por", id).limit(1),
    admin.from("clientes").select("id", { count: "exact", head: true }).eq("responsavel_id", id).limit(1),
    admin.from("consentimentos").select("id", { count: "exact", head: true }).eq("registrado_por", id).limit(1),
    admin.from("cliente_notas").select("id", { count: "exact", head: true }).eq("autor_id", id).limit(1),
    admin.from("usuarios").select("id", { count: "exact", head: true }).eq("convidado_por", id).limit(1),
  ]);

  if (vinculos.some((r) => (r.count ?? 0) > 0)) {
    return {
      erro: "Este usuário já possui vínculos no sistema (como profissional, agendamentos ou histórico) e não pode ser excluído. Desative o acesso dele para manter o histórico.",
    };
  }

  const { error } = await admin.auth.admin.deleteUser(id);
  if (error) {
    return { erro: "Não foi possível excluir o usuário. Desative o acesso dele para manter o histórico." };
  }

  revalidatePath("/configuracoes/usuarios");
  redirect("/configuracoes/usuarios?excluido=1");
}
