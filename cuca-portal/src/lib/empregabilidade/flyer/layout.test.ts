import { describe, expect, it } from "vitest"
import type { ConteudoSelecao, ConteudoVaga } from "./conteudo"
import { montarDadosFlyer } from "./dados-vaga"
import { CONTEUDO_188, CONTEUDO_191, CONTEUDO_SELECAO_MAXIMO, CONTEUDO_VAGA_MAXIMO, EMPRESA_188, EMPRESA_191, SELECAO_188, UNIDADES, VAGA_191, vaga } from "./fixtures.test-util"
import { FlyerNaoCabeErro, planejarFlyer, planejarLocal, planejarNomeEmpresa, planejarSelos, planejarTitulo, planejarWhats, type BlocoColuna } from "./layout"
import { larguraTexto } from "./medida-texto"
import { alturaCartao, alturaUtilBloco, MEDIDAS, TAMANHOS, type TamanhoFlyer } from "./medidas"

const NUMERO = "(85) 9 9940-1057"

function plano(v: ReturnType<typeof vaga>, conteudo: ConteudoVaga | ConteudoSelecao, tamanho: TamanhoFlyer, temLogo = false) {
    return planejarFlyer({ dados: montarDadosFlyer(v, EMPRESA_191, UNIDADES), conteudo, numero: NUMERO, tamanho, temLogo })
}

function textosBloco(b: BlocoColuna) {
    return b.lista.itens.map(i => i.linhas.join(" "))
}

/** Toda linha medida cabe na largura dada, no tamanho e peso dados. */
function cabe(linhas: string[], tamanho: number, largura: number, peso: 500 | 600 | 700 = 700) {
    for (const l of linhas) expect(larguraTexto(l, tamanho, peso)).toBeLessThanOrEqual(largura)
}

describe("medidas (AC10)", () => {
    it("retrato 1080×1350; vertical 1080×1920 com 220 px livres em cima e embaixo", () => {
        expect([MEDIDAS.retrato.largura, MEDIDAS.retrato.altura]).toEqual([1080, 1350])
        expect([MEDIDAS.vertical.largura, MEDIDAS.vertical.altura]).toEqual([1080, 1920])
        const v = MEDIDAS.vertical
        expect(v.cabecalhoTopo).toBeGreaterThanOrEqual(220)
        // O fundo branco do rodapé pode entrar na zona livre; as logos (até 130 px, centralizadas) não.
        const topoRodape = v.cartaoTopo + alturaCartao(v) + 3
        expect(topoRodape + (v.rodapeAltura + 130) / 2).toBeLessThanOrEqual(1920 - 220)
        const r = MEDIDAS.retrato
        // A faixa colorida de baixo é desenhada por cima do rodapé; as logos ficam acima dela.
        expect(r.cartaoTopo + alturaCartao(r) + 3 + (r.rodapeAltura + 130) / 2).toBeLessThanOrEqual(1350 - r.faixaBase)
    })
})

describe("textos únicos (AC6, AC8)", () => {
    it("título: 1 linha grande; longo vai para 2 linhas menores", () => {
        expect(planejarTitulo("BOMBEIRO HIDRÁULICO")).toEqual({ tamanho: 60, linhas: ["BOMBEIRO HIDRÁULICO"] })
        const longo = planejarTitulo("MOTORISTA (CATEGORIA D) - ROTA INTERIOR E REGIÃO METROPOLITANA")
        expect(longo.linhas.length).toBe(2)
        expect(longo.tamanho).toBeLessThanOrEqual(40)
    })

    it("título que não cabe nem em 2 linhas → erro claro", () => {
        expect(() => planejarTitulo("PALAVRA ".repeat(30))).toThrow(FlyerNaoCabeErro)
    })

    it("caixa da empresa: 40 caracteres cabem em até 3 linhas", () => {
        for (const nome of [CONTEUDO_VAGA_MAXIMO.nome_empresa, CONTEUDO_SELECAO_MAXIMO.nome_empresa, "DISTRIBUIDORA FARMACÊUTICA NORDESTE MAIS"]) {
            const r = planejarNomeEmpresa(nome)
            expect(r.linhas.length).toBeLessThanOrEqual(3)
            cabe(r.linhas, r.tamanho, 352)
            expect(r.linhas.join(" ")).toBe(nome.toUpperCase())
        }
        expect(planejarNomeEmpresa("SPE PICI MD")).toEqual({ tamanho: 56, linhas: ["SPE PICI MD"] })
    })

    it("linha do local: 1 linha; a mais longa possível vai para 2 linhas", () => {
        expect(planejarLocal("SPE PICI MD • CUCA PICI").linhas).toHaveLength(1)
        const longa = planejarLocal(`${"W".repeat(40)} • CUCA JOSÉ WALTER`)
        expect(longa.linhas.length).toBeLessThanOrEqual(2)
    })

    it("selos: textos longos reduzem a fonte ou vão para 2 linhas, sem estourar o selo", () => {
        const s = planejarSelos([
            { tipo: "contrato", cor: "verde", icone: "maleta", texto: "TEMPORÁRIO" },
            { tipo: "salario", cor: "laranja", icone: "moedas", texto: "R$ 2.218,78 + COMISSÃO" },
            { tipo: "dias", cor: "azul", icone: "calendario", texto: "SEG À SEX" },
        ])
        for (const x of s) cabe(x.texto.linhas, x.texto.tamanho, x.largura - 2 * 18 - 40 - 12)
        expect(s[1].texto.linhas.length).toBe(2)
    })

    it("WhatsApp cabe na pílula", () => {
        const w = planejarWhats(NUMERO)
        expect(w.tamanhoNumero).toBe(50)
    })
})

describe("planejarFlyer (AC2, AC5, AC6)", () => {
    for (const tamanho of TAMANHOS) {
        describe(tamanho, () => {
            it("#191: 4 atividades, requisitos e os 3 benefícios", () => {
                const p = plano(VAGA_191, CONTEUDO_191, tamanho)
                expect(p.empresa?.linhas).toEqual(["SPE PICI MD"])
                expect(p.colunaEsquerda.titulo).toBe("ATIVIDADES")
                expect(p.colunaEsquerda.lista.mostrados).toBe(4)
                expect(p.colunaDireita.map(b => b.titulo)).toEqual(["REQUISITOS", "BENEFÍCIOS"])
                expect(textosBloco(p.colunaDireita[1])).toEqual(["Refeitório no Local", "Cesta Básica", "Vale Transporte"])
            })

            it("#188: cargos, requisitos e leve no dia", () => {
                const p = planejarFlyer({ dados: montarDadosFlyer(SELECAO_188, EMPRESA_188, UNIDADES), conteudo: CONTEUDO_188, numero: NUMERO, tamanho, temLogo: false })
                expect(p.colunaEsquerda.titulo).toBe("CARGOS")
                expect(p.colunaEsquerda.lista.mostrados).toBe(4)
                expect(p.colunaDireita.map(b => b.titulo)).toEqual(["REQUISITOS", "LEVE NO DIA"])
                expect(textosBloco(p.colunaDireita[1])).toEqual(["Currículo impresso"])
            })

            it("4 benefícios aparecem inteiros", () => {
                const p = plano(vaga({ beneficios: "Vale Transporte, Cesta Básica, Plano de Saúde, Refeitório no Local" }), CONTEUDO_191, tamanho)
                expect(p.colunaDireita[1].lista.mostrados).toBe(4)
                expect(textosBloco(p.colunaDireita[1])).toHaveLength(4)
            })

            it("5 ou mais benefícios: os 3 primeiros e 'e mais X benefícios'", () => {
                for (const [lista, resto] of [
                    ["Vale Transporte, Cesta Básica, Plano de Saúde, Refeitório no Local, Seguro de Vida", "e mais 2 benefícios"],
                    ["Vale Transporte, Cesta Básica, Plano de Saúde, Refeitório no Local, Seguro de Vida, Bônus", "e mais 3 benefícios"],
                ] as const) {
                    const p = plano(vaga({ beneficios: lista }), CONTEUDO_191, tamanho)
                    const b = p.colunaDireita[1]
                    expect(b.lista.mostrados).toBe(3)
                    expect(textosBloco(b)).toEqual(["Vale Transporte", "Cesta Básica", "Plano de Saúde", resto])
                }
            })

            it("requisitos de 1 linha não roubam benefícios: 4 aparecem; com 6, 3 + 'e mais 3'", () => {
                const conteudo = { ...CONTEUDO_191, requisitos: ["Ensino médio completo", "Experiência na função"] }
                const com4 = plano(vaga({ tipo_contrato: "clt", beneficios: "Vale Transporte, Cesta Básica, Plano de Saúde, Refeitório no Local" }), conteudo, tamanho)
                expect(textosBloco(com4.colunaDireita[1])).toEqual(["Vale Transporte", "Cesta Básica", "Plano de Saúde", "Refeitório no Local"])
                const com6 = plano(vaga({ tipo_contrato: "clt", beneficios: "Vale Transporte, Cesta Básica, Plano de Saúde, Refeitório no Local, Seguro de Vida, Bônus" }), conteudo, tamanho)
                expect(textosBloco(com6.colunaDireita[1])).toEqual(["Vale Transporte", "Cesta Básica", "Plano de Saúde", "e mais 3 benefícios"])
            })

            it("leve no dia com 4 itens aparece inteiro (requisito curto)", () => {
                const conteudo = { ...CONTEUDO_188, requisitos: ["Maior de 18 anos"], leve_no_dia: CONTEUDO_SELECAO_MAXIMO.leve_no_dia }
                const p = plano(vaga({ tipo: "selecao_evento", total_vagas: 13, cargos_lista: SELECAO_188.cargos_lista }), conteudo, tamanho)
                expect(p.colunaDireita[1].lista.mostrados).toBe(4)
            })

            it("sem benefícios: requisitos ocupam a coluna inteira", () => {
                const p = plano(vaga({ beneficios: null }), CONTEUDO_191, tamanho)
                expect(p.colunaDireita.map(b => b.titulo)).toEqual(["REQUISITOS"])
                expect(p.colunaDireita[0].altura).toBe(p.m.colunasAltura)
            })

            it("com logo, a caixa não planeja o nome", () => {
                expect(plano(VAGA_191, CONTEUDO_191, tamanho, true).empresa).toBeNull()
            })

            it("nenhum bloco passa da altura e nenhuma linha passa da largura", () => {
                for (const p of [plano(VAGA_191, CONTEUDO_191, tamanho), plano(vaga({ beneficios: null }), CONTEUDO_VAGA_MAXIMO, tamanho)]) {
                    const m = p.m
                    expect(p.colunaEsquerda.lista.altura).toBeLessThanOrEqual(alturaUtilBloco(m, p.colunaEsquerda.altura))
                    const soma = p.colunaDireita.reduce((s, b) => s + b.altura, 0) + (p.colunaDireita.length - 1) * m.gapBlocos
                    expect(soma).toBeLessThanOrEqual(m.colunasAltura)
                    for (const b of [p.colunaEsquerda, ...p.colunaDireita]) {
                        expect(b.lista.altura).toBeLessThanOrEqual(alturaUtilBloco(m, b.altura))
                        for (const i of b.lista.itens) cabe(i.linhas, b.lista.tamanho, m.itemLarguraTexto, 500)
                    }
                }
            })
        })
    }

    it("sem nenhum selo, as colunas ficam com o espaço da linha de selos", () => {
        const p = plano(vaga({ beneficios: null }), CONTEUDO_191, "retrato")
        const m = MEDIDAS.retrato
        expect(p.selos).toEqual([])
        expect(p.m.colunasAltura).toBe(m.colunasAltura + m.selosAltura + m.gapLocalSelos)
        expect(alturaCartao(p.m)).toBe(alturaCartao(m))
    })

    // AC6 + AC2: com a copy no limite máximo do AC1 (2 requisitos de 43 caracteres, 4 atividades de 70, 4 itens de
    // "leve no dia" de até 40), os dois tamanhos mostram tudo: 4 benefícios, ou 3 + "e mais X", e os 4 itens.
    for (const tamanho of TAMANHOS) {
        it(`copy no limite máximo cabe inteira (${tamanho})`, () => {
            const selos = { tipo_contrato: "clt", salario: "R$ 1.800,00", carga_horaria: " | Seg à Sex" }
            const com4 = plano(vaga({ ...selos, beneficios: "Plano de Saúde, Cesta Básica, Refeitório no Local, Vale Transporte" }), CONTEUDO_VAGA_MAXIMO, tamanho)
            expect(com4.colunaEsquerda.lista.mostrados).toBe(4)
            // No retrato, os 2 requisitos de 43 caracteres ficam em 1 linha cada (no vertical sobra espaço e a fonte é maior).
            if (tamanho === "retrato") expect(com4.colunaDireita[0].lista.itens.every(i => i.linhas.length === 1)).toBe(true)
            expect(textosBloco(com4.colunaDireita[1])).toEqual(["Plano de Saúde", "Cesta Básica", "Refeitório no Local", "Vale Transporte"])

            const com6 = plano(vaga({ ...selos, beneficios: "Plano de Saúde, Cesta Básica, Refeitório no Local, Vale Transporte, Seguro de Vida, Bônus" }), CONTEUDO_VAGA_MAXIMO, tamanho)
            expect(textosBloco(com6.colunaDireita[1])).toEqual(["Plano de Saúde", "Cesta Básica", "Refeitório no Local", "e mais 3 benefícios"])

            const sel = plano(vaga({ tipo: "selecao_evento", total_vagas: 13, cargos_lista: SELECAO_188.cargos_lista, datas_selecao: SELECAO_188.datas_selecao }), CONTEUDO_SELECAO_MAXIMO, tamanho)
            expect(sel.colunaDireita[1].lista.mostrados).toBe(4)
            expect(textosBloco(sel.colunaDireita[1])).toEqual(CONTEUDO_SELECAO_MAXIMO.leve_no_dia)
        })
    }

    it("requisito fora do schema (caixa alta, 2 linhas) degrada com 'e mais', sem falhar", () => {
        const conteudo = { ...CONTEUDO_191, requisitos: ["MAIOR DE 18 ANOS COM ENSINO MÉDIO COMPLETO", "CNH CATEGORIA D E CURSO MOPP EM DIA NR-35"] }
        const p = plano(vaga({ tipo_contrato: "clt", beneficios: "Vale Transporte, Cesta Básica, Plano de Saúde, Refeitório no Local" }), conteudo, "retrato")
        const b = p.colunaDireita[1]
        expect(b.lista.mostrados).toBeGreaterThanOrEqual(1)
        if (b.lista.mostrados < 4) expect(textosBloco(b).at(-1)).toMatch(/^e mais \d+ benefícios?$/)
    })

    it("atividades no limite máximo cabem nos dois tamanhos", () => {
        for (const tamanho of TAMANHOS) {
            const p = plano(vaga({ beneficios: null }), CONTEUDO_VAGA_MAXIMO, tamanho)
            expect(p.colunaEsquerda.lista.mostrados).toBe(4)
        }
    })
})
