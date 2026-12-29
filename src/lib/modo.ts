/**
 * Na Vercel ficam só as telas. O WhatsApp e as rotinas precisam de um processo sempre ligado, que é este
 * mesmo sistema rodando em um computador (o "motor"). Uma segunda conexão derruba a verdadeira, então são
 * duas travas, e basta uma: NEXT_PUBLIC_SO_TELAS fica gravada no código por `npm run build:vercel` (o comando
 * definido no vercel.json); VERCEL só existe se o projeto lá expõe as variáveis de sistema.
 */
export const soTelas = (): boolean => process.env.NEXT_PUBLIC_SO_TELAS === "1" || Boolean(process.env.VERCEL);
