import { afterEach, describe, expect, it, vi } from "vitest"
import { CONTEUDO_188, CONTEUDO_191 } from "./fixtures.test-util"
import {
    buscarVagas, chamarFlyer, detalheEvento, filtrarFlyers, montarLegenda, podeGerarFlyer, rotuloAcao, urlDaVaga,
    type FlyerDaLista, type VagaAbertaFlyer,
} from "./tela"

// S-EMP-FLY-03 (AC13): regras puras das telas.

const flyer = (id: string, status: "rascunho" | "final", tipo: string | null): FlyerDaLista => ({
    id, status, nome_empresa: "X", criado_por_nome: "Ana", criado_em: "2026-12-22T12:00:00Z", finalizado_por_nome: null, finalizado_em: null,
    vaga: tipo ? { id: `v${id}`, numero_vaga: 1, titulo: "T", tipo, status: "aberta" } : null,
})

describe("filtros da lista", () => {
    const lista = [flyer("1", "rascunho", "vaga_normal"), flyer("2", "final", "vaga_normal"), flyer("3", "final", "selecao_evento")]
    const ids = (status: "rascunho" | "final" | "todos", tipo: "vaga" | "selecao" | "todos") => filtrarFlyers(lista, { status, tipo }).map(f => f.id)
    it("status, tipo e os dois juntos", () => {
        expect(ids("todos", "todos")).toEqual(["1", "2", "3"])
        expect(ids("rascunho", "todos")).toEqual(["1"])
        expect(ids("todos", "selecao")).toEqual(["3"])
        expect(ids("final", "vaga")).toEqual(["2"])
    })
})

it("busca sem acento por número, título, empresa, tipo e unidade", () => {
    const vagas: VagaAbertaFlyer[] = [
        { id: "a", numero_vaga: 191, titulo: "Bombeiro Hidráulico", tipo: "vaga_normal", empresa: "SPE Pici", unidade: "CUCA PICI" },
        { id: "b", numero_vaga: 188, titulo: "Garçom", tipo: "selecao_evento", empresa: null, unidade: null },
    ]
    const ids = (t: string) => buscarVagas(vagas, t).map(v => v.id)
    expect(ids("  ")).toEqual(["a", "b"])
    expect(ids("hidraulico")).toEqual(["a"])
    expect(ids("#188")).toEqual(["b"])
    expect(ids("selecao")).toEqual(["b"])
    expect(ids("cuca pici")).toEqual(["a"])
})

it("atalho: vaga aberta, com permissão e para o dono ou Developer", () => {
    const vaga = { status: "aberta", liberada_por_usuario: "dono" }
    const dono = { id: "dono", developer: false, temPermissao: true }
    expect(podeGerarFlyer(vaga, dono)).toBe(true)
    expect(podeGerarFlyer(vaga, { ...dono, id: "outro" })).toBe(false)
    expect(podeGerarFlyer(vaga, { ...dono, id: "outro", developer: true })).toBe(true)
    expect(podeGerarFlyer(vaga, { ...dono, temPermissao: false })).toBe(false)
    expect(podeGerarFlyer({ ...vaga, status: "preenchida" }, { ...dono, developer: true })).toBe(false)
    expect(podeGerarFlyer({ status: "aberta", liberada_por_usuario: null }, { ...dono, id: undefined })).toBe(false)
})

it("link da vaga e da seleção", () => {
    expect(urlDaVaga({ id: "1", tipo: "vaga_normal" })).toBe("/empregabilidade/vagas/1")
    expect(urlDaVaga({ id: "1", tipo: "selecao_evento" })).toBe("/empregabilidade/selecoes/1")
})

it("legenda com a linha do WhatsApp", () => {
    expect(montarLegenda(" Vaga boa. ", "(85) 9 9940-1057")).toBe("Vaga boa.\nEnvie seu currículo pelo WhatsApp: (85) 9 9940-1057")
    expect(montarLegenda("", "(85) 9 9940-1057")).toBe("Envie seu currículo pelo WhatsApp: (85) 9 9940-1057")
    expect(montarLegenda("Vaga boa.", null)).toBe("Vaga boa.")
})

describe("histórico", () => {
    it("rótulos das 8 ações", () => {
        expect(["criar", "ajustar_ia", "limite_ajustes", "enviar_logo", "remover_logo", "gerar_final", "exportar", "excluir"].map(rotuloAcao)).toEqual([
            "Criado", "Ajuste pedido à IA", "Ajuste recusado (limite do flyer)", "Logo enviada", "Logo removida", "Gerado final", "Exportado", "Excluído",
        ])
    })
    it("ajuste: pedido e texto anterior nas duas versões", () => {
        const d = detalheEvento({ acao: "ajustar_ia", detalhe: { pedido: "tire o item", conteudo_anterior: CONTEUDO_191 } })
        expect(d.pedido).toBe("tire o item")
        expect(d.custo).toBeNull()
        expect(d.textoAnterior?.map(b => b.rotulo)).toEqual(["Empresa", "Atividades", "Requisitos", "Legenda do post"])
        expect(d.textoAnterior?.[1].itens).toEqual(CONTEUDO_191.atividades)
        expect(detalheEvento({ acao: "ajustar_ia", detalhe: { conteudo_anterior: CONTEUDO_188 } }).textoAnterior?.map(b => b.rotulo)).toContain("Leve no dia")
    })
    it("limite: pedido e custo somado; exportado: tamanho; sem detalhe não quebra", () => {
        expect(detalheEvento({ acao: "limite_ajustes", detalhe: { pedido: "p", custo_total_usd: 0.1012 } })).toMatchObject({ pedido: "p", custo: "US$ 0,1012", textoAnterior: null })
        expect(detalheEvento({ acao: "exportar", detalhe: { tamanho: "vertical" } }).tamanho).toBe("Status/Stories (1080×1920)")
        expect(detalheEvento({ acao: "criar", detalhe: null })).toEqual({ pedido: null, custo: null, tamanho: null, textoAnterior: null })
    })
})

describe("chamarFlyer", () => {
    afterEach(() => vi.unstubAllGlobals())
    const responder = (r: () => Promise<Response>) => vi.stubGlobal("fetch", vi.fn(r))
    it("devolve o corpo, a mensagem da rota, a reserva ou o aviso de conexão", async () => {
        responder(async () => Response.json({ id: "1" }, { status: 201 }))
        expect(await chamarFlyer("/x", {}, "reserva")).toEqual({ id: "1" })
        responder(async () => Response.json({ error: "Limite de gerações de hoje atingido" }, { status: 429 }))
        await expect(chamarFlyer("/x", {}, "reserva")).rejects.toThrow("Limite de gerações de hoje atingido")
        responder(async () => new Response("<html>", { status: 502 }))
        await expect(chamarFlyer("/x", {}, "reserva")).rejects.toThrow("reserva")
        responder(async () => { throw new TypeError("rede") })
        await expect(chamarFlyer("/x", {}, "reserva")).rejects.toThrow("Sem conexão")
    })
})
