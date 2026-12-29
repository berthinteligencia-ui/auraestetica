/** Tipos e rótulos da conexão (sem I/O: também usados no navegador). */

export type StatusWhatsapp = "desconectado" | "conectando" | "conectado";

export const ROTULO_STATUS_WHATSAPP: Record<StatusWhatsapp, string> = {
  desconectado: "Desconectado",
  conectando: "Conectando",
  conectado: "Conectado",
};

export type SituacaoWhatsapp = {
  status: StatusWhatsapp;
  /** QR code como imagem (data URL) aguardando leitura */
  qrcode: string | null;
  /** Código de 8 letras para conectar sem câmera */
  paircode: string | null;
  numero: string | null;
  nomePerfil: string | null;
  erro: string | null;
};

/** O que fazer quando a conexão cai, pelo código informado pelo WhatsApp. */
export type AcaoQueda = { acao: "reconectar" | "reiniciar" | "parar" | "esquecer"; mensagem: string | null };

export function acaoParaQueda(codigo: number | undefined, pareado: boolean): AcaoQueda {
  switch (codigo) {
    case 515: // normal logo depois de ler o QR code
      return { acao: "reiniciar", mensagem: null };
    case 401:
      return { acao: "esquecer", mensagem: "O aparelho foi desconectado pelo celular. Leia o QR code novamente." };
    case 403:
      return { acao: "parar", mensagem: "O WhatsApp recusou este número (possível bloqueio). Verifique o aplicativo no celular." };
    case 440:
      return { acao: "parar", mensagem: "A conexão foi aberta em outro lugar. Mantenha só um servidor do sistema ligado e conecte de novo." };
    case 411:
      return { acao: "esquecer", mensagem: "Atualize o WhatsApp do celular e leia o QR code novamente." };
  }
  if (!pareado) return { acao: "esquecer", mensagem: "O código expirou antes de ser lido. Gere um novo." };
  return { acao: "reconectar", mensagem: null };
}

/** 2 s, 4 s, 8 s... até 1 min entre tentativas. */
export const esperaReconexao = (tentativa: number) => Math.min(2000 * 2 ** Math.min(tentativa, 5), 60_000);
