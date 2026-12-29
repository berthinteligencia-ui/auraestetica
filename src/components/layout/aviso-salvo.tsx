/** Faixa de confirmação exibida quando a página recebe ?salvo=1 ou ?excluido=1 após um redirect. */
export function AvisoSalvo({ mostrar, texto = "Salvo com sucesso." }: { mostrar: boolean; texto?: string }) {
  if (!mostrar) return null;
  return (
    <p
      role="status"
      className="mb-4 rounded-xl border border-success/25 bg-success-container px-4 py-2.5 text-sm font-medium text-on-success-container"
    >
      {texto}
    </p>
  );
}
