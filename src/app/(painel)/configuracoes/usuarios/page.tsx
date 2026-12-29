import Link from "next/link";
import { UserPlus } from "lucide-react";
import { BotaoExcluir } from "@/components/forms/botao-excluir";
import { AvisoSalvo } from "@/components/layout/aviso-salvo";
import { CabecalhoPagina } from "@/components/layout/cabecalho-pagina";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ehPapel, PODE_ADMINISTRAR, ROTULO_PAPEL } from "@/lib/auth/papeis";
import { exigirPerfil } from "@/lib/auth/sessao";
import { criarClienteServidor } from "@/lib/supabase/server";
import { excluirUsuario } from "@/modules/usuarios/actions";

export const metadata = { title: "Usuários" };

type Linha = { id: string; nome: string; email: string; papel: string; ativo: boolean; ultimo_acesso: string | null };

export default async function UsuariosPage({
  searchParams,
}: {
  searchParams: Promise<{ salvo?: string; convidado?: string; excluido?: string }>;
}) {
  const perfil = await exigirPerfil(PODE_ADMINISTRAR);
  const { salvo, convidado, excluido } = await searchParams;
  const supabase = await criarClienteServidor();
  const { data } = await supabase
    .from("usuarios")
    .select("id, nome, email, papel, ativo, ultimo_acesso")
    .order("ativo", { ascending: false })
    .order("nome");
  const usuarios = (data ?? []) as Linha[];
  const fmt = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: perfil.fusoHorario });

  return (
    <>
      <CabecalhoPagina
        titulo="Usuários e perfis"
        descricao="Administrador, atendente, profissional e financeiro."
        acoes={
          <Link href="/configuracoes/usuarios/novo" className={buttonVariants()}>
            <UserPlus /> Convidar usuário
          </Link>
        }
      />
      <AvisoSalvo mostrar={salvo === "1"} />
      <AvisoSalvo mostrar={convidado === "1"} texto="Convite enviado por e-mail." />
      <AvisoSalvo mostrar={excluido === "1"} texto="Usuário excluído com sucesso." />
      <div className="overflow-x-auto rounded-2xl bg-card ring-1 ring-border/80">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Nome</TableHead>
              <TableHead>E-mail</TableHead>
              <TableHead>Perfil</TableHead>
              <TableHead>Último acesso</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="text-right">Ações</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {usuarios.map((u) => (
              <TableRow key={u.id}>
                <TableCell className="font-medium">
                  <Link href={`/configuracoes/usuarios/${u.id}`} className="hover:underline">{u.nome}</Link>
                  {u.id === perfil.id && <span className="ml-2 text-xs text-muted-foreground">(você)</span>}
                </TableCell>
                <TableCell>{u.email}</TableCell>
                <TableCell>{ehPapel(u.papel) ? ROTULO_PAPEL[u.papel] : u.papel}</TableCell>
                <TableCell className="tabular-nums">{u.ultimo_acesso ? fmt.format(new Date(u.ultimo_acesso)) : "Nunca"}</TableCell>
                <TableCell>
                  <Badge variant={u.ativo ? "default" : "secondary"}>{u.ativo ? "Ativo" : "Desativado"}</Badge>
                </TableCell>
                <TableCell className="text-right">
                  <div className="inline-flex items-center justify-end gap-1">
                    <Link href={`/configuracoes/usuarios/${u.id}`} className="px-2 text-xs font-medium text-primary hover:underline">
                      Editar
                    </Link>
                    {u.id !== perfil.id && (
                      <BotaoExcluir
                        acao={excluirUsuario.bind(null, u.id)}
                        titulo="Excluir usuário"
                        nomeItem={u.nome}
                        descricaoExtra="Só é possível excluir usuários sem agendamentos, profissional ou registros históricos ligados a eles."
                      />
                    )}
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </>
  );
}
