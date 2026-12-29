export function CabecalhoPagina({
  titulo,
  descricao,
  acoes,
}: {
  titulo: string;
  descricao?: string;
  acoes?: React.ReactNode;
}) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div className="space-y-1">
        <h1 className="font-heading text-[26px] font-semibold leading-tight tracking-tight text-foreground text-balance">
          {titulo}
        </h1>
        {descricao && <p className="text-sm text-muted-foreground">{descricao}</p>}
      </div>
      {acoes && <div className="flex flex-wrap items-center gap-2">{acoes}</div>}
    </div>
  );
}

export function EstadoVazio({ texto }: { texto: string }) {
  return (
    <div className="rounded-2xl border border-dashed border-input bg-surface-low/60 p-10 text-center text-sm text-muted-foreground">
      {texto}
    </div>
  );
}
