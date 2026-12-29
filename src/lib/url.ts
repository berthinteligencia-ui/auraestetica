import { soTelas } from "./modo";

/** Endereço público do sistema, sem barra no fim. Na Vercel, um "localhost" copiado do .env.local é ignorado. */
export function urlDoApp(): string {
  const definida = process.env.NEXT_PUBLIC_APP_URL?.trim().replace(/\/+$/, "");
  const daVercel = process.env.VERCEL_PROJECT_PRODUCTION_URL;
  if (soTelas() && daVercel && (!definida || /^https?:\/\/(localhost|127\.)/.test(definida))) return `https://${daVercel}`;
  return definida || "http://localhost:3000";
}
