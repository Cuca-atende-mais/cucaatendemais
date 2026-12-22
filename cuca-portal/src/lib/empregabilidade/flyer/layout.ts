import type { ConteudoSelecao, ConteudoVaga } from "./conteudo"
import { linhaLocal, type DadosFlyer, type Selo } from "./dados-vaga"
import { encaixarLista, encaixarListaComCorte, type ListaEncaixada } from "./encaixe"
import { encaixarTexto, larguraTexto, type TextoEncaixado } from "./medida-texto"
import { alturaLinhaItem, alturaUtilBloco, MEDIDAS, type Medidas, type TamanhoFlyer } from "./medidas"
import { montarCargos } from "./montar-cargos"

// S-EMP-FLY-02: decide, antes de desenhar, o tamanho da fonte e as linhas de cada texto nos dois tamanhos.
// O template (template.tsx) só posiciona o que este plano devolve. Se algo não cabe nem no menor tamanho,
// o plano falha com erro claro, e nenhum PNG sai com texto cortado.

export class FlyerNaoCabeErro extends Error {}

export type BlocoColuna = {
    titulo: string
    cor: "verde" | "azul" | "laranja"
    altura: number
    lista: ListaEncaixada
}

export type SeloPlanejado = { selo: Selo; largura: number; texto: TextoEncaixado }

export type PlanoFlyer = {
    tamanho: TamanhoFlyer
    m: Medidas
    faixa: string
    titulo: TextoEncaixado
    /** null quando a caixa mostra a logo enviada. */
    empresa: TextoEncaixado | null
    local: TextoEncaixado
    selos: SeloPlanejado[]
    colunaEsquerda: BlocoColuna
    colunaDireita: BlocoColuna[]
    whats: { tamanhoTexto: number; tamanhoNumero: number; numero: string }
}

const TEXTO_WHATS = "Envie para o WhatsApp:"

// Larguras úteis, a partir das caixas da referência.
const LARGURA_CONTEUDO = 980 // cartão de 1036 menos 28 de cada lado
const LARGURA_TITULO = 800 // barra de 980 menos espaço para a faísca dos dois lados
const LARGURA_EMPRESA = 352 // caixa de 400 menos 24 de cada lado
const ALTURA_EMPRESA = 163
const LARGURA_LOCAL = LARGURA_CONTEUDO - 36 - 10 // pino e espaço
const GAP_SELOS = 22
const SELO_PAD = 18
const SELO_ICONE = 40
const SELO_GAP_ICONE = 12
const LARGURA_WHATS = 948 - 2 * 28
const WHATS_ICONE = 52
const WHATS_GAP = 14

function exigir<T>(valor: T | null, mensagem: string): T {
    if (valor === null) throw new FlyerNaoCabeErro(mensagem)
    return valor
}

export function planejarTitulo(titulo: string): TextoEncaixado {
    return exigir(
        encaixarTexto(titulo, LARGURA_TITULO, [60, 56, 52, 48, 44, 40], 1, 700) ??
            encaixarTexto(titulo, LARGURA_TITULO, [40, 36, 32, 28], 2, 700),
        "O título da vaga não cabe no flyer.",
    )
}

/** AC8: nome da empresa na caixa, de 1 a 3 linhas, fonte em degraus, sem palavra cortada. */
export function planejarNomeEmpresa(nome: string): TextoEncaixado {
    const texto = nome.toUpperCase()
    for (const tamanho of [56, 52, 48, 44, 40, 36, 32, 28, 24]) {
        const r = encaixarTexto(texto, LARGURA_EMPRESA, [tamanho], 3, 700)
        if (r && r.linhas.length * Math.round(tamanho * 1.1) <= ALTURA_EMPRESA) return r
    }
    throw new FlyerNaoCabeErro("O nome da empresa não cabe na caixa do flyer.")
}

export function planejarLocal(texto: string): TextoEncaixado {
    return exigir(
        encaixarTexto(texto, LARGURA_LOCAL, [30, 28, 26, 24, 22], 1, 700) ?? encaixarTexto(texto, LARGURA_LOCAL, [22, 20, 18], 2, 700),
        "A linha da empresa e da unidade não cabe no flyer.",
    )
}

export function planejarSelos(selos: Selo[]): SeloPlanejado[] {
    if (selos.length === 0) return []
    const largura = (LARGURA_CONTEUDO - (selos.length - 1) * GAP_SELOS) / selos.length
    const larguraTextoSelo = largura - 2 * SELO_PAD - SELO_ICONE - SELO_GAP_ICONE
    return selos.map(selo => ({
        selo,
        largura,
        texto: exigir(
            encaixarTexto(selo.texto, larguraTextoSelo, [32, 30, 28, 26, 24, 22, 20], 1, 700) ??
                encaixarTexto(selo.texto, larguraTextoSelo, [20, 18, 16], 2, 700),
            `O selo "${selo.texto}" não cabe no flyer.`,
        ),
    }))
}

export function planejarWhats(numero: string): PlanoFlyer["whats"] {
    for (const tamanhoNumero of [50, 46, 42, 38]) {
        for (const tamanhoTexto of [32, 30, 28]) {
            const total = WHATS_ICONE + WHATS_GAP + larguraTexto(TEXTO_WHATS, tamanhoTexto, 600) + WHATS_GAP + larguraTexto(numero, tamanhoNumero, 700)
            if (total <= LARGURA_WHATS) return { tamanhoTexto, tamanhoNumero, numero }
        }
    }
    throw new FlyerNaoCabeErro("O número do WhatsApp não cabe no flyer.")
}

function alturaBloco(m: Medidas, lista: ListaEncaixada): number {
    return m.faixaBlocoAltura + m.blocoPadTopo + lista.altura + m.blocoPadBase
}

/** Coluna da direita: REQUISITOS (IA) e, abaixo, BENEFÍCIOS (cadastro) ou LEVE NO DIA (IA). */
function planejarColunaDireita(m: Medidas, requisitos: string[], segundo: { titulo: string; itens: string[]; resto: (q: number) => string; maxMostrados: number } | null): BlocoColuna[] {
    const H = m.colunasAltura
    // AC2: a meta do bloco de baixo é mostrar todos os itens (até 4 benefícios; com 5 ou mais, 3 + "e mais X";
    // todos os itens do "leve no dia"). Procura a maior fonte que atinge a meta; só se nenhuma atinge, fica com a
    // que mostra mais itens (no mínimo 1). O bloco nunca aparece só com "e mais X".
    const alvo = segundo ? Math.min(segundo.maxMostrados, segundo.itens.length) : 0
    let melhor: BlocoColuna[] | null = null
    for (const tamanho of m.itemTamanhos) {
        const req = encaixarLista(requisitos, { largura: m.itemLarguraTexto, alturaMax: Infinity, tamanhos: [tamanho], gap: m.itemGap, maxLinhasItem: 2 })
        if (!req) continue
        if (!segundo || segundo.itens.length === 0) {
            if (alturaBloco(m, req) <= H) return [{ titulo: "REQUISITOS", cor: "azul", altura: H, lista: req }]
            continue
        }
        const alturaReq = alturaBloco(m, req)
        const alturaSegundo = H - alturaReq - m.gapBlocos
        const util = alturaUtilBloco(m, alturaSegundo)
        if (util < alturaLinhaItem(tamanho)) continue
        const lista = encaixarListaComCorte(segundo.itens, segundo.resto, {
            largura: m.itemLarguraTexto,
            alturaMax: util,
            tamanhos: [tamanho],
            gap: m.itemGap,
            maxLinhasItem: 2,
            minimoMostrados: alvo,
            maxMostrados: segundo.maxMostrados,
        })
        if (!lista || lista.mostrados === 0) continue
        const blocos: BlocoColuna[] = [
            { titulo: "REQUISITOS", cor: "azul", altura: alturaReq, lista: req },
            { titulo: segundo.titulo, cor: "laranja", altura: alturaSegundo, lista },
        ]
        if (lista.mostrados >= alvo) return blocos
        if (!melhor || lista.mostrados > melhor[1].lista.mostrados) melhor = blocos
    }
    if (melhor) return melhor
    throw new FlyerNaoCabeErro(segundo ? `Os requisitos e ${segundo.titulo.toLowerCase()} não cabem juntos no flyer.` : "Os requisitos não cabem no flyer.")
}

export type EntradaPlano = {
    dados: DadosFlyer
    conteudo: ConteudoVaga | ConteudoSelecao
    numero: string
    tamanho: TamanhoFlyer
    temLogo: boolean
}

export function planejarFlyer({ dados, conteudo, numero, tamanho, temLogo }: EntradaPlano): PlanoFlyer {
    // AC2: sem nenhum selo, a linha some e as colunas ficam com o espaço dela.
    const m: Medidas = dados.selos.length > 0
        ? MEDIDAS[tamanho]
        : { ...MEDIDAS[tamanho], colunasAltura: MEDIDAS[tamanho].colunasAltura + MEDIDAS[tamanho].selosAltura + MEDIDAS[tamanho].gapLocalSelos, selosAltura: 0, gapLocalSelos: 0 }
    const utilEsquerda = alturaUtilBloco(m, m.colunasAltura)

    let colunaEsquerda: BlocoColuna
    let colunaDireita: BlocoColuna[]
    if (dados.versao === "vaga") {
        const c = conteudo as ConteudoVaga
        const atividades = exigir(
            encaixarLista(c.atividades, { largura: m.itemLarguraTexto, alturaMax: utilEsquerda, tamanhos: m.itemTamanhos, gap: m.itemGap, maxLinhasItem: 2 }),
            "As atividades não cabem no flyer.",
        )
        colunaEsquerda = { titulo: "ATIVIDADES", cor: "verde", altura: m.colunasAltura, lista: atividades }
        // AC2: até 4 benefícios; com 5 ou mais, os 3 primeiros e "e mais X benefícios".
        const b = dados.beneficios
        colunaDireita = planejarColunaDireita(m, c.requisitos, {
            titulo: "BENEFÍCIOS",
            itens: b,
            resto: q => (q === 1 ? "e mais 1 benefício" : `e mais ${q} benefícios`),
            maxMostrados: b.length >= 5 ? 3 : 4,
        })
    } else {
        const c = conteudo as ConteudoSelecao
        colunaEsquerda = { titulo: "CARGOS", cor: "verde", altura: m.colunasAltura, lista: montarCargos(dados.cargos, dados.faixaEtariaVaga, tamanho, utilEsquerda) }
        colunaDireita = planejarColunaDireita(m, c.requisitos, {
            titulo: "LEVE NO DIA",
            itens: c.leve_no_dia,
            resto: q => (q === 1 ? "e mais 1 item" : `e mais ${q} itens`),
            maxMostrados: 4,
        })
    }

    return {
        tamanho,
        m,
        faixa: dados.faixa,
        titulo: planejarTitulo(dados.titulo),
        empresa: temLogo ? null : planejarNomeEmpresa(conteudo.nome_empresa),
        local: planejarLocal(linhaLocal(conteudo.nome_empresa, dados.unidade)),
        selos: planejarSelos(dados.selos),
        colunaEsquerda,
        colunaDireita,
        whats: planejarWhats(numero),
    }
}
