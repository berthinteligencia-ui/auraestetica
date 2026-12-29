import Link from "next/link";
import { Download, Plus, Search, Tags, Upload } from "lucide-react";
import { AvisoSalvo } from "@/components/layout/aviso-salvo";
import { CabecalhoPagina, EstadoVazio } from "@/components/layout/cabecalho-pagina";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PODE_EDITAR_CLIENTES } from "@/lib/auth/papeis";
import { exigirPerfil } from "@/lib/auth/sessao";
import { hashCpf } from "@/lib/crypto/hmac";
import { cpfValido, somenteDigitos } from "@/lib/formatos/cpf";
import { formatarTelefone } from "@/lib/formatos/telefone";
import { criarClienteServidor } from "@/lib/supabase/server";
import { ROTULO_STATUS, sanitizarBusca, STATUS_CLIENTE } from "@/modules/clientes/schema";

export const metadata = { title: "Clientes" };

const POR_PAGINA = 25;

type Linha = {
  id: string;
  nome: string;
  telefone_e164: string;
  status: keyof typeof ROTULO_STATUS;
  marketing_opt_out: boolean;
  created_at: string;
  cliente_tags: { tags: { id: string; nome: string; cor: string | null } | null }[];
};

export default async function ClientesPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; status?: string; tag?: string; pagina?: string; salvo?: string }>;
}) {
  const perfil = await exigirPerfil();
  const sp = await searchParams;
  const q = sanitizarBusca(sp.q ?? "");
  const pagina = Math.max(1, Number.parseInt(sp.pagina ?? "1", 10) || 1);
  const supabase = await criarClienteServidor();

  const { data: tags } = await supabase.from("tags").select("id, nome").order("nome");

  let consulta = supabase
    .from("clientes")
    .select("id, nome, telefone_e164, status, marketing_opt_out, created_at, cliente_tags(tags(id, nome, cor))", { count: "exact" })
    .is("anonimizado_em", null)
    .order("created_at", { ascending: false })
    .range((pagina - 1) * POR_PAGINA, pagina * POR_PAGINA - 1);

  if (q) {
    const digitos = somenteDigitos(q);
    if (cpfValido(digitos)) {
      consulta = consulta.eq("cpf_hash", hashCpf(digitos));
    } else if (digitos.length >= 4 && digitos.length === q.replace(/[\s()+-]/g, "").length) {
      consulta = consulta.ilike("telefone_e164", `%${digitos}%`);
    } else {
      consulta = consulta.or(`nome.ilike.%${q}%,email.ilike.%${q}%`);
    }
  }
  if (sp.status && (STATUS_CLIENTE as readonly string[]).includes(sp.status)) consulta = consulta.eq("status", sp.status);
  if (sp.tag && /^[0-9a-f-]{36}$/i.test(sp.tag)) {
    const { data: ids } = await supabase.from("cliente_tags").select("cliente_id").eq("tag_id", sp.tag).limit(5000);
    consulta = consulta.in("id", (ids ?? []).map((r: { cliente_id: string }) => r.cliente_id));
  }

  const { data, count } = await consulta;
  const clientes = (data ?? []) as unknown as Linha[];
  const totalPaginas = Math.max(1, Math.ceil((count ?? 0) / POR_PAGINA));
  const podeEditar = PODE_EDITAR_CLIENTES.includes(perfil.papel);
  const fmt = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeZone: perfil.fusoHorario });

  const link = (p: number) => {
    const params = new URLSearchParams();
    if (q) params.set("q", q);
    if (sp.status) params.set("status", sp.status);
    if (sp.tag) params.set("tag", sp.tag);
    params.set("pagina", String(p));
    return `/clientes?${params}`;
  };

  return (
    <>
      <CabecalhoPagina
        titulo="Clientes"
        descricao={`${count ?? 0} cliente(s)`}
        acoes={
          podeEditar && (
            <>
              <Link href="/configuracoes/tags" className={buttonVariants({ variant: "outline" })}><Tags /> Tags</Link>
              <Link href="/clientes/importar" className={buttonVariants({ variant: "outline" })}><Upload /> Importar</Link>
              {perfil.papel === "admin" && (
                // eslint-disable-next-line @next/next/no-html-link-for-pages -- é um download (route handler), não uma navegação
                <a href="/clientes/exportar-csv" className={buttonVariants({ variant: "outline" })}><Download /> Exportar CSV</a>
              )}
              <Link href="/clientes/novo" className={buttonVariants()}>
                <Plus /> Novo cliente
              </Link>
            </>
          )
        }
      />
      <AvisoSalvo mostrar={sp.salvo === "1"} />

      <form method="get" className="mb-4 flex flex-wrap gap-2">
        <Input name="q" defaultValue={q} placeholder="Buscar por nome, telefone, e-mail ou CPF" className="h-9 max-w-sm min-w-48 flex-1" />
        <select name="status" defaultValue={sp.status ?? ""} aria-label="Status" className="h-9 rounded-lg border border-input bg-transparent px-2.5 text-sm dark:bg-input/30">
          <option value="">Todos os status</option>
          {STATUS_CLIENTE.map((s) => (
            <option key={s} value={s}>{ROTULO_STATUS[s]}</option>
          ))}
        </select>
        <select name="tag" defaultValue={sp.tag ?? ""} aria-label="Tag" className="h-9 rounded-lg border border-input bg-transparent px-2.5 text-sm dark:bg-input/30">
          <option value="">Todas as tags</option>
          {(tags ?? []).map((t: { id: string; nome: string }) => (
            <option key={t.id} value={t.id}>{t.nome}</option>
          ))}
        </select>
        <Button type="submit" variant="secondary" className="h-9"><Search /> Filtrar</Button>
      </form>

      {clientes.length === 0 ? (
        <EstadoVazio texto="Nenhum cliente encontrado." />
      ) : (
        <div className="overflow-x-auto rounded-lg border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Nome</TableHead>
                <TableHead>Telefone</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Tags</TableHead>
                <TableHead>Cadastro</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {clientes.map((c) => (
                <TableRow key={c.id}>
                  <TableCell className="font-medium">
                    <Link href={`/clientes/${c.id}`} className="hover:underline">{c.nome}</Link>
                    {c.marketing_opt_out && <span className="ml-2 text-xs text-muted-foreground" title="Não recebe marketing">🔕</span>}
                  </TableCell>
                  <TableCell>{formatarTelefone(c.telefone_e164)}</TableCell>
                  <TableCell><Badge variant="secondary">{ROTULO_STATUS[c.status] ?? c.status}</Badge></TableCell>
                  <TableCell className="space-x-1">
                    {c.cliente_tags.map((ct) => ct.tags && (
                      <Badge key={ct.tags.id} variant="outline" style={ct.tags.cor ? { borderColor: ct.tags.cor } : undefined}>{ct.tags.nome}</Badge>
                    ))}
                  </TableCell>
                  <TableCell>{fmt.format(new Date(c.created_at))}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      {totalPaginas > 1 && (
        <nav className="mt-4 flex items-center justify-between text-sm" aria-label="Paginação">
          {pagina > 1 ? <Link href={link(pagina - 1)} className={buttonVariants({ variant: "outline" })}>Anterior</Link> : <span />}
          <span className="text-muted-foreground">Página {pagina} de {totalPaginas}</span>
          {pagina < totalPaginas ? <Link href={link(pagina + 1)} className={buttonVariants({ variant: "outline" })}>Próxima</Link> : <span />}
        </nav>
      )}
    </>
  );
}
