// Tipo e dimensões de uma imagem PNG ou JPEG lidos dos próprios bytes, sem biblioteca. Usado para a logo
// enviada (que pode ser JPEG, 01 AC4) e para as logos fixas: o Satori precisa de largura e altura explícitas.

export type InfoImagem = { mime: "image/png" | "image/jpeg"; largura: number; altura: number }

export function lerInfoImagem(bytes: Uint8Array): InfoImagem | null {
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    // PNG: assinatura de 8 bytes e o chunk IHDR logo em seguida.
    if (bytes.length >= 24 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
        return { mime: "image/png", largura: v.getUint32(16), altura: v.getUint32(20) }
    }
    // JPEG: percorre os marcadores até um SOF (C0 a CF, menos C4, C8 e CC).
    if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
        let i = 2
        while (i + 9 < bytes.length) {
            if (bytes[i] !== 0xff) return null
            const marcador = bytes[i + 1]
            if (marcador === 0xd8 || marcador === 0x01 || (marcador >= 0xd0 && marcador <= 0xd7)) {
                i += 2
                continue
            }
            const tamanho = v.getUint16(i + 2)
            if (marcador >= 0xc0 && marcador <= 0xcf && marcador !== 0xc4 && marcador !== 0xc8 && marcador !== 0xcc) {
                return { mime: "image/jpeg", altura: v.getUint16(i + 5), largura: v.getUint16(i + 7) }
            }
            i += 2 + tamanho
        }
    }
    return null
}

export function dataUriImagem(bytes: Uint8Array, mime: InfoImagem["mime"]): string {
    return `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`
}

/** Dimensões para desenhar a imagem inteira dentro da caixa, mantendo a proporção (contain). */
export function caberNaCaixa(info: { largura: number; altura: number }, larguraMax: number, alturaMax: number): { largura: number; altura: number } {
    const escala = Math.min(larguraMax / info.largura, alturaMax / info.altura)
    return { largura: Math.round(info.largura * escala), altura: Math.round(info.altura * escala) }
}
