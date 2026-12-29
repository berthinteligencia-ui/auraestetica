export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.NEXT_PHASE !== "phase-production-build") {
    const { iniciarServicos } = await import("@/modules/whatsapp/inicializacao");
    iniciarServicos(); // em segundo plano: não atrasa o início do servidor
  }
}
