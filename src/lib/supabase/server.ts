import { cookies } from "next/headers";
import { createServerClient } from "@supabase/ssr";

/** Cliente Supabase do servidor, com a sessão do usuário (RLS ativa). */
export async function criarClienteServidor() {
  const cookieStore = await cookies();
  return createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    cookies: {
      getAll: () => cookieStore.getAll(),
      setAll(lista) {
        try {
          lista.forEach(({ name, value, options }) => cookieStore.set(name, value, options));
        } catch {
          // Chamado de um Server Component (cookies somente leitura): o proxy renova a sessão.
        }
      },
    },
  });
}
