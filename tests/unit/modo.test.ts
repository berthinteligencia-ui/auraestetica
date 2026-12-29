import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { soTelas } from "@/lib/modo";

afterEach(() => vi.unstubAllEnvs());

it.each([["", "", false], ["1", "", true], ["", "1", true]])("trava da compilação=%o VERCEL=%o -> %o", (trava, vercel, esperado) => {
  vi.stubEnv("NEXT_PUBLIC_SO_TELAS", trava);
  vi.stubEnv("VERCEL", vercel);
  expect(soTelas()).toBe(esperado);
});
it("a Vercel compila com a trava; o computador da clínica, sem", () => {
  const { scripts } = JSON.parse(readFileSync("package.json", "utf8"));
  expect(JSON.parse(readFileSync("vercel.json", "utf8")).buildCommand).toBe("npm run build:vercel");
  expect(scripts["build:vercel"]).toContain("NEXT_PUBLIC_SO_TELAS=1");
  expect(scripts.build).not.toContain("SO_TELAS");
});
