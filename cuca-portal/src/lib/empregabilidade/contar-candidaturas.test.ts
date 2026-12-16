import { describe, expect, it, vi } from "vitest"
import { contarCandidaturasPorVaga } from "./contar-candidaturas"

describe("contarCandidaturasPorVaga (S-EMP-GES-14)", () => {
    it("uma chamada para todas as vagas e devolve o mapa vaga → total", async () => {
        const rpc = vi.fn(async () => ({ data: [{ vaga_id: "v194", total: 7 }, { vaga_id: "v200", total: 44 }], error: null }))
        const contagem = await contarCandidaturasPorVaga({ rpc }, ["v194", "v200", "v-sem"])
        expect(rpc).toHaveBeenCalledTimes(1)
        expect(rpc).toHaveBeenCalledWith("emp_contar_candidaturas_por_vaga", { p_vaga_ids: ["v194", "v200", "v-sem"] })
        expect(contagem).toEqual({ v194: 7, v200: 44 })
    })

    it("total que vem como string (bigint) vira número", async () => {
        const rpc = vi.fn(async () => ({ data: [{ vaga_id: "v1", total: "3194" }], error: null }))
        expect(await contarCandidaturasPorVaga({ rpc }, ["v1"])).toEqual({ v1: 3194 })
    })

    it("conta acima de 1.000 sem corte (a contagem vem pronta do banco)", async () => {
        const rpc = vi.fn(async () => ({ data: [{ vaga_id: "v1", total: 1500 }, { vaga_id: "v2", total: 1700 }], error: null }))
        expect(await contarCandidaturasPorVaga({ rpc }, ["v1", "v2"])).toEqual({ v1: 1500, v2: 1700 })
    })

    it("lista vazia: não chama o banco", async () => {
        const rpc = vi.fn()
        expect(await contarCandidaturasPorVaga({ rpc }, [])).toEqual({})
        expect(rpc).not.toHaveBeenCalled()
    })

    it("erro do banco: mapa vazio (a coluna mostra 0) sem derrubar a tela", async () => {
        const erro = vi.spyOn(console, "error").mockImplementation(() => {})
        const rpc = vi.fn(async () => ({ data: null, error: { message: "falhou" } }))
        expect(await contarCandidaturasPorVaga({ rpc }, ["v1"])).toEqual({})
        expect(erro).toHaveBeenCalled()
        erro.mockRestore()
    })

    it("ignora linha sem vaga ou com total inválido", async () => {
        const rpc = vi.fn(async () => ({ data: [{ vaga_id: null, total: 2 }, { vaga_id: "v1", total: null }, { vaga_id: "v2", total: "x" }], error: null }))
        expect(await contarCandidaturasPorVaga({ rpc }, ["v1", "v2"])).toEqual({})
    })
})
