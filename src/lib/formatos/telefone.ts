import { somenteDigitos } from "./cpf";

/**
 * Normaliza telefone brasileiro para E.164 (+55DDDNÚMERO).
 * Aceita "(11) 99999-0001", "11999990001", "+55 11 99999-0001", "5511999990001".
 * Retorna null se não parecer um telefone BR válido (DDD 11–99; 8 dígitos fixo ou 9 celular).
 * Números de outros países devem vir já com "+" e são aceitos se tiverem 8–15 dígitos.
 */
export function normalizarTelefone(entrada: string): string | null {
  const bruto = entrada.trim();
  const digitos = somenteDigitos(bruto);

  if (bruto.startsWith("+") && !digitos.startsWith("55")) {
    return digitos.length >= 8 && digitos.length <= 15 ? `+${digitos}` : null;
  }

  let nacional = digitos;
  if (nacional.startsWith("55") && (nacional.length === 12 || nacional.length === 13)) {
    nacional = nacional.slice(2);
  }
  if (nacional.length !== 10 && nacional.length !== 11) return null;

  const ddd = Number(nacional.slice(0, 2));
  if (ddd < 11 || ddd > 99) return null;
  const numero = nacional.slice(2);
  if (numero.length === 9 && numero[0] !== "9") return null; // celular começa com 9
  if (numero.length === 8 && /^[01]/.test(numero)) return null;
  return `+55${nacional}`;
}

export function formatarTelefone(e164: string): string {
  const m = /^\+55(\d{2})(\d{4,5})(\d{4})$/.exec(e164);
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : e164;
}
