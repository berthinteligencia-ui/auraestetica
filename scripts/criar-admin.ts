/**
 * Cria a PRIMEIRA clínica e o administrador dela (não existe cadastro público).
 *
 *   npm run criar-admin -- --clinica "Clínica Exemplo" --nome "Maria Silva" --email maria@clinica.com
 *   npm run criar-admin -- ... --senha "SenhaForte123"   # cria já com senha (sem enviar e-mail)
 *
 * Sem --senha, envia um convite por e-mail (requer SMTP configurado no Supabase).
 */
import { argumento, clienteAdmin } from "./_comum";

async function main() {
  const clinica = argumento("clinica");
  const nome = argumento("nome");
  const email = argumento("email")?.toLowerCase();
  const senha = argumento("senha");
  if (!clinica || !nome || !email) {
    console.error('Uso: npm run criar-admin -- --clinica "Nome" --nome "Nome do admin" --email e@mail.com [--senha ...]');
    process.exit(1);
  }
  if (senha && senha.length < 10) throw new Error("A senha deve ter pelo menos 10 caracteres.");

  const admin = clienteAdmin();
  const { data: c, error: e1 } = await admin.from("clinicas").insert({ nome: clinica }).select("id").single();
  if (e1) throw new Error(`Falha ao criar a clínica: ${e1.message}`);

  const base = process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000";
  const resp = senha
    ? await admin.auth.admin.createUser({ email, password: senha, email_confirm: true, user_metadata: { nome } })
    : await admin.auth.admin.inviteUserByEmail(email, { redirectTo: `${base}/auth/confirm?next=/definir-senha`, data: { nome } });
  if (resp.error || !resp.data.user) {
    await admin.from("clinicas").delete().eq("id", c.id); // desfaz
    throw new Error(`Falha ao criar o usuário: ${resp.error?.message}`);
  }

  const { error: e3 } = await admin.from("usuarios").insert({ id: resp.data.user.id, clinica_id: c.id, nome, email, papel: "admin" });
  if (e3) {
    await admin.auth.admin.deleteUser(resp.data.user.id);
    await admin.from("clinicas").delete().eq("id", c.id);
    throw new Error(`Falha ao vincular o administrador: ${e3.message}`);
  }
  console.log(`✔ Clínica "${clinica}" criada. Administrador: ${email} ${senha ? "(senha definida)" : "(convite enviado por e-mail)"}`);
}

main().catch((e) => {
  console.error(e.message ?? e);
  process.exit(1);
});
