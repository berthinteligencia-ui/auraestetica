import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const raiz = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@": raiz("./src"),
      // "server-only" lança erro fora do bundler do Next; nos testes vira um módulo vazio
      "server-only": raiz("./tests/stubs/server-only.ts"),
    },
  },
  test: {
    environment: "node",
    // processos separados: o pool de threads falhava de forma intermitente ("failed to find the runner") neste ambiente Windows
    pool: "forks",
    // O reporter padrão falhava de forma intermitente ao ler o cache de resultados ("failed to find the runner")
    reporters: ["verbose"],
    include: ["tests/**/*.test.ts"],
    testTimeout: 60_000,
    hookTimeout: 120_000,
  },
});
