import "server-only";
import { cifrar, decifrar } from "@/lib/crypto/aesgcm";
import { criarClienteAdmin } from "@/lib/supabase/admin";
import { ehProvedor, type Ia, type Provedor } from "./ia";

const MODELO_PADRAO = "claude-opus-5-6";
const chaveDoServidor = () => process.env.ANTHROPIC_API_KEY?.trim() || null;

/** Chave salva na tela; para o Claude, vale também a ANTHROPIC_API_KEY do servidor. */
export async function lerChave(clinicaId: string, provedor: Provedor): Promise<string | null> {
  const { data, error } = await criarClienteAdmin().from("agente_chaves").select("chave_cifrada").eq("clinica_id", clinicaId).eq("provedor", provedor).maybeSingle();
  if (!error && data) return decifrar(data.chave_cifrada as string);
  return provedor === "claude" ? chaveDoServidor() : null;
}

/** IA escolhida pela clínica; null quando falta a chave. */
export async function iaDaClinica(clinicaId: string): Promise<Ia | null> {
  const { data } = await criarClienteAdmin().from("config_agente").select("provedor, modelo").eq("clinica_id", clinicaId).maybeSingle();
  const provedor: Provedor = ehProvedor(data?.provedor) ? data.provedor : "claude";
  const chave = await lerChave(clinicaId, provedor);
  return chave ? { provedor, modelo: (data?.modelo as string | undefined) ?? MODELO_PADRAO, chave } : null;
}

export type ChavesSalvas = Partial<Record<Provedor, string>>;

/** Só os 4 últimos caracteres de cada chave. */
export async function chavesSalvas(clinicaId: string): Promise<{ chaves: ChavesSalvas; bancoAtualizado: boolean }> {
  const { data, error } = await criarClienteAdmin().from("agente_chaves").select("provedor, final").eq("clinica_id", clinicaId);
  const chaves: ChavesSalvas = {};
  const servidor = chaveDoServidor();
  if (servidor) chaves.claude = servidor.slice(-4);
  for (const l of data ?? []) if (ehProvedor(l.provedor)) chaves[l.provedor] = l.final as string;
  return { chaves, bancoAtualizado: !error };
}

/** Só guarda a chave: não troca a IA que atende no WhatsApp. */
export async function gravarChave(clinicaId: string, provedor: Provedor, chave: string): Promise<void> {
  const { error } = await criarClienteAdmin().from("agente_chaves").upsert({ clinica_id: clinicaId, provedor, chave_cifrada: cifrar(chave), final: chave.slice(-4) });
  if (error) throw new Error(error.message);
}

export async function gravarIa(clinicaId: string, ia: Ia, chaveNova: boolean): Promise<void> {
  if (chaveNova) await gravarChave(clinicaId, ia.provedor, ia.chave);
  const { error } = await criarClienteAdmin().from("config_agente").update({ provedor: ia.provedor, modelo: ia.modelo }).eq("clinica_id", clinicaId);
  if (error) throw new Error(error.message);
}

export async function apagarChave(clinicaId: string, provedor: Provedor): Promise<void> {
  const admin = criarClienteAdmin();
  const { error } = await admin.from("agente_chaves").delete().eq("clinica_id", clinicaId).eq("provedor", provedor);
  if (error) throw new Error(error.message);
  // sem chave o assistente não responde: desliga, para as conversas não ficarem esperando
  if (!(await iaDaClinica(clinicaId))) {
    const r = await admin.from("config_agente").update({ ativo: false }).eq("clinica_id", clinicaId);
    if (r.error) throw new Error(r.error.message);
  }
}
