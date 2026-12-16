import { describe, expect, it } from "vitest"
import { montarRespostaPainel } from "./painel-indicadores"

describe("montarRespostaPainel (S-EMP-GES-15)", () => {
    it("totais vêm da soma dos status, sem corte em 1.000", () => {
        const r = montarRespostaPainel({
            tb_por_status: { disponivel: 1809 },
            cand_por_status: { pendente: 3039, rejeitado: 1667, selecionado: 52, contratado: 2 },
            vagas_por_status: { aberta: 16, fechada: 166 },
        })
        expect(r.talent_bank.total).toBe(1809)
        expect(r.talent_bank.por_status).toEqual({ disponivel: 1809 })
        expect(r.candidaturas.total).toBe(4760)
        expect(r.candidaturas.por_status.pendente).toBe(3039)
        expect(r.vagas.total).toBe(182)
    })

    it("primeiro emprego e com experiência coerentes", () => {
        const r = montarRespostaPainel({ tb_com_skills: 1402, tb_primeiro_emprego: 374 })
        expect(r.talent_bank.total_com_skills).toBe(1402)
        expect(r.talent_bank.primeiro_emprego).toBe(374)
        expect(r.talent_bank.com_experiencia).toBe(1028)
    })

    it("valores bigint em texto viram número", () => {
        const r = montarRespostaPainel({ cand_por_status: { pendente: "3039" }, tb_com_skills: "10", tb_primeiro_emprego: "4" })
        expect(r.candidaturas.total).toBe(3039)
        expect(r.talent_bank.com_experiencia).toBe(6)
    })

    it("áreas: top 8 por total, nome cortado no primeiro parêntese", () => {
        const tb_por_area: Record<string, number> = {}
        for (let i = 1; i <= 10; i++) tb_por_area[`Área ${i} (detalhe)`] = i * 10
        const r = montarRespostaPainel({ tb_por_area })
        expect(r.areas).toHaveLength(8)
        expect(r.areas[0]).toEqual({ name: "Área 10", value: 100 })
        expect(r.areas[7]).toEqual({ name: "Área 3", value: 30 })
    })

    it("escolaridade: top 11 por total", () => {
        const tb_por_escolaridade: Record<string, number> = {}
        for (let i = 1; i <= 13; i++) tb_por_escolaridade[`Nível ${i}`] = i
        const r = montarRespostaPainel({ tb_por_escolaridade })
        expect(r.escolaridade).toHaveLength(11)
        expect(r.escolaridade[0]).toEqual({ name: "Nível 13", value: 13 })
        expect(r.escolaridade[10]).toEqual({ name: "Nível 3", value: 3 })
    })

    it("vagas mais disputadas mantêm a ordem do banco e preenchem rótulos ausentes", () => {
        const r = montarRespostaPainel({
            vagas_mais_disputadas: [
                { titulo: "Auxiliar de Serviços Gerais", empresa: "Empresa A", total: 108 },
                { titulo: null, empresa: null, total: "50" },
            ],
        })
        expect(r.vagas_mais_disputadas).toEqual([
            { titulo: "Auxiliar de Serviços Gerais", empresa: "Empresa A", total: 108 },
            { titulo: "Vaga sem título", empresa: "Empresa não informada", total: 50 },
        ])
    })

    it("agregados ausentes ou nulos não quebram: zeros e listas vazias", () => {
        for (const entrada of [null, undefined, {}, { tb_por_status: null, cand_por_status: null, vagas_mais_disputadas: null }]) {
            const r = montarRespostaPainel(entrada)
            expect(r.talent_bank).toEqual({ total: 0, por_status: {}, primeiro_emprego: 0, com_experiencia: 0, total_com_skills: 0 })
            expect(r.areas).toEqual([])
            expect(r.escolaridade).toEqual([])
            expect(r.vagas).toEqual({ total: 0, por_status: {} })
            expect(r.candidaturas).toEqual({ total: 0, por_status: {} })
            expect(r.vagas_mais_disputadas).toEqual([])
        }
    })
})
