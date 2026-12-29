/** Dados da clínica demo (usados pelo seed e validados contra o schema nos testes). */
/** Gera um CPF válido a partir de um número base (determinístico). */
export function cpfValidoDe(n: number): string {
  const base = String(100000000 + n * 7919).slice(0, 9).padStart(9, "0");
  const dv = (s: string, p: number) => {
    const r = ([...s].reduce((a, d, i) => a + Number(d) * (p - i), 0) * 10) % 11;
    return r === 10 ? 0 : r;
  };
  const d1 = dv(base, 10);
  const d2 = dv(base + d1, 11);
  return `${base}${d1}${d2}`;
}

export const USUARIOS = [
  { papel: "admin", nome: "Ana Administradora", email: "admin.demo@example.com" },
  { papel: "atendente", nome: "Bruno Atendente", email: "atendente.demo@example.com" },
  { papel: "profissional", nome: "Dra. Carla Profissional", email: "profissional.demo@example.com" },
  { papel: "financeiro", nome: "Diego Financeiro", email: "financeiro.demo@example.com" },
] as const;

export const PROFISSIONAIS = [
  { nome: "Dra. Carla Profissional", especialidade: "Dentista", registro_conselho: "CRO 12345", cor: "#3b82f6", comissao_percentual: 40, usuario: "profissional.demo@example.com" },
  { nome: "Dr. Eduardo Lima", especialidade: "Dentista", registro_conselho: "CRO 23456", cor: "#22c55e", comissao_percentual: 35 },
  { nome: "Dra. Fernanda Souza", especialidade: "Fisioterapeuta", registro_conselho: "CREFITO 3456", cor: "#f59e0b", comissao_percentual: 30 },
];

export const SALAS = [
  { nome: "Sala 1", descricao: "Consultório principal" },
  { nome: "Sala 2", descricao: "Procedimentos" },
];

export const SERVICOS = [
  { nome: "Consulta de avaliação", duracao_min: 30, preco_centavos: 15000, exige_sinal: false },
  { nome: "Limpeza", duracao_min: 45, intervalo_apos_min: 10, preco_centavos: 20000, exige_sinal: true, sinal_tipo: "percentual", sinal_percentual: 30 },
  { nome: "Clareamento", duracao_min: 60, intervalo_apos_min: 15, preco_centavos: 80000, exige_sinal: true, sinal_tipo: "percentual", sinal_percentual: 50, orientacoes_preparo: "Evite alimentos com corantes nas 24h anteriores." },
  { nome: "Restauração", duracao_min: 60, preco_centavos: 35000, exige_sinal: false },
  { nome: "Sessão de fisioterapia", duracao_min: 50, preco_centavos: 18000, exige_sinal: true, sinal_tipo: "valor", sinal_centavos: 5000, orientacoes_preparo: "Use roupas confortáveis." },
  { nome: "Retorno", duracao_min: 20, preco_centavos: 0, exige_sinal: false },
];

export const NOMES = ["Mariana Alves", "João Pedro Santos", "Camila Ferreira", "Lucas Oliveira", "Patrícia Gomes", "Rafael Costa", "Juliana Martins", "Thiago Ribeiro", "Beatriz Carvalho", "Gustavo Rocha", "Larissa Mendes", "Felipe Barbosa", "Aline Teixeira", "Rodrigo Araújo", "Vanessa Pinto"];
export const ORIGENS = ["WhatsApp", "Indicação", "Instagram", "Google"];


/** Expediente padrão: segunda a sexta, 08–12 e 14–18 (dia_semana 1..5). */
export const EXPEDIENTE = [1, 2, 3, 4, 5].flatMap((dia) => [
  { dia_semana: dia, hora_inicio: "08:00", hora_fim: "12:00" },
  { dia_semana: dia, hora_inicio: "14:00", hora_fim: "18:00" },
]);
