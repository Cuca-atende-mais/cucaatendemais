import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { NextRequest, NextResponse } from "next/server"
import { DEVELOPER_EMAILS } from "@/lib/auth/developers"
import { CONTEUDO_188, CONTEUDO_191, EMPRESA_191, SELECAO_188, VAGA_191 } from "./fixtures.test-util"

// S-EMP-FLY-04 (AC11): rotas de criação e de ajuste, com a OpenAI e o banco simulados. A sessão simulada não lê
// `system_config` nem `vagas`, como a de qualquer perfil que não é Developer.

const VAGA_ID = "22222222-2222-4222-8222-222222222222"
const FLYER_ID = "11111111-1111-4111-8111-111111111111"
// Razão social da empresa simulada sem "LTDA": tem exatamente 40 caracteres, então a rota mantém inteira.
const NOME_INICIAL = "SPE PICI MD EMPREENDIMENTOS IMOBILIARIOS"
const DONO = { id: "dono", email: "dono@exemplo.com" }

let permissao: "ok" | 401 | 403
let usuario: { id: string; email: string }
let vagaBanco: Record<string, unknown> | null
let flyers: Record<string, unknown>[]
let config: Record<string, string>
let usosHoje: { data: unknown; error: { message: string } | null }
let retornoRpc: Record<string, { data?: unknown; error?: { code?: string; message: string } | null }>
let recursoPedido: string
let consumoGravado: number
const rpcs: { nome: string; args: Record<string, unknown> }[] = []
const tabelasSessao: string[] = []
const fetchMock = vi.fn()

function consulta(linhas: Record<string, unknown>[]) {
    const filtros: ((l: Record<string, unknown>) => boolean)[] = []
    const filtrar = () => linhas.filter(l => filtros.every(f => f(l)))
    const q: Record<string, unknown> = {
        select: () => q,
        eq: (c: string, v: unknown) => { filtros.push(l => l[c] === v); return q },
        in: (c: string, v: unknown[]) => { filtros.push(l => v.includes(l[c])); return q },
        maybeSingle: async () => ({ data: filtrar()[0] ?? null, error: null }),
        then: (resolve: (v: unknown) => unknown) => resolve({ data: filtrar(), error: null }),
    }
    return q
}

vi.mock("@/lib/rbac/exigir-permissao-servidor", () => ({
    exigirPermissao: async (recurso: string) => {
        recursoPedido = recurso
        if (permissao !== "ok") return { ok: false, resposta: NextResponse.json({ error: "x" }, { status: permissao }) }
        return {
            ok: true,
            user: usuario,
            supabase: {
                from(tabela: string) {
                    tabelasSessao.push(tabela)
                    return consulta(tabela === "empregabilidade_flyers" ? flyers : [])
                },
                async rpc(nome: string, args: Record<string, unknown> = {}) {
                    rpcs.push({ nome, args })
                    if (nome === "emp_flyer_ia_usos_hoje") return usosHoje
                    return { data: null, error: null, ...retornoRpc[nome] }
                },
            },
        }
    },
}))

vi.mock("@/lib/supabase/admin", () => ({
    createAdminClient: () => ({
        from(tabela: string) {
            if (tabela === "vagas") return consulta(vagaBanco ? [vagaBanco] : [])
            if (tabela === "empresas") return consulta([{ id: "emp-1", ...EMPRESA_191 }])
            if (tabela === "system_config") return consulta(Object.entries(config).map(([chave, valor]) => ({ chave, valor })))
            if (tabela === "ai_usage_logs") return { insert: async () => { consumoGravado++; return { error: null } } }
            throw new Error(`o admin não pode usar a tabela ${tabela}`)
        },
    }),
}))

import { POST as criar } from "@/app/api/empregabilidade/flyers/route"
import { POST as ajustar } from "@/app/api/empregabilidade/flyers/[id]/ajustar/route"

const CUSTO = (1500 * 0.1 + 400 * 0.5) / 1_000_000
function iaResponde(conteudo: unknown) {
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({
        id: "c1", model: "gpt-6-luna",
        choices: [{ finish_reason: "stop", message: { content: JSON.stringify(conteudo) } }],
        usage: { prompt_tokens: 1500, completion_tokens: 400 },
    }), { status: 200 }))
}
const req = (corpo: unknown) => new NextRequest("http://localhost/api", { method: "POST", body: typeof corpo === "string" ? corpo : JSON.stringify(corpo) })
const chamarCriar = (corpo: unknown = { vaga_id: VAGA_ID }) => criar(req(corpo))
const chamarAjustar = (corpo: unknown = { pedido: "tire o último tópico" }, id = FLYER_ID) => ajustar(req(corpo), { params: Promise.resolve({ id }) })
const chamadas = (nome: string) => rpcs.filter(r => r.nome === nome).map(r => r.args)
const erro = async (r: Response) => (await r.json()).error

beforeEach(() => {
    permissao = "ok"
    usuario = DONO
    vagaBanco = { ...VAGA_191, id: VAGA_ID, empresa_id: "emp-1", liberada_por_usuario: DONO.id }
    flyers = [{ id: FLYER_ID, vaga_id: VAGA_ID, conteudo: CONTEUDO_191, custo_ajustes_usd: 0.01, excluido_em: null }]
    config = {
        empregabilidade_flyer_modelo: "gpt-6-luna",
        empregabilidade_flyer_ia_limite_diario: "30",
        empregabilidade_flyer_limite_ajustes_usd: "0.10",
        openai_precos_usd_por_milhao: '{"gpt-6-luna":{"in":0.1,"cached_in":0.01,"out":0.5}}',
    }
    usosHoje = { data: 0, error: null }
    retornoRpc = { emp_flyer_criar: { data: { id: FLYER_ID } }, emp_flyer_ajustar: { data: { limite_atingido: false } } }
    rpcs.length = 0
    tabelasSessao.length = 0
    consumoGravado = 0
    fetchMock.mockReset()
    iaResponde(CONTEUDO_191)
    vi.stubGlobal("fetch", fetchMock)
    vi.spyOn(console, "warn").mockImplementation(() => {})
    vi.spyOn(console, "error").mockImplementation(() => {})
})
afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
})

describe("POST /api/empregabilidade/flyers", () => {
    it("401 e 403 de permissão", async () => {
        permissao = 401
        expect((await chamarCriar()).status).toBe(401)
        permissao = 403
        expect((await chamarCriar()).status).toBe(403)
        expect(recursoPedido).toBe("epm_flyer_criar")
        expect(fetchMock).not.toHaveBeenCalled()
    })

    it("400 para corpo inválido e 404 para vaga inexistente", async () => {
        for (const c of ["{", {}, { vaga_id: "x" }]) expect((await chamarCriar(c)).status).toBe(400)
        vagaBanco = null
        expect((await chamarCriar()).status).toBe(404)
        expect(fetchMock).not.toHaveBeenCalled()
    })

    it("quem não liberou a vaga → 403 sem chamar a OpenAI (inclusive vaga sem liberador)", async () => {
        for (const liberador of ["outro", null]) {
            vagaBanco!.liberada_por_usuario = liberador
            const r = await chamarCriar()
            expect(r.status).toBe(403)
            expect(await erro(r)).toBe("Só quem liberou esta vaga pode criar o flyer")
        }
        expect(fetchMock).not.toHaveBeenCalled()
    })

    it("vaga fechada → 409 sem chamar a OpenAI", async () => {
        vagaBanco!.status = "fechada"
        const r = await chamarCriar()
        expect(r.status).toBe(409)
        expect(await erro(r)).toBe("Esta vaga ou seleção não está aberta")
        expect(fetchMock).not.toHaveBeenCalled()
    })

    it("dono que não é Developer cria o flyer da vaga, gravando pela sessão", async () => {
        const r = await chamarCriar()
        expect(r.status).toBe(201)
        expect(await r.json()).toEqual({ id: FLYER_ID })
        expect(chamadas("emp_flyer_criar")).toEqual([{ p_vaga_id: VAGA_ID, p_conteudo: { ...CONTEUDO_191, nome_empresa: NOME_INICIAL }, p_detalhe: { modelo: "gpt-6-luna", prompt_versao: "flyer-v1" } }])
        expect(consumoGravado).toBe(1)
        // Vaga e configuração vieram do admin: a sessão não consegue lê-las.
        expect(tabelasSessao).toEqual([])
    })

    it("cria o flyer da seleção", async () => {
        vagaBanco = { ...SELECAO_188, id: VAGA_ID, empresa_id: "emp-1", liberada_por_usuario: DONO.id }
        iaResponde(CONTEUDO_188)
        expect((await chamarCriar()).status).toBe(201)
        expect(chamadas("emp_flyer_criar")[0].p_conteudo).toEqual({ ...CONTEUDO_188, nome_empresa: NOME_INICIAL })
    })

    it("falha da IA → 502 e nada é criado", async () => {
        fetchMock.mockImplementation(async () => new Response("x", { status: 500 }))
        const r = await chamarCriar()
        expect(r.status).toBe(502)
        expect(await erro(r)).toBe("Não foi possível gerar o flyer agora. Tente de novo em instantes.")
        expect(chamadas("emp_flyer_criar")).toEqual([])
    })

    it("limite diário: usos = limite → 429; abaixo passa; chave ausente usa 30", async () => {
        usosHoje.data = 30
        const r = await chamarCriar()
        expect(r.status).toBe(429)
        expect(await erro(r)).toBe("Limite de gerações de hoje atingido")
        delete config.empregabilidade_flyer_ia_limite_diario
        expect((await chamarCriar()).status).toBe(429)
        expect(fetchMock).not.toHaveBeenCalled()
        usosHoje.data = 29
        expect((await chamarCriar()).status).toBe(201)
    })

    it("falha ao ler os usos do dia → 500 sem chamar a OpenAI", async () => {
        usosHoje = { data: null, error: { message: "x" } }
        expect((await chamarCriar()).status).toBe(500)
        expect(fetchMock).not.toHaveBeenCalled()
    })

    it.each(DEVELOPER_EMAILS)("Developer %s cria em vaga de qualquer um, sem limite diário", async email => {
        usuario = { id: "dev", email }
        usosHoje.data = 999
        expect((await chamarCriar()).status).toBe(201)
    })

    it("vaga que fechou durante a geração → 409 pela função", async () => {
        retornoRpc.emp_flyer_criar = { error: { code: "55000", message: "vaga_nao_aberta" } }
        expect((await chamarCriar()).status).toBe(409)
    })
})

describe("POST /api/empregabilidade/flyers/[id]/ajustar", () => {
    it("401 e 403 de permissão", async () => {
        permissao = 401
        expect((await chamarAjustar()).status).toBe(401)
        permissao = 403
        expect((await chamarAjustar()).status).toBe(403)
        expect(recursoPedido).toBe("epm_flyer_ajustar")
    })

    it("pedido vazio, ausente ou acima de 300 caracteres → 400", async () => {
        for (const c of ["{", {}, { pedido: "   " }, { pedido: 5 }, { pedido: "a".repeat(301) }]) expect((await chamarAjustar(c)).status).toBe(400)
        expect(fetchMock).not.toHaveBeenCalled()
        expect((await chamarAjustar({ pedido: "a".repeat(300) })).status).toBe(200)
    })

    it("404 para flyer excluído, de vaga de outro (RLS não devolve) ou id inválido, sem chamar a OpenAI", async () => {
        flyers[0].excluido_em = "2026-12-20T10:00:00Z"
        expect((await chamarAjustar()).status).toBe(404)
        flyers = []
        expect((await chamarAjustar()).status).toBe(404)
        expect((await chamarAjustar(undefined, "x")).status).toBe(404)
        expect(fetchMock).not.toHaveBeenCalled()
    })

    it("sucesso: grava pedido e custo pela sessão e devolve a copy nova", async () => {
        const nova = { ...CONTEUDO_191, atividades: CONTEUDO_191.atividades.slice(0, 3) }
        iaResponde(nova)
        const r = await chamarAjustar()
        expect(r.status).toBe(200)
        expect(await r.json()).toEqual({ conteudo: nova })
        expect(chamadas("emp_flyer_ajustar")).toEqual([{ p_flyer_id: FLYER_ID, p_conteudo: nova, p_pedido: "tire o último tópico", p_custo_usd: CUSTO }])
        expect(tabelasSessao).toEqual(["empregabilidade_flyers"])
    })

    it("limite diário atingido → 429", async () => {
        usosHoje.data = 30
        expect((await chamarAjustar()).status).toBe(429)
        expect(fetchMock).not.toHaveBeenCalled()
    })

    it("flyer no teto → 409 sem chamar a OpenAI; chave ausente usa 0,10", async () => {
        flyers[0].custo_ajustes_usd = 0.1
        const r = await chamarAjustar()
        expect(r.status).toBe(409)
        expect(await erro(r)).toBe("O limite de ajustes deste flyer foi atingido. O texto anterior foi mantido.")
        delete config.empregabilidade_flyer_limite_ajustes_usd
        expect((await chamarAjustar()).status).toBe(409)
        expect(fetchMock).not.toHaveBeenCalled()
        flyers[0].custo_ajustes_usd = 0.01
        expect((await chamarAjustar()).status).toBe(200)
    })

    it("ajuste que passa do teto na gravação → 409 e a copy nova não é devolvida", async () => {
        retornoRpc.emp_flyer_ajustar = { data: { limite_atingido: true } }
        const r = await chamarAjustar()
        expect(r.status).toBe(409)
        expect(await r.json()).toEqual({ error: "O limite de ajustes deste flyer foi atingido. O texto anterior foi mantido." })
    })

    it("resposta inválida duas vezes → 502, custo das duas chamadas somado e flyer sem mudança", async () => {
        iaResponde({ ...CONTEUDO_191, atividades: ["Receber R$ 200"] })
        expect((await chamarAjustar()).status).toBe(502)
        expect(chamadas("emp_flyer_ajustar")).toEqual([])
        const [soma] = chamadas("emp_flyer_somar_custo_ajuste")
        expect(soma.p_flyer_id).toBe(FLYER_ID)
        expect(soma.p_custo_usd).toBeCloseTo(2 * CUSTO, 12)
    })

    it("falha ao gravar o ajuste → 500 com o custo somado mesmo assim", async () => {
        retornoRpc.emp_flyer_ajustar = { error: { code: "XX000", message: "falha" } }
        expect((await chamarAjustar()).status).toBe(500)
        expect(chamadas("emp_flyer_somar_custo_ajuste")).toEqual([{ p_flyer_id: FLYER_ID, p_custo_usd: CUSTO }])
    })

    it("modelo sem preço → 503, alerta chamado e OpenAI não chamada", async () => {
        config.empregabilidade_flyer_modelo = "modelo-novo"
        const r = await chamarAjustar()
        expect(r.status).toBe(503)
        expect(await erro(r)).toBe("Ajuste indisponível no momento. O Developer foi avisado.")
        expect(chamadas("emp_flyer_alertar_modelo_sem_preco")).toEqual([{ p_flyer_id: FLYER_ID }])
        expect(fetchMock).not.toHaveBeenCalled()
    })

    it.each(DEVELOPER_EMAILS)("Developer %s ajusta acima do teto e do limite diário", async email => {
        usuario = { id: "dev", email }
        usosHoje.data = 999
        flyers[0].custo_ajustes_usd = 5
        expect((await chamarAjustar()).status).toBe(200)
    })
})
