import { quebrarLinhas } from "./medida-texto"
import { alturaLinhaItem } from "./medidas"

// Encaixe de listas com ícone de check (atividades, requisitos, benefícios, leve no dia e cargos).
// Os itens são desenhados linha a linha, exatamente como medidos aqui (template.tsx), então o que cabe
// no cálculo é o que aparece no PNG.

const PESO_ITEM = 500

export type ItemEncaixado = { linhas: string[] }
/** `mostrados`: quantos itens da lista original aparecem (sem contar a linha "e mais"). */
export type ListaEncaixada = { tamanho: number; itens: ItemEncaixado[]; altura: number; mostrados: number }

/** Linhas de cada item num tamanho; null se algum item passa de `maxLinhasItem` ou tem palavra que não cabe. */
export function quebrarItens(itens: string[], largura: number, tamanho: number, maxLinhasItem: number): ItemEncaixado[] | null {
    const resultado: ItemEncaixado[] = []
    for (const item of itens) {
        const { linhas, estoura } = quebrarLinhas(item, largura, tamanho, PESO_ITEM)
        if (estoura || linhas.length > maxLinhasItem) return null
        resultado.push({ linhas })
    }
    return resultado
}

export function alturaItens(itens: ItemEncaixado[], tamanho: number, gap: number): number {
    if (itens.length === 0) return 0
    const linhas = itens.reduce((s, i) => s + i.linhas.length, 0)
    return linhas * alturaLinhaItem(tamanho) + (itens.length - 1) * gap
}

/** Maior tamanho em que todos os itens cabem na altura, cada um com até `maxLinhasItem` linhas. */
export function encaixarLista(
    itens: string[],
    opcoes: { largura: number; alturaMax: number; tamanhos: number[]; gap: number; maxLinhasItem: number },
): ListaEncaixada | null {
    for (const tamanho of opcoes.tamanhos) {
        const quebrados = quebrarItens(itens, opcoes.largura, tamanho, opcoes.maxLinhasItem)
        if (!quebrados) continue
        const altura = alturaItens(quebrados, tamanho, opcoes.gap)
        if (altura <= opcoes.alturaMax) return { tamanho, itens: quebrados, altura, mostrados: itens.length }
    }
    return null
}

/**
 * Lista com corte: entra o maior número de itens, em ordem, que cabe; o que sobra vira uma última linha
 * ("e mais 3 cargos"). Tenta do maior tamanho ao menor; num mesmo tamanho, prefere mostrar mais itens.
 * Um item que não cabe nem sozinho fica de fora e conta no "e mais". `maxMostrados` limita quantos itens
 * aparecem antes do "e mais", mesmo que caibam mais (regra dos benefícios, AC2).
 */
export function encaixarListaComCorte(
    itens: string[],
    resto: (quantos: number, mostrados: number) => string,
    opcoes: { largura: number; alturaMax: number; tamanhos: number[]; gap: number; maxLinhasItem: number; minimoMostrados?: number; maxMostrados?: number },
): ListaEncaixada | null {
    const minimo = opcoes.minimoMostrados ?? 1
    let melhorAbaixoDoMinimo: ListaEncaixada | null = null
    for (const tamanho of opcoes.tamanhos) {
        const cabem = itens.filter(i => quebrarItens([i], opcoes.largura, tamanho, opcoes.maxLinhasItem))
        for (let k = Math.min(cabem.length, opcoes.maxMostrados ?? Infinity); k >= 0; k--) {
            const sobra = itens.length - k
            const lista = sobra > 0 ? [...cabem.slice(0, k), resto(sobra, k)] : cabem.slice(0, k)
            if (lista.length === 0) return { tamanho, itens: [], altura: 0, mostrados: 0 }
            const quebrados = quebrarItens(lista, opcoes.largura, tamanho, opcoes.maxLinhasItem)
            if (!quebrados) continue
            const altura = alturaItens(quebrados, tamanho, opcoes.gap)
            if (altura > opcoes.alturaMax) continue
            const resultado = { tamanho, itens: quebrados, altura, mostrados: k }
            if (k >= Math.min(minimo, cabem.length)) return resultado
            melhorAbaixoDoMinimo ??= resultado
            break
        }
    }
    return melhorAbaixoDoMinimo
}
