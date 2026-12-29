/**
 * Na Vercel ficam só as telas. O WhatsApp e as rotinas precisam de um processo sempre ligado, que é este
 * mesmo sistema rodando em um computador (o "motor"). VERCEL é definida pela própria Vercel e vale sempre:
 * nenhuma outra variável consegue ligar o WhatsApp lá, porque uma segunda conexão derruba a verdadeira.
 */
export const soTelas = (): boolean => Boolean(process.env.VERCEL);
