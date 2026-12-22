import type { SupabaseClient } from "@supabase/supabase-js"
import { describe, expect, it } from "vitest"
import { CHAVES_CONFIG_FLYER, lerConfigFlyer, lerVagaFlyer } from "./leituras-servidor"

type Chamada = { tabela: string; colunas?: string; filtros: [string, string, unknown][] }

function adminFalso(dados: Record<string, unknown[]>, chamadas: Chamada[] = []) {
    return {
        from(tabela: string) {
            const c: Chamada = { tabela, filtros: [] }
            chamadas.push(c)
            const filtrar = () => {
                let linhas = dados[tabela] ?? []
                for (const [op, col, v] of c.filtros) {
                    linhas = linhas.filter(l => {
                        const x = (l as Record<string, unknown>)[col]
                        return op === "eq" ? x === v : (v as unknown[]).includes(x)
                    })
                }
                return linhas
            }
            const q: Record<string, unknown> = {
                select(colunas: string) { c.colunas = colunas; return q },
                eq(col: string, v: unknown) { c.filtros.push(["eq", col, v]); return q },
                in(col: string, v: unknown[]) { c.filtros.push(["in", col, v]); return q },
                maybeSingle: async () => ({ data: filtrar()[0] ?? null, error: null }),
                then: (resolve: (v: unknown) => unknown) => resolve({ data: filtrar(), error: null }),
            }
            return q
        },
    } as unknown as SupabaseClient
}

describe("lerConfigFlyer (AC16)", () => {
    it("pede só as 5 chaves e converte os valores", async () => {
        const chamadas: Chamada[] = []
        const admin = adminFalso({
            system_config: [
                { chave: "empregabilidade_numero_divulgacao", valor: " 5585999401057 " },
                { chave: "empregabilidade_flyer_ia_limite_diario", valor: "30" },
                { chave: "empregabilidade_flyer_limite_ajustes_usd", valor: "0.10" },
                { chave: "empregabilidade_flyer_modelo", valor: "gpt-4o-mini" },
                { chave: "openai_precos_usd_por_milhao", valor: '{"gpt-4o-mini":{"entrada":0.15,"saida":0.6}}' },
                { chave: "outra_chave_secreta", valor: "nao-deve-sair" },
            ],
        }, chamadas)
        const c = await lerConfigFlyer(admin)
        expect(chamadas[0].filtros).toEqual([["in", "chave", [...CHAVES_CONFIG_FLYER]]])
        expect(CHAVES_CONFIG_FLYER).toHaveLength(5)
        expect(c).toEqual({
            numero: "5585999401057",
            limiteDiario: 30,
            limiteAjustesUsd: 0.1,
            modelo: "gpt-4o-mini",
            precos: { "gpt-4o-mini": { entrada: 0.15, saida: 0.6 } },
        })
    })

    it("chaves ausentes ou inválidas viram nulo", async () => {
        const c = await lerConfigFlyer(adminFalso({ system_config: [{ chave: "openai_precos_usd_por_milhao", valor: "{quebrado" }, { chave: "empregabilidade_flyer_ia_limite_diario", valor: "abc" }] }))
        expect(c).toEqual({ numero: null, limiteDiario: null, limiteAjustesUsd: null, modelo: null, precos: null })
    })
})

describe("lerVagaFlyer (AC16)", () => {
    it("lê só as colunas do flyer, com a empresa", async () => {
        const chamadas: Chamada[] = []
        const admin = adminFalso({
            vagas: [{ id: "v1", titulo: "Garçom", empresa_id: "e1" }],
            empresas: [{ id: "e1", nome: "THCC ALIMENTOS LTDA", nome_fantasia: null }],
        }, chamadas)
        const r = await lerVagaFlyer(admin, "v1")
        expect(r?.vaga.titulo).toBe("Garçom")
        expect(r?.empresa.nome).toBe("THCC ALIMENTOS LTDA")
        expect(chamadas[0].colunas).not.toContain("*")
        // Campos que só a IA usa: sem eles, a copy sairia sem as atividades e os requisitos do cadastro.
        const colunas = chamadas[0].colunas!.split(", ")
        for (const c of ["descricao", "requisitos", "escolaridade_minima", "pcd_vaga", "pcd_tipo", "observacoes_selecao"]) expect(colunas).toContain(c)
        expect(chamadas[1].colunas).toBe("nome, nome_fantasia")
    })

    it("vaga inexistente → null; sem empresa → nomes nulos", async () => {
        const admin = adminFalso({ vagas: [{ id: "v2", empresa_id: null }] })
        expect(await lerVagaFlyer(admin, "nao-existe")).toBeNull()
        expect((await lerVagaFlyer(admin, "v2"))?.empresa).toEqual({ nome: null, nome_fantasia: null })
    })
})
