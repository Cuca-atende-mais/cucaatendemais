import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { NextRequest, NextResponse } from "next/server"
import { DEVELOPER_EMAILS } from "@/lib/auth/developers"
import { CONTEUDO_191, EMPRESA_191, NUMERO, UNIDADES, VAGA_191 } from "./fixtures.test-util"

// S-EMP-FLY-05 (AC7): gerar final e exportar, com banco, storage e render simulados. A sessão aplica a RLS do flyer
// (dono da vaga ou Developer) e não lê `vagas` nem `system_config`, como um perfil de outra unidade. A função do banco
// simulada repete as recusas da real (flyer mudou, não é final).

const F_DONO = "11111111-1111-4111-8111-111111111111"
const F_OUTRO = "22222222-2222-4222-8222-222222222222"
const RETRATO = `${F_DONO}/final/retrato.png`
const VERTICAL = `${F_DONO}/final/vertical.png`

type Linha = Record<string, unknown>
let permissao: "ok" | 401 | 403
let recursoPedido: string
let usuario: { id: string; email: string }
let flyers: Linha[]
let vagas: Linha[]
let numero: string | null
let eventos: Linha[]
/** Ordem de renders, uploads, links, funções do banco e exclusões. */
let passos: string[]
let renders: Linha[]
let opcoesUpload: Linha[]
let falhaNoUpload: string | null
let falhaNoLink: boolean
let erroRpc: { code?: string; message: string } | null
let aoRenderizar: () => void
let aoSubir: () => void

function consulta(linhas: Linha[]) {
    const filtros: ((l: Linha) => boolean)[] = []
    const filtrar = () => linhas.filter(l => filtros.every(f => f(l)))
    const q: Linha = {
        select: () => q,
        eq: (c: string, v: unknown) => { filtros.push(l => l[c] === v); return q },
        in: (c: string, v: unknown[]) => { filtros.push(l => v.includes(l[c])); return q },
        // Cópia: uma mudança posterior no "banco" não altera o que a rota já leu.
        maybeSingle: async () => { const l = filtrar()[0]; return { data: l ? { ...l } : null, error: null } },
        then: (resolve: (v: unknown) => unknown) => resolve({ data: filtrar(), error: null }),
    }
    return q
}

const visivel = (f: Linha) => DEVELOPER_EMAILS.includes(usuario.email) || vagas.find(v => v.id === f.vaga_id)?.liberada_por_usuario === usuario.id

vi.mock("@/lib/rbac/exigir-permissao-servidor", () => ({
    exigirPermissao: async (recurso: string) => {
        recursoPedido = recurso
        if (permissao !== "ok") return { ok: false, resposta: NextResponse.json({ error: "x" }, { status: permissao }) }
        return {
            ok: true,
            user: usuario,
            supabase: {
                from: (tabela: string) => consulta(tabela === "empregabilidade_flyers" ? flyers.filter(visivel) : []),
                async rpc(nome: string, a: Linha) {
                    passos.push(`rpc:${nome}`)
                    if (erroRpc) return { data: null, error: erroRpc }
                    const f = flyers.find(l => l.id === a.p_flyer_id && !l.excluido_em && visivel(l))
                    if (!f) return { data: null, error: { code: "P0002", message: "flyer_nao_encontrado" } }
                    if (nome === "emp_flyer_gerar_final") {
                        if (f.atualizado_em !== a.p_atualizado_em) return { data: null, error: { code: "55000", message: "flyer_mudou" } }
                        Object.assign(f, { status: "final", arquivos: a.p_arquivos, dados_vaga: a.p_dados_vaga })
                        eventos.push({ acao: "gerar_final" })
                    } else if (nome === "emp_flyer_registrar_exportacao") {
                        if (f.status !== "final") return { data: null, error: { code: "55000", message: "flyer_nao_final" } }
                        eventos.push({ acao: "exportar", tamanho: a.p_tamanho })
                    } else throw new Error(`função inesperada: ${nome}`)
                    return { data: f, error: null }
                },
            },
        }
    },
}))

vi.mock("@/lib/supabase/admin", () => ({
    createAdminClient: () => ({
        from(tabela: string) {
            if (tabela === "vagas") return consulta(vagas)
            if (tabela === "empresas") return consulta([{ id: "e1", ...EMPRESA_191 }])
            if (tabela === "unidades_cuca") return consulta(UNIDADES)
            if (tabela === "system_config") return consulta(numero ? [{ chave: "empregabilidade_numero_divulgacao", valor: numero }] : [])
            throw new Error(`o admin não pode usar a tabela ${tabela}`)
        },
        storage: {
            from: (bucket: string) => {
                expect(bucket).toBe("empregabilidade-flyers")
                return {
                    download: async (c: string) => { passos.push(`logo:${c}`); return { data: new Blob([new Uint8Array([1, 2])]), error: null } },
                    async upload(c: string, _b: Uint8Array, o: Linha) {
                        passos.push(`subir:${c}`)
                        aoSubir()
                        opcoesUpload.push(o)
                        return c === falhaNoUpload ? { data: null, error: { message: "x" } } : { data: {}, error: null }
                    },
                    async createSignedUrl(c: string, ttl: number, o: { download: string }) {
                        passos.push("link")
                        return falhaNoLink ? { data: null, error: { message: "x" } } : { data: { signedUrl: `https://s/${c}?ttl=${ttl}&nome=${o.download}` }, error: null }
                    },
                    async remove(c: string[]) { passos.push(`apagar:${c.join(",")}`); return { data: [], error: null } },
                }
            },
        },
    }),
}))

// Desenho simulado, com as validações de verdade: copy e número inválidos param no código real, antes de desenhar.
vi.mock("./renderizar", async () => {
    const real = await vi.importActual<typeof import("./renderizar")>("./renderizar")
    const { validarConteudo, versaoDoTipo } = await vi.importActual<typeof import("./conteudo")>("./conteudo")
    return {
        ...real,
        renderizarFlyer: async (e: Parameters<typeof real.renderizarFlyer>[0]) => {
            if (!e.numero || !validarConteudo(e.conteudo, versaoDoTipo(e.vaga.tipo)).ok) return real.renderizarFlyer(e)
            passos.push(`render:${e.tamanho}`)
            renders.push(e as unknown as Linha)
            aoRenderizar()
            return new Uint8Array([1])
        },
    }
})

import { POST as gerarFinal } from "@/app/api/empregabilidade/flyers/[id]/gerar-final/route"
import { GET as exportar } from "@/app/api/empregabilidade/flyers/[id]/exportar/route"

const ctx = (id: string) => ({ params: Promise.resolve({ id }) })
const gerar = (id = F_DONO) => gerarFinal(new NextRequest("http://localhost/api", { method: "POST" }), ctx(id))
const baixar = (tamanho: string | null = "retrato", id = F_DONO) => exportar(new NextRequest(`http://localhost/api${tamanho === null ? "" : `?tamanho=${tamanho}`}`), ctx(id))
const erro = async (r: Response) => (await r.json()).error
const tornarFinal = (f: Linha) => Object.assign(f, { status: "final", arquivos: { retrato: `${f.id}/final/retrato.png`, vertical: `${f.id}/final/vertical.png` } })

beforeEach(() => {
    permissao = "ok"
    usuario = { id: "dono", email: "dono@exemplo.com" }
    vagas = [
        { ...VAGA_191, id: "v1", empresa_id: "e1", liberada_por_usuario: "dono" },
        { ...VAGA_191, id: "v2", numero_vaga: 200, empresa_id: "e1", liberada_por_usuario: "outro" },
    ]
    const f = { status: "rascunho", conteudo: CONTEUDO_191, logo_path: null, arquivos: null, atualizado_em: "2026-12-22T13:00:00.123456+00:00", excluido_em: null }
    flyers = [{ ...f, id: F_DONO, vaga_id: "v1" }, { ...f, id: F_OUTRO, vaga_id: "v2" }]
    numero = NUMERO
    eventos = []
    passos = []
    renders = []
    opcoesUpload = []
    falhaNoUpload = erroRpc = null
    falhaNoLink = false
    aoRenderizar = aoSubir = () => {}
    vi.spyOn(console, "error").mockImplementation(() => {})
})
afterEach(() => vi.restoreAllMocks())

it.each([["gerar final", "epm_flyer_finalizar", () => gerar()], ["exportar", "epm_flyer_exportar", () => baixar()]])(
    "%s: 401 e 403 com a permissão %s, sem fazer nada", async (_n, recurso, chamar) => {
        for (const s of [401, 403] as const) {
            permissao = s
            expect((await chamar()).status).toBe(s)
        }
        expect(recursoPedido).toBe(recurso)
        expect(passos).toEqual([])
    })

describe("POST /flyers/[id]/gerar-final", () => {
    it("dono de outra unidade: 2 renders, 2 uploads e só então a função, com os dados certos da vaga", async () => {
        expect((await gerar()).status).toBe(200)
        expect(passos).toEqual(["render:retrato", "render:vertical", `subir:${RETRATO}`, `subir:${VERTICAL}`, "rpc:emp_flyer_gerar_final"])
        expect(opcoesUpload).toEqual(Array(2).fill({ contentType: "image/png", upsert: true, cacheControl: "0" }))
        for (const r of renders) expect(r).toMatchObject({ numero: NUMERO, vaga: { numero_vaga: 191 }, empresa: EMPRESA_191, conteudo: CONTEUDO_191, logo: null })
        expect(flyers[0]).toMatchObject({
            status: "final",
            arquivos: { retrato: RETRATO, vertical: VERTICAL },
            dados_vaga: { vaga: { numero_vaga: 191, salario: "R$ 2.382,00" }, empresa: EMPRESA_191, unidade: "CUCA PICI" },
        })
        expect(eventos).toEqual([{ acao: "gerar_final" }])
    })
    it("usa a logo do flyer nos dois tamanhos", async () => {
        flyers[0].logo_path = `${F_DONO}/logo/1.png`
        expect((await gerar()).status).toBe(200)
        expect(passos[0]).toBe(`logo:${F_DONO}/logo/1.png`)
        expect(renders.map(r => r.logo)).toEqual([new Uint8Array([1, 2]), new Uint8Array([1, 2])])
    })
    it("copy inválida ou sem número: 422, nada gravado", async () => {
        flyers[0].conteudo = { ...CONTEUDO_191, atividades: [] }
        expect((await gerar()).status).toBe(422)
        flyers[0].conteudo = CONTEUDO_191
        numero = null
        expect((await gerar()).status).toBe(422)
        expect(passos).toEqual([])
        expect(flyers[0].status).toBe("rascunho")
    })
    it("falha no segundo upload: continua rascunho, sem evento", async () => {
        falhaNoUpload = VERTICAL
        const r = await gerar()
        expect(r.status).toBe(500)
        expect(await erro(r)).toContain("Não foi possível gerar o flyer final")
        expect(flyers[0]).toMatchObject({ status: "rascunho", arquivos: null })
        expect(eventos).toEqual([])
        expect(passos).not.toContain("rpc:emp_flyer_gerar_final")
    })
    it("mudou durante o render: 409 sem gravar arquivo, para não cobrir a imagem de outra pessoa", async () => {
        aoRenderizar = () => { flyers[0].atualizado_em = "2026-12-22T13:00:09+00:00" }
        const r = await gerar()
        expect(r.status).toBe(409)
        expect(await erro(r)).toBe("O flyer mudou enquanto era gerado. Clique em Gerar final de novo.")
        expect(passos).toEqual(["render:retrato", "render:vertical"])
        expect(flyers[0].status).toBe("rascunho")
    })
    it("mudou durante o upload, ou imagem mais velha que o texto: a função recusa e vira 409", async () => {
        aoSubir = () => { flyers[0].atualizado_em = "2026-12-22T13:00:09+00:00" }
        expect((await gerar()).status).toBe(409)
        aoSubir = () => {}
        erroRpc = { code: "55000", message: "imagens_desatualizadas" }
        expect((await gerar()).status).toBe(409)
        expect(flyers[0].status).toBe("rascunho")
        expect(eventos).toEqual([])
    })
    it("excluído durante o upload: 404 e os PNGs que subiram são apagados", async () => {
        aoSubir = () => { flyers[0].excluido_em = "x" }
        expect((await gerar()).status).toBe(404)
        expect(passos.at(-1)).toBe(`apagar:${RETRATO},${VERTICAL}`)
    })
    it("404 sem render: de outro dono, excluído ou id inválido", async () => {
        flyers[0].excluido_em = "x"
        for (const id of [F_OUTRO, F_DONO, "x"]) expect((await gerar(id)).status).toBe(404)
        expect(passos).toEqual([])
    })
    it.each(DEVELOPER_EMAILS)("Developer %s gera o de qualquer dono", async email => {
        usuario = { id: "dev", email }
        expect((await gerar(F_OUTRO)).status).toBe(200)
        expect(flyers[1].status).toBe("final")
    })
})

describe("GET /flyers/[id]/exportar", () => {
    it("rascunho: 409, sem link nem evento", async () => {
        const r = await baixar()
        expect(r.status).toBe(409)
        expect(await erro(r)).toBe("Gere o flyer final antes de exportar")
        expect(passos).toEqual([])
    })
    it("final: link de 60 s com o nome certo e um evento com o tamanho", async () => {
        tornarFinal(flyers[0])
        const r = await baixar("retrato")
        expect(r.headers.get("Cache-Control")).toBe("no-store")
        expect((await r.json()).url).toBe(`https://s/${RETRATO}?ttl=60&nome=flyer-191-feed.png`)
        expect((await (await baixar("vertical")).json()).url).toBe(`https://s/${VERTICAL}?ttl=60&nome=flyer-191-status.png`)
        expect(eventos).toEqual([{ acao: "exportar", tamanho: "retrato" }, { acao: "exportar", tamanho: "vertical" }])
    })
    it("registro falhou: não entrega o link; voltou para rascunho no meio: 409", async () => {
        tornarFinal(flyers[0])
        erroRpc = { message: "falha" }
        const r = await baixar()
        expect(r.status).toBe(500)
        expect(JSON.stringify(await r.json())).not.toContain("https://")
        erroRpc = { code: "55000", message: "flyer_nao_final" }
        expect((await baixar()).status).toBe(409)
    })
    it("link falhou: 500 e nenhum download registrado", async () => {
        tornarFinal(flyers[0])
        falhaNoLink = true
        expect((await baixar()).status).toBe(500)
        expect(eventos).toEqual([])
    })
    it("tamanho inválido ou ausente: 400", async () => {
        tornarFinal(flyers[0])
        for (const t of ["quadrado", "", null]) expect((await baixar(t)).status).toBe(400)
        expect(passos).toEqual([])
    })
    it("404 de outro dono, excluído ou id inválido; Developer baixa qualquer um", async () => {
        flyers.forEach(tornarFinal)
        flyers[0].excluido_em = "x"
        for (const id of [F_OUTRO, F_DONO, "x"]) expect((await baixar("retrato", id)).status).toBe(404)
        expect(passos).toEqual([])
        for (const email of DEVELOPER_EMAILS) {
            usuario = { id: "dev", email }
            expect((await baixar("retrato", F_OUTRO)).status).toBe(200)
        }
        expect(eventos).toHaveLength(2)
    })
})
