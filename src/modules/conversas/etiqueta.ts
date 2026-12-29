/** Mensagem como o cliente a recebe: o nome de quem escreveu, em negrito, na primeira linha. */
export function comEtiqueta(nome: string, texto: string): string {
  const limpo = nome.replace(/[*_~`\s]+/g, " ").trim(); // sinais de formatação do WhatsApp quebrariam o negrito
  return limpo ? `*${limpo}:*\n${texto}` : texto;
}
