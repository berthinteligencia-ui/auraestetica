/** Diminui a foto no próprio navegador: envio rápido, sem localização nem outros dados escondidos da câmera. */
export async function reduzirImagem(arquivo: Blob, lado: number, qualidade: number): Promise<Blob> {
  const img = await createImageBitmap(arquivo, { imageOrientation: "from-image" });
  const escala = Math.min(1, lado / Math.max(img.width, img.height));
  const tela = document.createElement("canvas");
  tela.width = Math.max(1, Math.round(img.width * escala));
  tela.height = Math.max(1, Math.round(img.height * escala));
  const c = tela.getContext("2d")!;
  c.fillStyle = "#fff"; // PNG transparente não pode virar fundo preto
  c.fillRect(0, 0, tela.width, tela.height);
  c.drawImage(img, 0, 0, tela.width, tela.height);
  img.close();
  return new Promise((ok, falha) => tela.toBlob((b) => (b ? ok(b) : falha(new Error("imagem"))), "image/jpeg", qualidade));
}

export const emTexto = (b: Blob): Promise<string> =>
  new Promise((ok, falha) => {
    const l = new FileReader();
    l.onload = () => ok(String(l.result));
    l.onerror = () => falha(l.error);
    l.readAsDataURL(b);
  });
