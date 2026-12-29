import "server-only";
import { BufferJSON, initAuthCreds, proto, type AuthenticationCreds, type SignalDataSet, type SignalDataTypeMap, type SignalKeyStore } from "baileys";
import { cifrar, decifrar } from "@/lib/crypto/aesgcm";
import { criarClienteAdmin } from "@/lib/supabase/admin";

/**
 * Sessão do aparelho conectado guardada no banco, cifrada. Com ela o servidor reconecta sozinho
 * depois de reiniciar, sem ler o QR code de novo.
 */
const LOTE = 100;
const CREDS = "creds";
const LID = "lid-mapping:";
const PAGINA = 1000;

/**
 * Correspondência entre número e endereço escondido (LID). Ao parear chegam milhares, uma por vez,
 * e toda mensagem recebida espera nessa mesma fila: com uma ida ao banco para cada, as mensagens
 * levavam muitos minutos para aparecer. Por isso ficam em memória e vão para o banco em lotes.
 * Se o servidor cair antes da gravação, nada se perde de fato: o WhatsApp informa de novo.
 */
class Correspondencias {
  private memoria = new Map<string, unknown>();
  private pendentes = new Map<string, unknown>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private gravando: Promise<void> = Promise.resolve();
  constructor(private salvar: (itens: { chave: string; valor: unknown }[]) => Promise<void>, private remover: (chaves: string[]) => Promise<void>) {}

  carregar(chave: string, valor: unknown) {
    this.memoria.set(chave, valor);
  }
  ler(chave: string) {
    return this.memoria.get(chave);
  }
  definir(chave: string, valor: unknown) {
    if (valor) this.memoria.set(chave, valor);
    else this.memoria.delete(chave);
    this.pendentes.set(chave, valor);
    this.timer ??= setTimeout(() => void this.descarregar().catch(() => {}), 1000);
  }
  /** Grava o que falta. Se falhar, os itens voltam para a próxima tentativa. */
  descarregar(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.gravando = this.gravando.catch(() => {}).then(async () => {
      const lote = this.pendentes;
      if (!lote.size) return;
      this.pendentes = new Map();
      try {
        const itens = [...lote].map(([chave, valor]) => ({ chave, valor }));
        await this.salvar(itens.filter((i) => i.valor));
        await this.remover(itens.filter((i) => !i.valor).map((i) => i.chave));
      } catch (e) {
        this.pendentes = new Map([...lote, ...this.pendentes]);
        this.timer ??= setTimeout(() => void this.descarregar().catch(() => {}), 10_000);
        throw e;
      }
    });
    return this.gravando;
  }
  /** Ao sair do WhatsApp: nada mais é gravado. */
  async descartar() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.pendentes = new Map();
    await this.gravando.catch(() => {});
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.pendentes = new Map();
  }
}

const empacotar = (v: unknown) => cifrar(JSON.stringify(v, BufferJSON.replacer));
const abrir = (v: string): unknown => JSON.parse(decifrar(v), BufferJSON.reviver);

function emLotes<T>(itens: T[]): T[][] {
  const r: T[][] = [];
  for (let i = 0; i < itens.length; i += LOTE) r.push(itens.slice(i, i + LOTE));
  return r;
}

export async function carregarSessao(clinicaId: string): Promise<{ creds: AuthenticationCreds; keys: SignalKeyStore; salvarCreds: () => Promise<void>; correspondencias: Correspondencias }> {
  const tabela = () => criarClienteAdmin().from("whatsapp_sessao");

  const ler = async (chaves: string[]) => {
    const r = new Map<string, unknown>();
    for (const lote of emLotes(chaves)) {
      const { data, error } = await tabela().select("chave, valor_cifrado").eq("clinica_id", clinicaId).in("chave", lote);
      if (error) throw new Error(error.message);
      for (const l of data ?? []) r.set(l.chave as string, abrir(l.valor_cifrado as string));
    }
    return r;
  };
  const gravar = async (itens: { chave: string; valor: unknown }[]) => {
    for (const lote of emLotes(itens)) {
      const { error } = await tabela().upsert(lote.map((i) => ({ clinica_id: clinicaId, chave: i.chave, valor_cifrado: empacotar(i.valor) })));
      if (error) throw new Error(error.message);
    }
  };

  const apagar = async (chaves: string[]) => {
    for (const lote of emLotes(chaves)) {
      const { error } = await tabela().delete().eq("clinica_id", clinicaId).in("chave", lote);
      if (error) throw new Error(error.message);
    }
  };

  const correspondencias = new Correspondencias(gravar, apagar);
  for (let de = 0; ; de += PAGINA) {
    const { data, error } = await tabela().select("chave, valor_cifrado").eq("clinica_id", clinicaId).like("chave", `${LID}%`).order("chave").range(de, de + PAGINA - 1);
    if (error) throw new Error(error.message);
    for (const l of data ?? []) correspondencias.carregar(l.chave as string, abrir(l.valor_cifrado as string));
    if ((data ?? []).length < PAGINA) break;
  }

  const creds = ((await ler([CREDS])).get(CREDS) as AuthenticationCreds | undefined) ?? initAuthCreds();

  const keys: SignalKeyStore = {
    async get<T extends keyof SignalDataTypeMap>(tipo: T, ids: string[]) {
      const r: { [id: string]: SignalDataTypeMap[T] } = {};
      if (tipo === "lid-mapping") {
        for (const id of ids) {
          const v = correspondencias.ler(`${LID}${id}`);
          if (v !== undefined) r[id] = v as SignalDataTypeMap[T];
        }
        return r;
      }
      const lidos = await ler(ids.map((id) => `${tipo}:${id}`));
      for (const id of ids) {
        let v = lidos.get(`${tipo}:${id}`);
        if (v === undefined || v === null) continue;
        if (tipo === "app-state-sync-key") v = proto.Message.AppStateSyncKeyData.fromObject(v as Record<string, unknown>);
        r[id] = v as SignalDataTypeMap[T];
      }
      return r;
    },
    async set(dados: SignalDataSet) {
      const salvar: { chave: string; valor: unknown }[] = [];
      const remover: string[] = [];
      for (const [tipo, registros] of Object.entries(dados)) {
        // um registro por mensagem, só útil para enquetes/edições (que o sistema não trata): não acumula
        if (tipo === "message-secret") continue;
        for (const [id, valor] of Object.entries(registros ?? {})) {
          if (tipo === "lid-mapping") correspondencias.definir(`${LID}${id}`, valor);
          else if (valor) salvar.push({ chave: `${tipo}:${id}`, valor });
          else remover.push(`${tipo}:${id}`);
        }
      }
      await gravar(salvar);
      await apagar(remover);
    },
  };

  return { creds, keys, correspondencias, salvarCreds: () => gravar([{ chave: CREDS, valor: creds }]) };
}

export async function apagarSessao(clinicaId: string): Promise<void> {
  const { error } = await criarClienteAdmin().from("whatsapp_sessao").delete().eq("clinica_id", clinicaId);
  if (error) throw new Error(error.message);
}
