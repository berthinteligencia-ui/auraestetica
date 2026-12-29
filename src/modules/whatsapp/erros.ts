export class ErroWhatsapp extends Error {}
/** a conexão caiu: tentar de novo adianta */
export class ErroDesconectado extends ErroWhatsapp {}
/** o número não existe no WhatsApp: tentar de novo não adianta */
export class ErroNumero extends ErroWhatsapp {}

const TIPOS = { desconectado: ErroDesconectado, numero: ErroNumero, whatsapp: ErroWhatsapp } as const;
export type TipoErro = keyof typeof TIPOS | "outro";
export const tipoDoErro = (e: unknown): TipoErro => (e instanceof ErroDesconectado ? "desconectado" : e instanceof ErroNumero ? "numero" : e instanceof ErroWhatsapp ? "whatsapp" : "outro");
export const refazerErro = (tipo: TipoErro, mensagem: string): Error => (tipo === "outro" ? new Error(mensagem) : new TIPOS[tipo](mensagem));
