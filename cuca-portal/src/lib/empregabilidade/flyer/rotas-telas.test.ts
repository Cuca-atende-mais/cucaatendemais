import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { NextRequest, NextResponse } from "next/server"
import { DEVELOPER_EMAILS } from "@/lib/auth/developers"
import { CONTEUDO_191, UNIDADES } from "./fixtures.test-util"

// S-EMP-FLY-03 (AC13): lista, abertas, detalhe, logo e exclusão, com banco e storage simulados. A sessão simulada
// aplica a RLS do flyer (dono da vaga ou Developer) e não lê `vagas` nem `system_config`, como um perfil de outra
// unidade sem `empreg_vagas`.

const F_DONO = "11111111-1111-4111-8111-111111111111"
const F_OUTRO = "22222222-2222-4222-8222-222222222222"
const DONO = { id: "dono", email: "dono@exemplo.com" }

type Linha = Record<string, unknown>
let permissao: "ok" | 401 | 403
let usuario: { id: string; email: string }
let vagas: Linha[]
let flyers: Linha[]
let numero: string | null
let erroRpc: { code?: string; message: string } | null
let erroUpload: { message: string } | null
let erroRemover: { message: string } | null
let recursoPedido: string
/** Ordem do que aconteceu: funções do banco e operações do storage. */
let passos: string[]
let subidos: { caminho: string; tipo: string }[]
let bucket: Record<string, string[]>
let maxPorConsulta: number
const tabelasSessao: string[] = []
const tabelasAdmin: string[] = []

function consulta(linhas: Linha[]) {
    const filtros: ((l: Linha) => boolean)[] = []
    const ordens: [string, boolean][] = []
    let faixa: [number, number] | null = null
    const filtrar = () => {
        const r = linhas.filter(l => filtros.every(f => f(l)))
        r.sort((a, b) => {
            for (const [c, asc] of ordens) {
                const [x, y] = [a[c] as string, b[c] as string]
                if (x !== y) return (x < y ? -1 : 1) * (asc ? 1 : -1)
            }
            return 0
        })
        const [de, ate] = faixa ?? [0, Infinity]
        return r.slice(de, Math.min(ate + 1, de + maxPorConsulta))
    }
    const q: Record<string, unknown> = {
        select: () => q,
        eq: (c: string, v: unknown) => { filtros.push(l => l[c] === v); return q },
        is: (c: string, v: unknown) => { filtros.push(l => (l[c] ?? null) === v); return q },
        in: (c: string, v: unknown[]) => { filtros.push(l => v.includes(l[c])); return q },
        order: (c: string, o?: { ascending: boolean }) => { ordens.push([c, o?.ascending ?? true]); return q },
        range: (de: number, ate: number) => { faixa = [de, ate]; return q },
        maybeSingle: async () => ({ data: filtrar()[0] ?? null, error: null }),
        then: (resolve: (v: unknown) => unknown) => resolve({ data: filtrar(), error: null }),
    }
    return q
}

const dev = () => DEVELOPER_EMAILS.includes(usuario.email)
const visivel = (f: Linha) => dev() || vagas.find(v => v.id === f.vaga_id)?.liberada_por_usuario === usuario.id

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
                    return consulta(tabela === "empregabilidade_flyers" ? flyers.filter(visivel) : [])
                },
                async rpc(nome: string, args: Linha) {
                    passos.push(`rpc:${nome}:${args.p_logo_path ?? ""}`)
                    if (erroRpc) return { data: null, error: erroRpc }
                    const alvo = flyers.find(f => f.id === args.p_flyer_id && !f.excluido_em && visivel(f))
                    if (!alvo) return { data: null, error: { code: "P0002", message: "flyer_nao_encontrado" } }
                    return { data: { id: alvo.id }, error: null }
                },
            },
        }
    },
}))

vi.mock("@/lib/supabase/admin", () => ({
    createAdminClient: () => ({
        from(tabela: string) {
            tabelasAdmin.push(tabela)
            if (tabela === "vagas") return consulta(vagas)
            if (tabela === "empresas") return consulta([{ id: "e1", nome: "SPE PICI LTDA", nome_fantasia: null }, { id: "e2", nome: "Y LTDA", nome_fantasia: "Marca Y" }])
            if (tabela === "unidades_cuca") return consulta(UNIDADES)
            if (tabela === "system_config") return consulta(numero ? [{ chave: "empregabilidade_numero_divulgacao", valor: numero }] : [])
            throw new Error(`o admin não pode usar a tabela ${tabela}`)
        },
        storage: {
            from: (b: string) => {
                expect(b).toBe("empregabilidade-flyers")
                return {
                    async upload(caminho: string, _bytes: Uint8Array, o: { contentType: string }) {
                        passos.push(`subir:${caminho}`)
                        if (erroUpload) return { data: null, error: erroUpload }
                        subidos.push({ caminho, tipo: o.contentType })
                        return { data: {}, error: null }
                    },
                    async list(pasta: string) { return { data: (bucket[pasta] ?? []).map(name => ({ name })), error: null } },
                    async remove(caminhos: string[]) { passos.push(`apagar:${caminhos.join(",")}`); return { data: [], error: erroRemover } },
                }
            },
        },
    }),
}))

import { GET as listar } from "@/app/api/empregabilidade/flyers/route"
import { GET as abertas } from "@/app/api/empregabilidade/flyers/vagas-abertas/route"
import { DELETE as excluir, GET as detalhar } from "@/app/api/empregabilidade/flyers/[id]/route"
import { DELETE as removerLogo, POST as enviarLogo } from "@/app/api/empregabilidade/flyers/[id]/logo/route"

const ctx = (id: string) => ({ params: Promise.resolve({ id }) })
const req = (method = "GET", body?: FormData) => new NextRequest("http://localhost/api", { method, body })

function png(largura = 300, altura = 100, total = 64): Uint8Array<ArrayBuffer> {
    const b = new Uint8Array(total)
    b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    new DataView(b.buffer).setUint32(16, largura)
    new DataView(b.buffer).setUint32(20, altura)
    return b
}
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 0, 100, 1, 44, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0])
function enviar(bytes: Uint8Array<ArrayBuffer> | null = png(), nome = "logo.png", id = F_DONO) {
    const f = new FormData()
    if (bytes) f.append("logo", new File([bytes], nome, { type: "image/png" }))
    return enviarLogo(req("POST", f), ctx(id))
}
const erro = async (r: Response) => (await r.json()).error

beforeEach(() => {
    permissao = "ok"
    usuario = DONO
    const v = { unidade_tratamento: null, tipo: "vaga_normal", status: "aberta" }
    vagas = [
        { ...v, id: "v1", numero_vaga: 191, titulo: "Bombeiro", unidade_cuca: "CUCA Pici", empresa_id: "e1", liberada_por_usuario: "dono" },
        { ...v, id: "v2", numero_vaga: 200, titulo: "Garçom", tipo: "selecao_evento", unidade_cuca: "CUCA Barra", empresa_id: "e2", liberada_por_usuario: "outro" },
        { ...v, id: "v3", numero_vaga: 150, titulo: "Fechada", status: "preenchida", unidade_cuca: null, empresa_id: null, liberada_por_usuario: "dono" },
        { ...v, id: "v4", numero_vaga: 140, titulo: "Sem liberador", unidade_cuca: null, empresa_id: null, liberada_por_usuario: null },
    ]
    const f = { status: "rascunho", conteudo: CONTEUDO_191, nome_empresa: "SPE PICI MD", logo_path: null, criado_por_nome: "Ana", atualizado_em: "2026-12-22T13:00:00Z", finalizado_por_nome: null, finalizado_em: null, excluido_em: null }
    flyers = [
        { ...f, id: F_DONO, vaga_id: "v1", criado_em: "2026-12-22T10:00:00Z" },
        { ...f, id: F_OUTRO, vaga_id: "v2", criado_em: "2026-12-22T11:00:00Z" },
        { ...f, id: "f3", vaga_id: "v3", criado_em: "2026-12-22T12:00:00Z" },
        { ...f, id: "f4", vaga_id: "v1", criado_em: "2026-12-22T13:00:00Z", excluido_em: "2026-12-22T14:00:00Z" },
    ]
    numero = "5585999401057"
    erroRpc = erroUpload = erroRemover = null
    passos = []
    subidos = []
    bucket = {}
    maxPorConsulta = 1000
    tabelasSessao.length = tabelasAdmin.length = 0
    vi.spyOn(console, "error").mockImplementation(() => {})
})
afterEach(() => vi.restoreAllMocks())

it.each([
    ["lista", "epm_flyer_ver", () => listar()],
    ["abertas", "epm_flyer_criar", () => abertas()],
    ["detalhe", "epm_flyer_ver", () => detalhar(req(), ctx(F_DONO))],
    ["exclusão", "epm_flyer_excluir", () => excluir(req("DELETE"), ctx(F_DONO))],
    ["envio da logo", "epm_flyer_ajustar", () => enviar()],
    ["remoção da logo", "epm_flyer_ajustar", () => removerLogo(req("DELETE"), ctx(F_DONO))],
])("%s: 401 e 403 com a permissão %s, sem tocar em banco nem storage", async (_n, recurso, chamar) => {
    for (const s of [401, 403] as const) {
        permissao = s
        expect((await chamar()).status).toBe(s)
    }
    expect(recursoPedido).toBe(recurso)
    expect([...passos, ...tabelasSessao, ...tabelasAdmin]).toEqual([])
})

describe("GET /flyers", () => {
    it("dono: só os das vagas que liberou, sem excluídos, mais novos primeiro, inclusive de vaga fechada (P3)", async () => {
        const r = await listar()
        expect(r.headers.get("Cache-Control")).toBe("no-store")
        const lista = (await r.json()).flyers
        expect(lista.map((f: Linha) => f.id)).toEqual(["f3", F_DONO])
        expect(lista[1]).toMatchObject({ nome_empresa: "SPE PICI MD", vaga: { id: "v1", numero_vaga: 191, titulo: "Bombeiro", tipo: "vaga_normal", status: "aberta" } })
        expect(Object.keys(lista[1].vaga)).toHaveLength(5)
        expect(tabelasSessao).toEqual(["empregabilidade_flyers"])
    })
    it.each(DEVELOPER_EMAILS)("Developer %s vê todos", async email => {
        usuario = { id: "dev", email }
        expect((await (await listar()).json()).flyers).toHaveLength(3)
    })
    it("passa do corte de 1.000 linhas", async () => {
        const modelo = flyers[0]
        flyers = Array.from({ length: 2300 }, (_, i) => ({ ...modelo, id: `x${String(i).padStart(4, "0")}` }))
        const ids = (await (await listar()).json()).flyers.map((f: Linha) => f.id)
        expect(new Set(ids).size).toBe(2300)
    })
})

describe("GET /flyers/vagas-abertas", () => {
    it("dono: só as abertas que liberou, com empresa e unidade, sem a linha crua", async () => {
        expect((await (await abertas()).json()).vagas).toEqual([
            { id: "v1", numero_vaga: 191, titulo: "Bombeiro", tipo: "vaga_normal", empresa: "SPE PICI LTDA", unidade: "CUCA PICI" },
        ])
        expect(tabelasSessao).toEqual([])
    })
    it.each(DEVELOPER_EMAILS)("Developer %s vê todas as abertas, inclusive sem liberador", async email => {
        usuario = { id: "dev", email }
        const { vagas: r } = await (await abertas()).json()
        expect(r.map((v: Linha) => v.id)).toEqual(["v2", "v1", "v4"])
        expect(r[0].empresa).toBe("Marca Y")
    })
})

describe("GET /flyers/[id]", () => {
    it("dono: flyer, vaga e número formatado, sem o caminho da logo", async () => {
        flyers[0].logo_path = `${F_DONO}/logo/1.png`
        const d = await (await detalhar(req(), ctx(F_DONO))).json()
        expect(d).toMatchObject({ id: F_DONO, status: "rascunho", tem_logo: true, numero: "(85) 9 9940-1057", vaga: { numero_vaga: 191 }, conteudo: CONTEUDO_191 })
        expect(JSON.stringify(d)).not.toContain("/logo/")
    })
    it("sem número configurado a página abre do mesmo jeito", async () => {
        numero = null
        const r = await detalhar(req(), ctx(F_DONO))
        expect(r.status).toBe(200)
        expect((await r.json()).numero).toBeNull()
    })
    it("404: de outro dono, excluído, inexistente ou id inválido; Developer abre o de outro", async () => {
        flyers[0].excluido_em = "x"
        for (const id of [F_OUTRO, F_DONO, F_DONO.replace(/1/g, "9"), "x"]) expect((await detalhar(req(), ctx(id))).status).toBe(404)
        expect(tabelasAdmin).toEqual([])
        usuario = { id: "dev", email: DEVELOPER_EMAILS[0] }
        expect((await detalhar(req(), ctx(F_OUTRO))).status).toBe(200)
    })
})

describe("POST /flyers/[id]/logo", () => {
    it("sobe, chama a função e só depois apaga a anterior", async () => {
        flyers[0].logo_path = `${F_DONO}/logo/1.jpg`
        expect((await enviar()).status).toBe(200)
        const novo = subidos[0]
        expect(novo.caminho).toMatch(new RegExp(`^${F_DONO}/logo/[0-9]+\\.png$`))
        expect(novo.tipo).toBe("image/png")
        expect(passos).toEqual([`subir:${novo.caminho}`, `rpc:emp_flyer_definir_logo:${novo.caminho}`, `apagar:${F_DONO}/logo/1.jpg`])
    })
    it("vale o conteúdo, não a extensão nem o tipo declarado", async () => {
        expect((await enviar(JPEG, "logo.png")).status).toBe(200)
        expect(subidos[0]).toMatchObject({ caminho: expect.stringMatching(/\.jpg$/), tipo: "image/jpeg" })
        const r = await enviar(new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'></svg>"), "logo.png")
        expect(r.status).toBe(400)
        expect(await erro(r)).toBe("Envie a logo em PNG ou JPG.")
    })
    it("recusa acima de 2 MB, sem arquivo, vazio, sem dimensão e grande demais em pixels; aceita 2 MB exatos", async () => {
        const casos = [png(300, 100, 2 * 1024 * 1024 + 1), png(300, 100, 3 * 1024 * 1024), null, new Uint8Array(0), png(0, 100), png(20000, 20000)]
        for (const c of casos) expect((await enviar(c)).status).toBe(400)
        expect(passos).toEqual([])
        expect((await enviar(png(300, 100, 2 * 1024 * 1024))).status).toBe(200)
    })
    it("função falhou: apaga o arquivo novo e mantém a logo anterior", async () => {
        flyers[0].logo_path = `${F_DONO}/logo/1.png`
        erroRpc = { code: "P0002", message: "flyer_nao_encontrado" }
        expect((await enviar()).status).toBe(404)
        expect(passos[2]).toBe(`apagar:${subidos[0].caminho}`)
        expect(passos).toHaveLength(3)
        erroRpc = { code: "XX000", message: "falha" }
        expect((await enviar()).status).toBe(500)
    })
    it("upload falhou: não chama a função", async () => {
        erroUpload = { message: "x" }
        expect((await enviar()).status).toBe(500)
        expect(passos.filter(p => p.startsWith("rpc"))).toEqual([])
    })
    it("falha ao apagar a anterior não desfaz a troca, e fica no log", async () => {
        flyers[0].logo_path = `${F_DONO}/logo/1.png`
        erroRemover = { message: "x" }
        expect((await enviar()).status).toBe(200)
        expect(console.error).toHaveBeenCalled()
    })
    it("flyer de outro dono, excluído ou id inválido → 404 sem subir nada", async () => {
        flyers[0].excluido_em = "x"
        for (const id of [F_OUTRO, F_DONO, "x"]) expect((await enviar(png(), "l.png", id)).status).toBe(404)
        expect(passos).toEqual([])
    })
})

describe("DELETE /flyers/[id]/logo", () => {
    it("chama a função com nulo e depois apaga o arquivo", async () => {
        flyers[0].logo_path = `${F_DONO}/logo/1.png`
        expect((await removerLogo(req("DELETE"), ctx(F_DONO))).status).toBe(200)
        expect(passos).toEqual(["rpc:emp_flyer_definir_logo:", `apagar:${F_DONO}/logo/1.png`])
    })
    it("sem logo não grava nada; função falhou não apaga; de outro dono → 404", async () => {
        expect((await removerLogo(req("DELETE"), ctx(F_DONO))).status).toBe(200)
        expect((await removerLogo(req("DELETE"), ctx(F_OUTRO))).status).toBe(404)
        expect(passos).toEqual([])
        flyers[0].logo_path = `${F_DONO}/logo/1.png`
        erroRpc = { message: "falha" }
        expect((await removerLogo(req("DELETE"), ctx(F_DONO))).status).toBe(500)
        expect(passos).toHaveLength(1)
    })
})

describe("DELETE /flyers/[id]", () => {
    beforeEach(() => { bucket = { [`${F_DONO}/logo`]: ["1.png"], [`${F_DONO}/final`]: ["retrato.png", "vertical.png"] } })
    it("grava a exclusão antes e depois apaga logo e finais", async () => {
        expect((await excluir(req("DELETE"), ctx(F_DONO))).status).toBe(200)
        expect(passos).toEqual(["rpc:emp_flyer_excluir:", `apagar:${F_DONO}/logo/1.png`, `apagar:${F_DONO}/final/retrato.png,${F_DONO}/final/vertical.png`])
    })
    it("falha ao apagar arquivos não desfaz a exclusão, e as duas pastas são tentadas", async () => {
        erroRemover = { message: "x" }
        expect((await excluir(req("DELETE"), ctx(F_DONO))).status).toBe(200)
        expect(passos).toHaveLength(3)
        expect(console.error).toHaveBeenCalledTimes(2)
    })
    it("de outro dono → 404 e nenhum arquivo apagado; Developer exclui", async () => {
        expect((await excluir(req("DELETE"), ctx(F_OUTRO))).status).toBe(404)
        expect((await excluir(req("DELETE"), ctx("x"))).status).toBe(404)
        expect(passos.filter(p => p.startsWith("apagar"))).toEqual([])
        usuario = { id: "dev", email: DEVELOPER_EMAILS[1] }
        expect((await excluir(req("DELETE"), ctx(F_OUTRO))).status).toBe(200)
    })
})
