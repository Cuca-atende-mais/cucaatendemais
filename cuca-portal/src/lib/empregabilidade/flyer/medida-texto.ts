import { AVANCOS_POR_PESO, CARACTERES_MEDIDOS } from "./larguras-fira"

// O Satori desenha o texto, mas não avisa quando ele transborda. O encaixe do flyer mede cada texto com as
// larguras reais da Fira Sans (larguras-fira.ts) e simula a quebra de linha por palavra.

export type Peso = 500 | 600 | 700

// Caractere fora da tabela (emoji, alfabeto não latino): largura de um "M" largo, para errar para o lado seguro.
const AVANCO_DESCONHECIDO = 900
// Folga para kerning e arredondamento do rasterizador: o encaixe prefere sobrar espaço a cortar texto.
const FOLGA = 1.04

const tabelas = new Map<Peso, Map<string, number>>()
function tabela(peso: Peso): Map<string, number> {
    let t = tabelas.get(peso)
    if (!t) {
        t = new Map()
        const avancos = AVANCOS_POR_PESO[peso]
        Array.from(CARACTERES_MEDIDOS).forEach((ch, i) => t!.set(ch, avancos[i]))
        tabelas.set(peso, t)
    }
    return t
}

export function larguraTexto(texto: string, tamanho: number, peso: Peso): number {
    const t = tabela(peso)
    let soma = 0
    for (const ch of texto) soma += t.get(ch) ?? AVANCO_DESCONHECIDO
    return (soma * tamanho * FOLGA) / 1000
}

/**
 * Quebra por palavra, gulosa, como o navegador e o Satori fazem com texto comum. Uma palavra sozinha mais
 * larga que a linha fica numa linha própria (e é marcada em `estoura`), nunca cortada no meio.
 */
export function quebrarLinhas(texto: string, largura: number, tamanho: number, peso: Peso): { linhas: string[]; estoura: boolean } {
    const palavras = texto.trim().split(/\s+/).filter(Boolean)
    const linhas: string[] = []
    let estoura = false
    let atual = ""
    for (const p of palavras) {
        const tentativa = atual ? `${atual} ${p}` : p
        if (larguraTexto(tentativa, tamanho, peso) <= largura) {
            atual = tentativa
            continue
        }
        if (atual) linhas.push(atual)
        if (larguraTexto(p, tamanho, peso) > largura) estoura = true
        atual = p
    }
    if (atual) linhas.push(atual)
    return { linhas, estoura }
}

/** Quantas linhas o texto ocupa; Infinity se alguma palavra não cabe sozinha na linha. */
export function contarLinhas(texto: string, largura: number, tamanho: number, peso: Peso): number {
    const { linhas, estoura } = quebrarLinhas(texto, largura, tamanho, peso)
    return estoura ? Infinity : linhas.length
}

export type TextoEncaixado = { tamanho: number; linhas: string[] }

/**
 * Maior tamanho da lista (em ordem decrescente) em que o texto cabe em até `maxLinhas`, sem palavra cortada.
 * Devolve null se não cabe nem no menor.
 */
export function encaixarTexto(texto: string, largura: number, tamanhos: number[], maxLinhas: number, peso: Peso): TextoEncaixado | null {
    for (const tamanho of tamanhos) {
        const { linhas, estoura } = quebrarLinhas(texto, largura, tamanho, peso)
        if (!estoura && linhas.length <= maxLinhas) return { tamanho, linhas }
    }
    return null
}
