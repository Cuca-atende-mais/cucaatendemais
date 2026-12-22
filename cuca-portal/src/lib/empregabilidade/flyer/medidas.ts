// S-EMP-FLY-02 (AC9 e AC10): medidas do template, em px. O retrato repete o flyer de referência
// (output/flyers-teste/flyer-vaga-191.png, 1080×1350). O vertical (1080×1920) tem os mesmos blocos na mesma
// ordem; o espaço extra vai para as colunas e os espaçamentos, e nenhum texto ou logo fica nos 220 px de cima
// nem nos 220 px de baixo (interface do Instagram e do WhatsApp).

export type TamanhoFlyer = "retrato" | "vertical"
export const TAMANHOS: TamanhoFlyer[] = ["retrato", "vertical"]

export const CORES = {
    roxo: "#82389c",
    faixas: ["#0389d9", "#8b3ea6", "#06b486", "#fcce21", "#f55ea8", "#fd9d22"],
    laranja: "#f47b20",
    caixaEmpresa: "#e9e4f2",
    textoEmpresa: "#6a3a91",
    verde: "#0a9681",
    textoLocal: "#6a2c8e",
    seloVerdeFundo: "#d2f5ee",
    seloVerdeTexto: "#018673",
    seloLaranjaFundo: "#fee5d1",
    seloLaranjaTexto: "#e8691a",
    seloAzulFundo: "#d1eafe",
    seloAzulTexto: "#1e6fd0",
    azul: "#1e6fd0",
    blocoVerdeFundo: "#daf3ef",
    blocoAzulFundo: "#d6ebfe",
    blocoLaranjaFundo: "#fde8d7",
    textoItem: "#2f2f3a",
    bordaWhats: "#8b3ea6",
    textoWhats: "#5a2183",
    iconeWhats: "#05a780",
    numero: "#018673",
    traco: "#8324aa",
    faisca: "#fcce21",
    branco: "#ffffff",
} as const

export type Medidas = {
    largura: number
    altura: number
    faixaTopo: number
    faixaBase: number
    cabecalhoTopo: number
    cabecalhoAltura: number
    cartaoTopo: number
    cartaoMargem: number
    cartaoPadX: number
    cartaoPadTopo: number
    cartaoPadBase: number
    tituloAltura: number
    gapTituloLocal: number
    localAltura: number
    gapLocalSelos: number
    selosAltura: number
    gapSelosColunas: number
    colunasAltura: number
    gapColunasChamada: number
    chamadaAltura: number
    gapChamadaWhats: number
    whatsAltura: number
    rodapeAltura: number
    // blocos das colunas
    faixaBlocoAltura: number
    blocoPadTopo: number
    blocoPadBase: number
    gapBlocos: number
    itemLarguraTexto: number
    itemTamanhos: number[]
    itemGap: number
}

const comum = {
    largura: 1080,
    faixaTopo: 12,
    faixaBase: 14,
    cabecalhoAltura: 198,
    cartaoMargem: 22,
    cartaoPadX: 28,
    tituloAltura: 110,
    localAltura: 50,
    selosAltura: 74,
    chamadaAltura: 100,
    whatsAltura: 81,
    rodapeAltura: 154,
    faixaBlocoAltura: 64,
    blocoPadTopo: 16,
    blocoPadBase: 16,
    gapBlocos: 18,
    // coluna de 480 px: 27 de margem + ícone de 28 + 15 até o texto, e 20 de margem à direita
    itemLarguraTexto: 390,
    itemTamanhos: [23, 21, 19, 17],
    itemGap: 12,
}

export const MEDIDAS: Record<TamanhoFlyer, Medidas> = {
    retrato: {
        ...comum,
        altura: 1350,
        cabecalhoTopo: 45,
        cartaoTopo: 262,
        cartaoPadTopo: 21,
        cartaoPadBase: 24,
        gapTituloLocal: 12,
        gapLocalSelos: 11,
        gapSelosColunas: 16,
        colunasAltura: 390,
        gapColunasChamada: 18,
        gapChamadaWhats: 13,
    },
    vertical: {
        ...comum,
        altura: 1920,
        cabecalhoTopo: 230,
        cartaoTopo: 448,
        cartaoPadTopo: 28,
        cartaoPadBase: 28,
        gapTituloLocal: 18,
        gapLocalSelos: 16,
        gapSelosColunas: 22,
        colunasAltura: 538,
        gapColunasChamada: 24,
        gapChamadaWhats: 18,
    },
}

/** Altura de linha dos itens das colunas. */
export function alturaLinhaItem(tamanho: number): number {
    return Math.round(tamanho * 1.22)
}

/** Altura útil (sem faixa de título e sem margens) de um bloco de coluna com a altura total dada. */
export function alturaUtilBloco(m: Medidas, alturaBloco: number): number {
    return alturaBloco - m.faixaBlocoAltura - m.blocoPadTopo - m.blocoPadBase
}

export function alturaCartao(m: Medidas): number {
    return (
        m.cartaoPadTopo + m.tituloAltura + m.gapTituloLocal + m.localAltura + m.gapLocalSelos + m.selosAltura +
        m.gapSelosColunas + m.colunasAltura + m.gapColunasChamada + m.chamadaAltura + m.gapChamadaWhats +
        m.whatsAltura + m.cartaoPadBase
    )
}
