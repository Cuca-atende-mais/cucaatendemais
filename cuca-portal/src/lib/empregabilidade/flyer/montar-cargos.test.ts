import { describe, expect, it } from "vitest"
import { SELECAO_188 } from "./fixtures.test-util"
import { TAMANHOS } from "./medidas"
import { montarCargos, nomeCargo, orcamentoCargos, textoCargo } from "./montar-cargos"

const cargos = (n: number, nome = "Cargo de Teste") => Array.from({ length: n }, (_, i) => ({ titulo: `${nome} ${i + 1}`, quantidade: 2, faixa_etaria: "Maior de 18 anos" }))
const FAIXA = "Maior de 18 anos"
const textos = (l: ReturnType<typeof montarCargos>) => l.itens.map(i => i.linhas.join(" "))

describe("montarCargos (AC5)", () => {
    it("nomes de cargo em caixa de título", () => {
        expect(nomeCargo("AUXILIAR DE SERVIÇOS GERAIS")).toBe("Auxiliar de Serviços Gerais")
        expect(nomeCargo("  garçom ")).toBe("Garçom")
        expect(nomeCargo("OPERADOR DE CAIXA E REPOSITOR")).toBe("Operador de Caixa e Repositor")
    })

    it("faixa diferente da vaga entra entre parênteses; igual não entra", () => {
        expect(textoCargo({ titulo: "APRENDIZ", quantidade: 4, faixa_etaria: "A partir de 14 anos" }, "Maior de 18 anos")).toBe("Aprendiz — 4 vagas (a partir de 14 anos)")
        expect(textoCargo({ titulo: "CUMIM", quantidade: 4, faixa_etaria: "maior de 18  anos" }, "Maior de 18 anos")).toBe("Cumim — 4 vagas")
        expect(textoCargo({ titulo: "GARÇOM", quantidade: 1, faixa_etaria: null }, "Maior de 18 anos")).toBe("Garçom — 1 vaga")
        expect(textoCargo({ titulo: "GARÇOM", quantidade: null }, null)).toBe("Garçom")
        expect(textoCargo({ titulo: "  " }, null)).toBeNull()
    })

    for (const tamanho of TAMANHOS) {
        describe(tamanho, () => {
            it("1 e 4 cargos cabem inteiros (#188)", () => {
                expect(textos(montarCargos(cargos(1), FAIXA, tamanho))).toEqual(["Cargo de Teste 1 — 2 vagas"])
                const l = montarCargos(SELECAO_188.cargos_lista, SELECAO_188.faixa_etaria, tamanho)
                expect(l.mostrados).toBe(4)
                expect(textos(l)).toEqual(["Cumim — 4 vagas", "Garçom — 4 vagas", "Aprendiz — 4 vagas (a partir de 14 anos)", "Auxiliar de Serviços Gerais — 1 vaga"])
            })

            it.each([6, 9, 20])("%i cargos: o que não cabe vira 'e mais X cargos', sem passar da coluna", n => {
                const l = montarCargos(cargos(n), FAIXA, tamanho)
                expect(l.altura).toBeLessThanOrEqual(orcamentoCargos(tamanho))
                expect(l.mostrados).toBeGreaterThan(0)
                const t = textos(l)
                if (l.mostrados < n) {
                    const sobra = n - l.mostrados
                    expect(t.at(-1)).toBe(sobra === 1 ? "e mais 1 cargo" : `e mais ${sobra} cargos`)
                } else {
                    expect(t).toHaveLength(n)
                }
                // Ordem do cadastro preservada.
                expect(t.slice(0, l.mostrados)).toEqual(cargos(n).slice(0, l.mostrados).map(c => `${c.titulo} — 2 vagas`))
            })

            it("nome muito longo quebra em linhas, nunca é cortado", () => {
                const longo = "Técnico de Manutenção Eletromecânica Industrial e Predial com Experiência"
                const l = montarCargos([{ titulo: longo, quantidade: 1 }], null, tamanho)
                expect(l.mostrados).toBe(1)
                expect(l.itens[0].linhas.length).toBeGreaterThan(1)
                expect(l.itens[0].linhas.join(" ")).toBe(`${nomeCargo(longo)} — 1 vaga`)
            })
        })
    }

    it("o vertical mostra pelo menos tantos cargos quanto o retrato", () => {
        for (const n of [6, 9, 20]) {
            expect(montarCargos(cargos(n), FAIXA, "vertical").mostrados).toBeGreaterThanOrEqual(montarCargos(cargos(n), FAIXA, "retrato").mostrados)
        }
    })
})
