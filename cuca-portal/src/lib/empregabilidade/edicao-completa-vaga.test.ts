import { describe, expect, it } from "vitest"
import { camposAlterados, inteiroOuNull, normalizarValor, opcoesComAtual, tituloSelecao } from "./edicao-completa-vaga"

describe("normalizarValor", () => {
    it("texto vazio ou só espaços vira null; texto é aparado", () => {
        expect(normalizarValor("")).toBeNull()
        expect(normalizarValor("   ")).toBeNull()
        expect(normalizarValor(undefined)).toBeNull()
        expect(normalizarValor(" CLT ")).toBe("CLT")
    })
    it("número e booleano passam como estão", () => {
        expect(normalizarValor(0)).toBe(0)
        expect(normalizarValor(false)).toBe(false)
    })
})

describe("inteiroOuNull", () => {
    it("aceita só inteiro positivo", () => {
        expect(inteiroOuNull("20")).toBe(20)
        expect(inteiroOuNull(5)).toBe(5)
        expect(inteiroOuNull("")).toBeNull()
        expect(inteiroOuNull("0")).toBeNull()
        expect(inteiroOuNull("abc")).toBeNull()
        expect(inteiroOuNull(null)).toBeNull()
    })
})

describe("camposAlterados", () => {
    const original = {
        titulo: "Atendente",
        tipo_contrato: "CLT",
        carga_horaria: "Seg a Sex das 8h às 17h, sábado alternado",
        salario: null,
        limite_curriculos: 20,
        pcd_vaga: false,
    }

    it("valores da empresa que ninguém tocou não entram (round-trip sem perda)", () => {
        const atual = {
            titulo: "Atendente",
            tipo_contrato: "CLT",
            carga_horaria: "Seg a Sex das 8h às 17h, sábado alternado",
            salario: "",
            limite_curriculos: inteiroOuNull("20"),
            pcd_vaga: false,
        }
        expect(camposAlterados(original, atual)).toEqual({})
    })

    it("só o campo alterado vai para o banco", () => {
        const atual = { ...original, titulo: "Atendente de Loja", salario: "R$ 1.600" }
        expect(camposAlterados(original, atual)).toEqual({ titulo: "Atendente de Loja", salario: "R$ 1.600" })
    })

    it("apagar um campo opcional grava null", () => {
        expect(camposAlterados(original, { ...original, limite_curriculos: inteiroOuNull("") })).toEqual({ limite_curriculos: null })
    })

    it("espaço a mais não conta como alteração", () => {
        expect(camposAlterados(original, { ...original, titulo: " Atendente " })).toEqual({})
    })

    it("booleano alterado entra", () => {
        expect(camposAlterados(original, { ...original, pcd_vaga: true })).toEqual({ pcd_vaga: true })
    })

    it("campo que não está no formulário nunca entra", () => {
        expect(camposAlterados(original, { titulo: "Atendente" })).toEqual({})
    })
})

describe("opcoesComAtual", () => {
    const opcoes = ["clt", "pj"]
    it("valor gravado fora da lista aparece primeiro", () => {
        expect(opcoesComAtual(opcoes, "CLT")).toEqual(["CLT", "clt", "pj"])
    })
    it("valor da lista ou vazio não duplica", () => {
        expect(opcoesComAtual(opcoes, "pj")).toEqual(opcoes)
        expect(opcoesComAtual(opcoes, "")).toEqual(opcoes)
        expect(opcoesComAtual(opcoes, null)).toEqual(opcoes)
    })
})

describe("tituloSelecao", () => {
    it("segue a regra da criação", () => {
        expect(tituloSelecao("Mercadinho X")).toBe("Processo Seletivo — Mercadinho X")
    })
})
