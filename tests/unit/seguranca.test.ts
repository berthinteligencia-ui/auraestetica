import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { cifrar, decifrar } from "@/lib/crypto/aesgcm";
import { hashCpf } from "@/lib/crypto/hmac";

const chave = randomBytes(32);

describe("AES-256-GCM", () => {
  it("cifra e decifra preservando acentos e emojis", () => {
    const texto = "Paciente alérgico a dipirona 💊";
    const c = cifrar(texto, chave);
    expect(c.startsWith("v1:")).toBe(true);
    expect(c).not.toContain("dipirona");
    expect(decifrar(c, chave)).toBe(texto);
  });

  it("usa IV aleatório: o mesmo texto gera cifrados diferentes", () => {
    expect(cifrar("123", chave)).not.toBe(cifrar("123", chave));
  });

  it("detecta adulteração e chave errada", () => {
    const c = cifrar("segredo", chave);
    const adulterado = c.slice(0, -4) + (c.endsWith("AAAA") ? "BBBB" : "AAAA");
    expect(() => decifrar(adulterado, chave)).toThrow();
    expect(() => decifrar(c, randomBytes(32))).toThrow();
  });

  it("recusa formato desconhecido", () => {
    expect(() => decifrar("v9:abc", chave)).toThrow(/desconhecido/);
    expect(() => decifrar("semprefixo", chave)).toThrow();
  });

  it("exige ENCRYPTION_KEY de 32 bytes quando nenhuma chave é passada", () => {
    const antes = process.env.ENCRYPTION_KEY;
    delete process.env.ENCRYPTION_KEY;
    expect(() => cifrar("x")).toThrow(/ENCRYPTION_KEY/);
    process.env.ENCRYPTION_KEY = Buffer.from("curta").toString("base64");
    expect(() => cifrar("x")).toThrow(/32 bytes/);
    process.env.ENCRYPTION_KEY = randomBytes(32).toString("base64");
    expect(decifrar(cifrar("ok"))).toBe("ok");
    if (antes === undefined) delete process.env.ENCRYPTION_KEY;
    else process.env.ENCRYPTION_KEY = antes;
  });
});

describe("HMAC do CPF", () => {
  const pepper = "pepper-de-teste-0123456789";
  it("é determinístico e depende do pepper", () => {
    expect(hashCpf("52998224725", pepper)).toBe(hashCpf("52998224725", pepper));
    expect(hashCpf("52998224725", pepper)).not.toBe(hashCpf("52998224725", pepper + "x"));
    expect(hashCpf("52998224725", pepper)).not.toBe(hashCpf("52998224726", pepper));
    expect(hashCpf("52998224725", pepper)).toMatch(/^[0-9a-f]{64}$/);
  });
  it("recusa pepper curto", () => {
    const antes = process.env.CPF_HASH_PEPPER;
    process.env.CPF_HASH_PEPPER = "curto";
    expect(() => hashCpf("52998224725")).toThrow(/CPF_HASH_PEPPER/);
    if (antes === undefined) delete process.env.CPF_HASH_PEPPER;
    else process.env.CPF_HASH_PEPPER = antes;
  });
});
