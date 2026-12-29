import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { soTelas } from "@/lib/modo";
import { executarJobs } from "@/modules/jobs/executar";

/**
 * Rotina periódica (cron). Autenticação: `Authorization: Bearer <CRON_SECRET>`.
 * Opcional: o próprio servidor já roda as rotinas. Na Vercel ela recusa, para não rodarem em dois lugares.
 * Resposta traz só contagens (sem dados de clientes).
 */
export const dynamic = "force-dynamic";
export const maxDuration = 60;

function autorizado(request: Request): boolean | null {
  const segredo = process.env.CRON_SECRET;
  if (!segredo || segredo.length < 32) return null; // não configurado
  const recebido = request.headers.get("authorization") ?? "";
  const esperado = `Bearer ${segredo}`;
  const a = Buffer.from(recebido);
  const b = Buffer.from(esperado);
  return a.length === b.length && timingSafeEqual(a, b);
}

async function tratar(request: Request) {
  const ok = autorizado(request);
  if (ok === null) return NextResponse.json({ erro: "CRON_SECRET não configurado (mín. 32 caracteres)." }, { status: 503 });
  if (!ok) return new NextResponse(null, { status: 401 });
  if (soTelas()) return NextResponse.json({ erro: "As rotinas rodam no computador que fica ligado, não na Vercel." }, { status: 409 });
  return NextResponse.json(await executarJobs());
}

export const GET = tratar;
export const POST = tratar;
