import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { executarJobs } from "@/modules/jobs/executar";

/**
 * Rotina periódica (cron). Autenticação: `Authorization: Bearer <CRON_SECRET>`.
 * Vercel Cron envia esse header sozinho quando a variável CRON_SECRET existe no projeto.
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
  return NextResponse.json(await executarJobs());
}

export const GET = tratar;
export const POST = tratar;
