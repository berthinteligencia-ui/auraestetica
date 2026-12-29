import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // O painel é 100% autenticado e dinâmico; Cache Components/PPR não agregam aqui
  // e exigiriam <Suspense> em torno de toda leitura de cookies.
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  // em desenvolvimento, o log mostraria no terminal o texto das mensagens enviadas aos clientes
  logging: { serverFunctions: false },
  // envio de arquivos aos clientes (até 16 MB); o padrão cortaria em 10 MB
  experimental: {
    proxyClientMaxBodySize: "18mb",
    serverActions: { bodySizeLimit: "4mb" }, // até 3 fotos na conversa com a equipe de marketing, já reduzidas no navegador
  },
  serverExternalPackages: ["@electric-sql/pglite", "baileys", "qrcode"],
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        ],
      },
    ];
  },
};

export default nextConfig;
