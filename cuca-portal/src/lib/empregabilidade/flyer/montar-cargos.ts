import type { CargoCadastro } from "./dados-vaga"
import { encaixarListaComCorte, type ListaEncaixada } from "./encaixe"
import { alturaUtilBloco, MEDIDAS, type TamanhoFlyer } from "./medidas"

// S-EMP-FLY-02 (AC5, D10): coluna "CARGOS" da seleção. Os cargos entram em ordem enquanto couberem na
// coluna verde daquele tamanho; o que sobra vira "e mais X cargos". Nome de cargo nunca é cortado.

const MINUSCULAS = new Set(["de", "da", "do", "das", "dos", "e"])

function capitalizarPalavra(p: string): string {
    const i = p.search(/\p{L}/u)
    if (i < 0) return p
    return p.slice(0, i) + p.charAt(i).toUpperCase() + p.slice(i + 1).toLowerCase()
}

/** "AUXILIAR DE SERVIÇOS GERAIS" → "Auxiliar de Serviços Gerais". */
export function nomeCargo(titulo: string): string {
    return titulo
        .replace(/\s+/g, " ")
        .trim()
        .split(" ")
        .map((p, i) => (i > 0 && MINUSCULAS.has(p.toLowerCase()) ? p.toLowerCase() : capitalizarPalavra(p)))
        .join(" ")
}

function normalizarFaixa(f: string | null | undefined): string {
    return (f ?? "").replace(/\s+/g, " ").trim().toLowerCase()
}

/** "Cumim — 4 vagas", "Aprendiz — 4 vagas (a partir de 14 anos)". */
export function textoCargo(cargo: CargoCadastro, faixaEtariaVaga: string | null): string | null {
    const nome = nomeCargo(cargo.titulo ?? "")
    if (!nome) return null
    const q = cargo.quantidade ?? 0
    let texto = q > 0 ? `${nome} — ${q} ${q === 1 ? "vaga" : "vagas"}` : nome
    const faixa = (cargo.faixa_etaria ?? "").replace(/\s+/g, " ").trim()
    if (faixa && normalizarFaixa(faixa) !== normalizarFaixa(faixaEtariaVaga)) {
        texto += ` (${faixa.charAt(0).toLowerCase()}${faixa.slice(1)})`
    }
    return texto
}

/** Altura disponível para os cargos: a coluna esquerda inteira (um bloco só). */
export function orcamentoCargos(tamanho: TamanhoFlyer): number {
    const m = MEDIDAS[tamanho]
    return alturaUtilBloco(m, m.colunasAltura)
}

/** `alturaMax`: espaço da coluna quando o plano muda a altura (sem selos); por padrão, o orçamento do tamanho. */
export function montarCargos(cargosLista: CargoCadastro[] | null, faixaEtariaDaVaga: string | null, tamanho: TamanhoFlyer, alturaMax = orcamentoCargos(tamanho)): ListaEncaixada {
    const m = MEDIDAS[tamanho]
    const textos = (cargosLista ?? []).map(c => textoCargo(c, faixaEtariaDaVaga)).filter((t): t is string => !!t)
    const tamanhoFonte = m.itemTamanhos[0]
    const resultado = encaixarListaComCorte(
        textos,
        quantos => (quantos === 1 ? "e mais 1 cargo" : `e mais ${quantos} cargos`),
        // Tamanho fixo (o da referência) e até 3 linhas por cargo: o nome nunca é cortado.
        { largura: m.itemLarguraTexto, alturaMax, tamanhos: [tamanhoFonte], gap: m.itemGap, maxLinhasItem: 3 },
    )
    return resultado ?? { tamanho: tamanhoFonte, itens: [], altura: 0, mostrados: 0 }
}
