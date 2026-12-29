import { NextResponse, type NextRequest } from "next/server";
import type { EmailOtpType } from "@supabase/supabase-js";
import { criarClienteServidor } from "@/lib/supabase/server";

/** Destino do link de convite / recuperação de senha enviado por e-mail. */
export async function GET(request: NextRequest) {
  const { searchParams, origin } = request.nextUrl;
  const tokenHash = searchParams.get("token_hash");
  const tipo = searchParams.get("type") as EmailOtpType | null;
  const proximo = searchParams.get("next") ?? "/definir-senha";
  // Só aceita caminhos internos (evita open redirect)
  const destino = proximo.startsWith("/") && !proximo.startsWith("//") ? proximo : "/definir-senha";

  if (tokenHash && tipo) {
    const supabase = await criarClienteServidor();
    const { error } = await supabase.auth.verifyOtp({ type: tipo, token_hash: tokenHash });
    if (!error) return NextResponse.redirect(new URL(destino, origin));
  }
  return NextResponse.redirect(new URL("/login?erro=link", origin));
}
