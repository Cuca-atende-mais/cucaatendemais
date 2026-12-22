/* eslint-disable @next/next/no-img-element -- o Satori (next/og) só desenha <img>; next/image não existe nesse render. */
import type { ReactElement } from "react"
import { iconeCheck, iconeContorno, iconeFaisca, iconePino, iconeWhatsApp } from "./icones"
import { caberNaCaixa, type InfoImagem } from "./imagem"
import type { BlocoColuna, PlanoFlyer } from "./layout"
import { encaixarTexto, type TextoEncaixado } from "./medida-texto"
import { alturaCartao, alturaLinhaItem, CORES } from "./medidas"

// S-EMP-FLY-02 (AC7 a AC10): o template único, em JSX que o Satori entende (só flexbox; toda div com mais
// de um filho tem display flex; imagens com largura e altura explícitas). Cada linha de texto é desenhada
// exatamente como o plano (layout.ts) mediu, com `nowrap`: o Satori não quebra de novo por conta própria.

export type ImagemFlyer = { uri: string; info: InfoImagem }
export type ImagensFlyer = { emprega: ImagemFlyer; redeCuca: ImagemFlyer; prefeitura: ImagemFlyer; logoEmpresa: ImagemFlyer | null }

const FONTE = "Fira Sans"

const CORES_BLOCO = {
    verde: { faixa: CORES.verde, fundo: CORES.blocoVerdeFundo },
    azul: { faixa: CORES.azul, fundo: CORES.blocoAzulFundo },
    laranja: { faixa: CORES.laranja, fundo: CORES.blocoLaranjaFundo },
} as const

const CORES_SELO = {
    verde: { fundo: CORES.seloVerdeFundo, texto: CORES.seloVerdeTexto },
    laranja: { fundo: CORES.seloLaranjaFundo, texto: CORES.seloLaranjaTexto },
    azul: { fundo: CORES.seloAzulFundo, texto: CORES.seloAzulTexto },
} as const

function Linhas({ texto, peso, cor, alinhamento = "center", alturaLinha = 1.1 }: { texto: TextoEncaixado; peso: number; cor: string; alinhamento?: "center" | "flex-start"; alturaLinha?: number }) {
    return (
        <div style={{ display: "flex", flexDirection: "column", alignItems: alinhamento }}>
            {texto.linhas.map((l, i) => (
                <div key={i} style={{ display: "flex", whiteSpace: "nowrap", fontSize: texto.tamanho, fontWeight: peso, color: cor, lineHeight: `${Math.round(texto.tamanho * alturaLinha)}px` }}>
                    {l}
                </div>
            ))}
        </div>
    )
}

function Faixas({ topo, altura, largura }: { topo: number; altura: number; largura: number }) {
    return (
        <div style={{ position: "absolute", top: topo, left: 0, width: largura, height: altura, display: "flex" }}>
            {CORES.faixas.map(c => (
                <div key={c} style={{ display: "flex", flex: 1, height: altura, backgroundColor: c }} />
            ))}
        </div>
    )
}

function Faisca({ x, y, escala = 1 }: { x: number; y: number; escala?: number }) {
    return <img alt="" src={iconeFaisca(CORES.faisca)} width={30 * escala} height={44 * escala} style={{ position: "absolute", left: x, top: y }} />
}

function Bloco({ bloco, largura }: { bloco: BlocoColuna; largura: number }) {
    const cores = CORES_BLOCO[bloco.cor]
    const { lista } = bloco
    const linha = alturaLinhaItem(lista.tamanho)
    const icone = Math.round(lista.tamanho * 1.2)
    return (
        <div style={{ display: "flex", flexDirection: "column", width: largura, height: bloco.altura, borderRadius: 26, backgroundColor: cores.fundo, overflow: "hidden" }}>
            <div style={{ display: "flex", alignItems: "center", height: 64, paddingLeft: 28, backgroundColor: cores.faixa, borderRadius: "26px 26px 22px 22px", color: CORES.branco, fontSize: 32, fontWeight: 700 }}>
                {bloco.titulo}
            </div>
            <div style={{ display: "flex", flexDirection: "column", paddingTop: 16, paddingLeft: 27, paddingRight: 20, gap: 12 }}>
                {lista.itens.map((item, i) => (
                    <div key={i} style={{ display: "flex", flexDirection: "row", alignItems: "flex-start" }}>
                        <img alt="" src={iconeCheck(cores.faixa)} width={icone} height={icone} style={{ marginTop: Math.round((linha - icone) / 2), marginRight: 70 - 27 - icone }} />
                        <div style={{ display: "flex", flexDirection: "column" }}>
                            {item.linhas.map((l, j) => (
                                <div key={j} style={{ display: "flex", whiteSpace: "nowrap", fontSize: lista.tamanho, fontWeight: 500, color: CORES.textoItem, lineHeight: `${linha}px` }}>
                                    {l}
                                </div>
                            ))}
                        </div>
                    </div>
                ))}
            </div>
        </div>
    )
}

export function TemplateFlyer({ plano, imagens }: { plano: PlanoFlyer; imagens: ImagensFlyer }): ReactElement {
    const { m } = plano
    const topoCab = m.cabecalhoTopo
    const alturaDoCartao = alturaCartao(m)
    const larguraCartao = m.largura - 2 * m.cartaoMargem
    const topoRodape = m.cartaoTopo + alturaDoCartao + 3
    const faixaTexto = encaixarTexto(plano.faixa, 430, [60, 56, 52, 48, 44, 40, 36], 1, 700)!
    const emprega = caberNaCaixa(imagens.emprega.info, 400, 95)
    const rede = caberNaCaixa(imagens.redeCuca.info, 140, 130)
    const prefeitura = caberNaCaixa(imagens.prefeitura.info, 170, 125)
    // AC8: logo enviada inteira dentro da caixa, com margem interna e fundo branco.
    const logoEmpresa = imagens.logoEmpresa ? caberNaCaixa(imagens.logoEmpresa.info, 352, 163) : null
    const larguraColuna = (m.largura - 2 * m.cartaoMargem - 2 * m.cartaoPadX - 20) / 2

    return (
        <div style={{ display: "flex", position: "relative", width: m.largura, height: m.altura, backgroundColor: CORES.roxo, fontFamily: FONTE }}>
            <Faixas topo={0} altura={m.faixaTopo} largura={m.largura} />

            {/* Cabeçalho: logo do Emprega+ e faixa da versão, à esquerda; caixa da empresa, à direita. */}
            <div style={{ position: "absolute", left: 50, top: topoCab, width: 470, height: 125, display: "flex", justifyContent: "center", alignItems: "flex-start", paddingTop: 16, backgroundColor: CORES.branco, borderRadius: 62 }}>
                <img alt="" src={imagens.emprega.uri} width={emprega.largura} height={emprega.altura} />
            </div>
            <div style={{ position: "absolute", left: 60, top: topoCab + 115, width: 488, height: 83, display: "flex", justifyContent: "center", alignItems: "center", backgroundColor: CORES.laranja, border: `4px solid ${CORES.branco}`, borderRadius: 42 }}>
                <div style={{ display: "flex", whiteSpace: "nowrap", color: CORES.branco, fontSize: faixaTexto.tamanho, fontWeight: 700, letterSpacing: 1 }}>{plano.faixa}</div>
            </div>
            <Faisca x={545} y={topoCab + 72} />
            <div style={{ position: "absolute", left: 630, top: topoCab, width: 400, height: 195, display: "flex", justifyContent: "center", alignItems: "center", backgroundColor: imagens.logoEmpresa ? CORES.branco : CORES.caixaEmpresa, border: `4px solid ${CORES.branco}`, borderRadius: 30 }}>
                {imagens.logoEmpresa && logoEmpresa ? (
                    <img alt="" src={imagens.logoEmpresa.uri} width={logoEmpresa.largura} height={logoEmpresa.altura} />
                ) : (
                    <Linhas texto={plano.empresa!} peso={700} cor={CORES.textoEmpresa} />
                )}
            </div>

            {/* Cartão branco. */}
            <div style={{ position: "absolute", left: m.cartaoMargem, top: m.cartaoTopo, width: larguraCartao, height: alturaDoCartao, display: "flex", flexDirection: "column", backgroundColor: CORES.branco, borderRadius: 36, paddingTop: m.cartaoPadTopo, paddingLeft: m.cartaoPadX, paddingRight: m.cartaoPadX }}>
                <div style={{ display: "flex", position: "relative", height: m.tituloAltura, justifyContent: "center", alignItems: "center", backgroundColor: CORES.verde, borderRadius: m.tituloAltura / 2 }}>
                    <Linhas texto={plano.titulo} peso={700} cor={CORES.branco} />
                    <Faisca x={920} y={(m.tituloAltura - 44) / 2} />
                </div>

                <div style={{ display: "flex", height: m.localAltura, marginTop: m.gapTituloLocal, justifyContent: "center", alignItems: "center" }}>
                    <img alt="" src={iconePino(CORES.textoLocal)} width={36} height={36} style={{ marginRight: 10 }} />
                    <Linhas texto={plano.local} peso={700} cor={CORES.textoLocal} />
                </div>

                {plano.selos.length > 0 && (
                <div style={{ display: "flex", height: m.selosAltura, marginTop: m.gapLocalSelos, gap: 22 }}>
                    {plano.selos.map(s => {
                        const cores = CORES_SELO[s.selo.cor]
                        return (
                            <div key={s.selo.tipo} style={{ display: "flex", width: s.largura, height: m.selosAltura, justifyContent: "center", alignItems: "center", backgroundColor: cores.fundo, borderRadius: 20 }}>
                                <img alt="" src={iconeContorno(s.selo.icone, cores.texto)} width={40} height={40} style={{ marginRight: 12 }} />
                                <Linhas texto={s.texto} peso={700} cor={cores.texto} />
                            </div>
                        )
                    })}
                </div>
                )}

                <div style={{ display: "flex", height: m.colunasAltura, marginTop: m.gapSelosColunas, gap: 20 }}>
                    <Bloco bloco={plano.colunaEsquerda} largura={larguraColuna} />
                    <div style={{ display: "flex", flexDirection: "column", width: larguraColuna, gap: m.gapBlocos }}>
                        {plano.colunaDireita.map(b => (
                            <Bloco key={b.titulo} bloco={b} largura={larguraColuna} />
                        ))}
                    </div>
                </div>

                <div style={{ display: "flex", position: "relative", height: m.chamadaAltura, marginTop: m.gapColunasChamada, marginLeft: 20, marginRight: 20, justifyContent: "center", alignItems: "center", backgroundColor: CORES.verde, borderRadius: m.chamadaAltura / 2 }}>
                    <div style={{ display: "flex", flexDirection: "column", alignItems: "center" }}>
                        <div style={{ display: "flex", whiteSpace: "nowrap", color: CORES.branco, fontSize: 38, fontWeight: 700, lineHeight: "43px" }}>CADASTRE SEU CURRÍCULO E</div>
                        <div style={{ display: "flex", whiteSpace: "nowrap", color: CORES.branco, fontSize: 38, fontWeight: 700, lineHeight: "43px" }}>FIQUE NO RADAR DAS VAGAS</div>
                    </div>
                    <Faisca x={835} y={(m.chamadaAltura - 44) / 2} />
                </div>

                <div style={{ display: "flex", height: m.whatsAltura, marginTop: m.gapChamadaWhats, marginLeft: 16, marginRight: 16, justifyContent: "center", alignItems: "center", backgroundColor: CORES.branco, border: `3px solid ${CORES.bordaWhats}`, borderRadius: m.whatsAltura / 2 }}>
                    <img alt="" src={iconeWhatsApp(CORES.iconeWhats)} width={52} height={52} style={{ marginRight: 14 }} />
                    <div style={{ display: "flex", whiteSpace: "nowrap", color: CORES.textoWhats, fontSize: plano.whats.tamanhoTexto, fontWeight: 600, marginRight: 14 }}>Envie para o WhatsApp:</div>
                    <div style={{ display: "flex", whiteSpace: "nowrap", color: CORES.numero, fontSize: plano.whats.tamanhoNumero, fontWeight: 700 }}>{plano.whats.numero}</div>
                </div>
            </div>

            {/* Rodapé branco com as logos da Rede Cuca e da Prefeitura/Juventude. */}
            <div style={{ position: "absolute", left: 0, top: topoRodape, width: m.largura, height: m.rodapeAltura, display: "flex", justifyContent: "center", alignItems: "center", backgroundColor: CORES.branco }}>
                <img alt="" src={imagens.redeCuca.uri} width={rede.largura} height={rede.altura} />
                <div style={{ display: "flex", width: 3, height: 85, marginLeft: 60, marginRight: 60, backgroundColor: CORES.traco }} />
                <img alt="" src={imagens.prefeitura.uri} width={prefeitura.largura} height={prefeitura.altura} />
            </div>

            <Faixas topo={m.altura - m.faixaBase} altura={m.faixaBase} largura={m.largura} />
        </div>
    )
}
