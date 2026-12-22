import { describe, expect, it } from "vitest"
import { LIMITES_CONTEUDO, validarConteudo, versaoDoTipo } from "./conteudo"
import { CONTEUDO_188, CONTEUDO_191, CONTEUDO_SELECAO_MAXIMO, CONTEUDO_VAGA_MAXIMO } from "./fixtures.test-util"

describe("schema da copy (AC1)", () => {
    it("aceita a copy dos flyers de referência", () => {
        expect(validarConteudo(CONTEUDO_191, "vaga").ok).toBe(true)
        expect(validarConteudo(CONTEUDO_188, "selecao").ok).toBe(true)
    })

    it("aceita os textos exatamente no limite", () => {
        expect(validarConteudo(CONTEUDO_VAGA_MAXIMO, "vaga").ok).toBe(true)
        expect(validarConteudo(CONTEUDO_SELECAO_MAXIMO, "selecao").ok).toBe(true)
    })

    it("as fixtures máximas estão de fato no limite (não passam dele)", () => {
        const L = LIMITES_CONTEUDO
        expect(CONTEUDO_VAGA_MAXIMO.nome_empresa.length).toBe(L.nomeEmpresa)
        expect(CONTEUDO_SELECAO_MAXIMO.nome_empresa.length).toBe(L.nomeEmpresa)
        expect(CONTEUDO_VAGA_MAXIMO.atividades).toHaveLength(L.atividades.max)
        for (const a of CONTEUDO_VAGA_MAXIMO.atividades) expect(a.length).toBeLessThanOrEqual(L.atividades.caracteres)
        expect(Math.max(...CONTEUDO_VAGA_MAXIMO.atividades.map(a => a.length))).toBe(L.atividades.caracteres)
        expect(CONTEUDO_VAGA_MAXIMO.requisitos).toHaveLength(L.requisitos.max)
        expect(Math.max(...CONTEUDO_VAGA_MAXIMO.requisitos.map(a => a.length))).toBe(L.requisitos.caracteres)
        expect(CONTEUDO_SELECAO_MAXIMO.leve_no_dia).toHaveLength(L.leveNoDia.max)
        for (const a of CONTEUDO_SELECAO_MAXIMO.leve_no_dia) expect(a.length).toBeLessThanOrEqual(L.leveNoDia.caracteres)
        expect(CONTEUDO_VAGA_MAXIMO.legenda.length).toBe(L.legenda)
    })

    it("recusa texto acima do limite, com mensagem clara", () => {
        const r = validarConteudo({ ...CONTEUDO_191, nome_empresa: "x".repeat(41) }, "vaga")
        expect(r.ok).toBe(false)
        if (!r.ok) expect(r.erros.join(" ")).toContain("Nome da empresa: no máximo 40 caracteres.")
        expect(validarConteudo({ ...CONTEUDO_191, atividades: ["a".repeat(71)] }, "vaga").ok).toBe(false)
        expect(validarConteudo({ ...CONTEUDO_191, requisitos: ["a".repeat(44)] }, "vaga").ok).toBe(false)
        expect(validarConteudo({ ...CONTEUDO_191, requisitos: ["a".repeat(43)] }, "vaga").ok).toBe(true)
        expect(validarConteudo({ ...CONTEUDO_188, leve_no_dia: ["a".repeat(41)] }, "selecao").ok).toBe(false)
        expect(validarConteudo({ ...CONTEUDO_191, legenda: "a".repeat(601) }, "vaga").ok).toBe(false)
    })

    it("recusa quantidade de itens fora do limite", () => {
        expect(validarConteudo({ ...CONTEUDO_191, atividades: [] }, "vaga").ok).toBe(false)
        expect(validarConteudo({ ...CONTEUDO_191, atividades: ["a", "b", "c", "d", "e"] }, "vaga").ok).toBe(false)
        expect(validarConteudo({ ...CONTEUDO_191, requisitos: ["a", "b", "c"] }, "vaga").ok).toBe(false)
        expect(validarConteudo({ ...CONTEUDO_188, leve_no_dia: [] }, "selecao").ok).toBe(true)
        expect(validarConteudo({ ...CONTEUDO_188, leve_no_dia: ["a", "b", "c", "d", "e"] }, "selecao").ok).toBe(false)
    })

    it("recusa item vazio ou só com espaços, e tira espaços das pontas", () => {
        expect(validarConteudo({ ...CONTEUDO_191, requisitos: ["   "] }, "vaga").ok).toBe(false)
        const r = validarConteudo({ ...CONTEUDO_191, nome_empresa: "  SPE PICI MD  " }, "vaga")
        expect(r.ok && r.conteudo.nome_empresa).toBe("SPE PICI MD")
    })

    it("recusa telefone, link e e-mail em qualquer texto", () => {
        for (const sujo of ["Ligue 85 99940-1057", "(85) 3105.1234", "www.empresa.com", "https://x.co", "rh@empresa.com"]) {
            expect(validarConteudo({ ...CONTEUDO_191, atividades: [sujo] }, "vaga").ok).toBe(false)
            expect(validarConteudo({ ...CONTEUDO_191, legenda: sujo }, "vaga").ok).toBe(false)
        }
        // Números comuns de vaga não são telefone.
        expect(validarConteudo({ ...CONTEUDO_191, requisitos: ["Maior de 18 anos", "Salário de R$ 1.500,00"] }, "vaga").ok).toBe(true)
    })

    it("recusa campos que não são da versão (strict)", () => {
        expect(validarConteudo({ ...CONTEUDO_191, leve_no_dia: [] }, "vaga").ok).toBe(false)
        expect(validarConteudo({ ...CONTEUDO_188, atividades: ["a"] }, "selecao").ok).toBe(false)
        expect(validarConteudo(null, "vaga").ok).toBe(false)
    })

    it("versão pelo tipo da vaga", () => {
        expect(versaoDoTipo("selecao_evento")).toBe("selecao")
        expect(versaoDoTipo("vaga_normal")).toBe("vaga")
        expect(versaoDoTipo(null)).toBe("vaga")
    })
})
