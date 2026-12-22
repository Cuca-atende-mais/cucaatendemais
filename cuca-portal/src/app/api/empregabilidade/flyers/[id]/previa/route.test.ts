import { beforeEach, describe, expect, it, vi } from "vitest"
import { NextRequest, NextResponse } from "next/server"
import { CONTEUDO_191, EMPRESA_191, NUMERO, UNIDADES, VAGA_191 } from "@/lib/empregabilidade/flyer/fixtures.test-util"

// S-EMP-FLY-02 (AC14, AC16): permissão, 404/400, leitura do flyer pela sessão e do resto pelo admin.
// O render é simulado aqui (o render real tem teste próprio em renderizar.test.tsx).

const FLYER_ID = "11111111-1111-4111-8111-111111111111"
let estadoPermissao: "ok" | "sem_sessao" | "sem_permissao" = "ok"
let flyersVisiveis: Record<string, unknown>[] = []
const tabelasSessao: string[] = []
const tabelasAdmin: string[] = []
let adminCriado = false
let configAdmin: { chave: string; valor: string }[] = []
const renderChamadas: Record<string, unknown>[] = []
let downloadChamado: string | null = null

function consulta(linhas: () => Record<string, unknown>[]) {
    const filtros: [string, unknown][] = []
    const filtrar = () => linhas().filter(l => filtros.every(([c, v]) => (Array.isArray(v) ? v.includes(l[c]) : l[c] === v)))
    const q: Record<string, unknown> = {
        select: () => q,
        eq: (c: string, v: unknown) => { filtros.push([c, v]); return q },
        in: (c: string, v: unknown[]) => { filtros.push([c, v]); return q },
        maybeSingle: async () => ({ data: filtrar()[0] ?? null, error: null }),
        then: (resolve: (v: unknown) => unknown) => resolve({ data: filtrar(), error: null }),
    }
    return q
}

vi.mock("@/lib/rbac/exigir-permissao-servidor", () => ({
    exigirPermissao: async (recurso: string) => {
        expect(recurso).toBe("epm_flyer_ver")
        if (estadoPermissao === "sem_sessao") return { ok: false, resposta: NextResponse.json({ error: "Não autenticado." }, { status: 401 }) }
        if (estadoPermissao === "sem_permissao") return { ok: false, resposta: NextResponse.json({ error: "Sem permissão para esta ação." }, { status: 403 }) }
        return {
            ok: true,
            user: { id: "usuario-unidade-barra" },
            // Client da sessão de um logado que não é Developer e é de outra unidade: vê o flyer (RLS do
            // flyer), mas não lê `system_config` nem `vagas`.
            supabase: {
                from(tabela: string) {
                    tabelasSessao.push(tabela)
                    if (tabela === "empregabilidade_flyers") return consulta(() => flyersVisiveis)
                    return consulta(() => [])
                },
            },
        }
    },
}))

vi.mock("@/lib/supabase/admin", () => ({
    createAdminClient: () => {
        adminCriado = true
        return {
            from(tabela: string) {
                tabelasAdmin.push(tabela)
                if (tabela === "vagas") return consulta(() => [{ ...VAGA_191, id: "vaga-191", empresa_id: "emp-1" }])
                if (tabela === "empresas") return consulta(() => [{ id: "emp-1", ...EMPRESA_191 }])
                if (tabela === "unidades_cuca") return consulta(() => UNIDADES)
                if (tabela === "system_config") return consulta(() => configAdmin)
                throw new Error(`tabela inesperada no admin: ${tabela}`)
            },
            storage: {
                from: (bucket: string) => ({
                    download: async (caminho: string) => {
                        expect(bucket).toBe("empregabilidade-flyers")
                        downloadChamado = caminho
                        return { data: new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])]), error: null }
                    },
                }),
            },
        }
    },
}))

vi.mock("@/lib/empregabilidade/flyer/renderizar", async () => {
    const real = await vi.importActual<typeof import("@/lib/empregabilidade/flyer/renderizar")>("@/lib/empregabilidade/flyer/renderizar")
    const { formatarTelefoneFlyer } = await vi.importActual<typeof import("@/lib/empregabilidade/flyer/dados-vaga")>("@/lib/empregabilidade/flyer/dados-vaga")
    return {
        ...real,
        renderizarFlyer: async (entrada: Record<string, unknown>) => {
            renderChamadas.push(entrada)
            formatarTelefoneFlyer(entrada.numero as string | null)
            return new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
        },
    }
})

import { GET } from "./route"

function chamar(id = FLYER_ID, tamanho: string | null = "retrato") {
    const url = new URL(`http://localhost/api/empregabilidade/flyers/${id}/previa`)
    if (tamanho !== null) url.searchParams.set("tamanho", tamanho)
    return GET(new NextRequest(url), { params: Promise.resolve({ id }) })
}

beforeEach(() => {
    estadoPermissao = "ok"
    flyersVisiveis = [{ id: FLYER_ID, vaga_id: "vaga-191", conteudo: CONTEUDO_191, logo_path: null, excluido_em: null }]
    tabelasSessao.length = 0
    tabelasAdmin.length = 0
    renderChamadas.length = 0
    adminCriado = false
    downloadChamado = null
    configAdmin = [{ chave: "empregabilidade_numero_divulgacao", valor: NUMERO }]
})

describe("GET /api/empregabilidade/flyers/[id]/previa", () => {
    it("401 sem sessão e 403 sem permissão, sem criar o client admin", async () => {
        estadoPermissao = "sem_sessao"
        expect((await chamar()).status).toBe(401)
        estadoPermissao = "sem_permissao"
        const r = await chamar()
        expect(r.status).toBe(403)
        expect(r.headers.get("Cache-Control")).toBe("no-store")
        expect(adminCriado).toBe(false)
    })

    it("400 com tamanho inválido ou ausente", async () => {
        expect((await chamar(FLYER_ID, "quadrado")).status).toBe(400)
        expect((await chamar(FLYER_ID, null)).status).toBe(400)
        expect(adminCriado).toBe(false)
    })

    it("404 para flyer excluído, inexistente, de vaga de outro dono (RLS) ou id inválido", async () => {
        flyersVisiveis = [{ id: FLYER_ID, vaga_id: "vaga-191", conteudo: CONTEUDO_191, logo_path: null, excluido_em: "2026-12-20T10:00:00Z" }]
        expect((await chamar()).status).toBe(404)
        // Vaga de outro dono: a RLS do flyer não devolve a linha.
        flyersVisiveis = []
        expect((await chamar()).status).toBe(404)
        expect((await chamar("nao-e-uuid")).status).toBe(404)
        expect(adminCriado).toBe(false)
    })

    it("logado não-Developer de outra unidade recebe a prévia com o número certo (AC16)", async () => {
        const r = await chamar(FLYER_ID, "vertical")
        expect(r.status).toBe(200)
        expect(r.headers.get("Content-Type")).toBe("image/png")
        expect(r.headers.get("Cache-Control")).toBe("no-store")
        // A sessão só lê o flyer; vaga, empresa, unidades e configuração vêm do admin.
        expect(tabelasSessao).toEqual(["empregabilidade_flyers"])
        expect(new Set(tabelasAdmin)).toEqual(new Set(["vagas", "empresas", "unidades_cuca", "system_config"]))
        const entrada = renderChamadas[0]
        expect(entrada.numero).toBe(NUMERO)
        expect(entrada.tamanho).toBe("vertical")
        expect(entrada.conteudo).toEqual(CONTEUDO_191)
        expect((entrada.vaga as { titulo: string }).titulo).toBe(VAGA_191.titulo)
        expect(entrada.logo).toBeNull()
    })

    it("com logo: lê do bucket pelo admin e repassa os bytes", async () => {
        flyersVisiveis = [{ id: FLYER_ID, vaga_id: "vaga-191", conteudo: CONTEUDO_191, logo_path: "logos/flyer-1.png", excluido_em: null }]
        expect((await chamar()).status).toBe(200)
        expect(downloadChamado).toBe("logos/flyer-1.png")
        expect(renderChamadas[0].logo).toBeInstanceOf(Uint8Array)
    })

    it("número não configurado → 422 com a mensagem do AC4", async () => {
        configAdmin = []
        const r = await chamar()
        expect(r.status).toBe(422)
        expect((await r.json()).error).toBe("Número do Emprega+ não configurado")
    })
})
