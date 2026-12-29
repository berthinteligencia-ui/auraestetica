import { beforeEach, describe, expect, it, vi } from "vitest";

const executar = vi.hoisted(() => vi.fn(async () => ({ sinaisLiberados: 0, lembretes: { reservados: 0, enviados: 0, falhas: 0 }, erros: [] as string[] })));
vi.mock("@/modules/jobs/executar", () => ({ executarJobs: executar }));

import { GET, POST } from "@/app/api/jobs/executar/route";

const SEGREDO = "s".repeat(40);
const req = (auth?: string, metodo = "POST") => new Request("http://x/api/jobs/executar", { method: metodo, headers: auth ? { authorization: auth } : {} });

beforeEach(() => {
  executar.mockClear();
  process.env.CRON_SECRET = SEGREDO;
});

describe("rota de jobs", () => {
  it("sem segredo configurado (ou curto) responde 503 e não executa", async () => {
    process.env.CRON_SECRET = "curto";
    expect((await POST(req(`Bearer curto`))).status).toBe(503);
    delete process.env.CRON_SECRET;
    expect((await POST(req())).status).toBe(503);
    expect(executar).not.toHaveBeenCalled();
  });
  it("recusa sem header, com segredo errado ou de tamanho diferente", async () => {
    expect((await POST(req())).status).toBe(401);
    expect((await POST(req("Bearer " + "x".repeat(40)))).status).toBe(401);
    expect((await POST(req("Bearer curto"))).status).toBe(401);
    expect((await POST(req(SEGREDO))).status).toBe(401); // sem "Bearer"
    expect(executar).not.toHaveBeenCalled();
  });
  it("executa com o segredo certo (GET do Vercel Cron e POST)", async () => {
    expect((await POST(req(`Bearer ${SEGREDO}`))).status).toBe(200);
    expect((await GET(req(`Bearer ${SEGREDO}`, "GET"))).status).toBe(200);
    expect(executar).toHaveBeenCalledTimes(2);
  });
});
