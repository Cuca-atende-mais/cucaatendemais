import type { SupabaseClient } from "@supabase/supabase-js"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { CONTEUDO_188, CONTEUDO_191, SELECAO_188, VAGA_191 } from "./fixtures.test-util"
import { gerarCopy, parametrosDoModelo, precoDoModelo, validarCopyIa } from "./ia"
import type { ConfigFlyer } from "./leituras-servidor"
import { PROMPT_VERSAO } from "./prompt"

// OpenAI sempre simulada: nenhum teste sai para a rede.
const fetchMock = vi.fn()
const inserts: Record<string, unknown>[] = []
let erroInsert: { message: string } | null = null
const admin = {
    from: (tabela: string) => {
        expect(tabela).toBe("ai_usage_logs")
        return { insert: async (l: Record<string, unknown>) => { inserts.push(l); return { error: erroInsert } } }
    },
} as unknown as SupabaseClient

const PRECOS = { "gpt-6-luna": { in: 0.1, cached_in: 0.01, out: 0.5 }, "gpt-4o": { in: 2.5, cached_in: 1.25, out: 10 } }
const CONFIG: ConfigFlyer = { numero: "5585999401057", limiteDiario: 30, limiteAjustesUsd: 0.1, modelo: "gpt-6-luna", precos: PRECOS }
const CUSTO = (1000 * 0.1 + 500 * 0.01 + 400 * 0.5) / 1_000_000

function resposta(conteudo: unknown, extra: Record<string, unknown> = {}, finish = "stop") {
    return new Response(JSON.stringify({
        id: "chatcmpl-1",
        model: "gpt-6-luna",
        choices: [{ finish_reason: finish, message: { content: typeof conteudo === "string" ? conteudo : JSON.stringify(conteudo) } }],
        usage: { prompt_tokens: 1500, completion_tokens: 400, total_tokens: 1900, prompt_tokens_details: { cached_tokens: 500 } },
        ...extra,
    }), { status: 200 })
}
const corpo = (n: number) => JSON.parse(fetchMock.mock.calls[n][1].body)
const gerar = (p: Partial<Parameters<typeof gerarCopy>[0]> = {}) => gerarCopy({ admin, config: CONFIG, vaga: VAGA_191, nomeEmpresa: "SPE PICI MD", ...p })

beforeEach(() => {
    fetchMock.mockReset()
    inserts.length = 0
    erroInsert = null
    vi.stubGlobal("fetch", fetchMock)
    vi.spyOn(console, "warn").mockImplementation(() => {})
    vi.spyOn(console, "error").mockImplementation(() => {})
})
afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
})

describe("gerarCopy", () => {
    it("sucesso na vaga e na seleção, com os parâmetros do AC6", async () => {
        fetchMock.mockResolvedValueOnce(resposta(CONTEUDO_191)).mockResolvedValueOnce(resposta(CONTEUDO_188))
        expect(await gerar()).toEqual({ ok: true, conteudo: CONTEUDO_191, modelo: "gpt-6-luna", custoUsd: CUSTO })
        expect(await gerar({ vaga: SELECAO_188, nomeEmpresa: "THCC ALIMENTOS" })).toMatchObject({ ok: true, conteudo: CONTEUDO_188 })
        expect(corpo(0)).toMatchObject({ model: "gpt-6-luna", max_completion_tokens: 4000, reasoning_effort: "low", prompt_cache_options: { mode: "explicit" }, response_format: { json_schema: { name: "copy_flyer_vaga" } } })
        expect(corpo(0)).not.toHaveProperty("max_tokens")
        expect(corpo(0)).not.toHaveProperty("temperature")
        expect(corpo(1).response_format.json_schema.name).toBe("copy_flyer_selecao")
        expect(fetchMock.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal)
    })

    it("nome na criação: até 40 caracteres fica o inicial, mesmo se a IA trocar ou passar do limite", async () => {
        fetchMock.mockResolvedValueOnce(resposta({ ...CONTEUDO_191, nome_empresa: "x".repeat(60) }))
        const r = await gerar()
        expect(r).toMatchObject({ ok: true, conteudo: { nome_empresa: "SPE PICI MD" } })
        expect(fetchMock).toHaveBeenCalledTimes(1)
    })

    it("nome na criação acima de 40: aceita a abreviação dentro do limite e recusa a que passa", async () => {
        const nomeEmpresa = "PRAIA DO FUTURO 2 SM EMPREENDIMENTOS IMOBILIARIOS SPE"
        fetchMock.mockResolvedValueOnce(resposta({ ...CONTEUDO_191, nome_empresa: nomeEmpresa })).mockResolvedValueOnce(resposta({ ...CONTEUDO_191, nome_empresa: "PRAIA DO FUTURO 2 SM" }))
        expect(await gerar({ nomeEmpresa })).toMatchObject({ ok: true, conteudo: { nome_empresa: "PRAIA DO FUTURO 2 SM" } })
        expect(fetchMock).toHaveBeenCalledTimes(2)
    })

    it("ajuste: o nome da resposta vale, sem voltar ao inicial", async () => {
        fetchMock.mockResolvedValueOnce(resposta({ ...CONTEUDO_191, nome_empresa: "MD Obras" }))
        const r = await gerar({ ajuste: { copyAtual: CONTEUDO_191, pedido: "troque pelo nome fantasia MD Obras" } })
        expect(r).toMatchObject({ ok: true, conteudo: { nome_empresa: "MD Obras" } })
    })

    it.each([
        ["acima do limite", { requisitos: ["a".repeat(44)] }],
        ["telefone", { atividades: ["Ligar para (85) 99940-1057"] }],
        ["link", { legenda: "Veja em www.exemplo.com" }],
        ["R$", { atividades: ["Receber R$ 200 por dia"] }],
    ])("resposta com %s → uma nova tentativa → erro, com o custo das duas", async (_n, campos) => {
        fetchMock.mockImplementation(async () => resposta({ ...CONTEUDO_191, ...campos }))
        const r = await gerar()
        expect(r.ok).toBe(false)
        expect(r.custoUsd).toBeCloseTo(2 * CUSTO, 12)
        expect(fetchMock).toHaveBeenCalledTimes(2)
        expect(inserts).toHaveLength(2)
    })

    it("a nova tentativa leva a resposta anterior e o item que passou do limite", async () => {
        const longo = "Ensino médio completo e experiência comprovada"
        fetchMock.mockResolvedValueOnce(resposta({ ...CONTEUDO_191, requisitos: [longo] })).mockResolvedValueOnce(resposta(CONTEUDO_191))
        expect((await gerar()).ok).toBe(true)
        const msgs = corpo(1).messages
        expect(msgs.map((m: { role: string }) => m.role)).toEqual(["system", "user", "assistant", "user"])
        expect(msgs[3].content).toContain(`${JSON.stringify(longo)} tem ${longo.length} caracteres (máximo 43)`)
    })

    it.each([
        ["cortada", () => resposta('{"nome', {}, "length")],
        ["JSON quebrado", () => resposta("nada")],
        ["recusa", () => resposta("", { choices: [{ finish_reason: "stop", message: { content: null, refusal: "não" } }] })],
    ])("resposta %s conta como inválida e tenta de novo", async (_n, r) => {
        fetchMock.mockResolvedValueOnce(r()).mockResolvedValueOnce(resposta(CONTEUDO_191))
        expect((await gerar()).ok).toBe(true)
        expect(fetchMock).toHaveBeenCalledTimes(2)
    })

    it("IA fora do ar (HTTP ou rede) falha na hora, sem nova tentativa", async () => {
        fetchMock.mockResolvedValueOnce(new Response("erro", { status: 500 }))
        expect(await gerar()).toMatchObject({ ok: false, custoUsd: 0 })
        fetchMock.mockRejectedValueOnce(new DOMException("tempo", "TimeoutError"))
        expect(await gerar()).toMatchObject({ ok: false, custoUsd: 0 })
        expect(fetchMock).toHaveBeenCalledTimes(2)
        expect(inserts).toHaveLength(0)
    })

    it("chave do modelo vazia → gpt-6-luna, com aviso no servidor", async () => {
        fetchMock.mockResolvedValueOnce(resposta(CONTEUDO_191))
        await gerar({ config: { ...CONFIG, modelo: null } })
        expect(corpo(0).model).toBe("gpt-6-luna")
        expect(console.warn).toHaveBeenCalled()
    })

    it("temperature só vai para modelo que aceita", async () => {
        fetchMock.mockResolvedValueOnce(resposta(CONTEUDO_191))
        await gerar({ config: { ...CONFIG, modelo: "gpt-4o-mini" } })
        expect(corpo(0)).toMatchObject({ model: "gpt-4o-mini", max_completion_tokens: 800, temperature: 0.3 })
        expect(corpo(0)).not.toHaveProperty("reasoning_effort")
        expect(parametrosDoModelo("gpt-4.1-mini")).toHaveProperty("temperature")
        // Modelo desconhecido: só o que todos aceitam, com folga para o raciocínio.
        for (const m of ["gpt-5", "o4-mini", "gpt-6-luna-novo"]) expect(parametrosDoModelo(m)).toEqual({ max_completion_tokens: 4000 })
    })
})

describe("validarCopyIa: dinheiro e data", () => {
    const valida = (campos: Record<string, unknown>) => validarCopyIa({ ...CONTEUDO_191, ...campos }, "vaga", null).ok
    it.each(["Ganhar R$ 2.000", "Ganhar 2.000 reais por mês", "Receber 2 mil reais", "Receber r $ 10"])("recusa %s no tópico e na legenda", t => {
        expect(valida({ atividades: [t] })).toBe(false)
        expect(valida({ legenda: t })).toBe(false)
    })
    it.each(["Comparecer em 15/12/2026", "Comparecer no dia 05/01"])("recusa data no tópico: %s", t => expect(valida({ atividades: [t] })).toBe(false))
    it.each(["Curso NR 10/35 em dia", "Atender clientes 24/7", "Escala 12x36", "Resolver problemas reais", "Atuar em 2 lojas reais"])("aceita %s", t => expect(valida({ atividades: [t] })).toBe(true))
})

describe("consumo (AC8)", () => {
    it("grava os campos obrigatórios, sem as colunas geradas pelo banco", async () => {
        fetchMock.mockResolvedValueOnce(resposta(CONTEUDO_191))
        await gerar()
        expect(inserts).toEqual([{
            feature: "empregabilidade_flyer", agente_tipo: "Empregabilidade", modelo: "gpt-6-luna",
            tokens_prompt: 1500, tokens_completion: 400, tokens_prompt_cached: 500, custo_usd: CUSTO,
            latencia_ms: expect.any(Number), prompt_versao: PROMPT_VERSAO, openai_request_id: "chatcmpl-1",
        }])
    })

    it("cache ausente vira 0; modelo fora da tabela → custo nulo", async () => {
        fetchMock.mockResolvedValueOnce(resposta(CONTEUDO_191, { usage: { prompt_tokens: 10, completion_tokens: 5 } }))
        const r = await gerar({ config: { ...CONFIG, modelo: "gpt-4o-novo" } })
        expect(r).toMatchObject({ ok: true, custoUsd: 0 })
        expect(inserts[0]).toMatchObject({ tokens_prompt_cached: 0, custo_usd: null })
    })

    it("falha ao gravar o consumo não derruba a resposta, mas é logada", async () => {
        erroInsert = { message: "sem espaço" }
        fetchMock.mockResolvedValueOnce(resposta(CONTEUDO_191))
        expect((await gerar()).ok).toBe(true)
        expect(console.error).toHaveBeenCalled()
    })

    it("preço só pela chave exata e completo", () => {
        expect(precoDoModelo("gpt-6-luna", PRECOS)).toEqual(PRECOS["gpt-6-luna"])
        expect(precoDoModelo("gpt-4o-xyz", PRECOS)).toBeNull()
        expect(precoDoModelo("toString", PRECOS)).toBeNull()
        expect(precoDoModelo("m", { m: { in: 1 } })).toBeNull()
        expect(precoDoModelo("m", null)).toBeNull()
    })
})
