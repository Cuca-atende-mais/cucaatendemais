import { readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { ACAO_UNICA } from "./catalogo-programacao-mensal"
import { casaPorLike } from "./casa-por-like"
import { EPM_EDICAO_COMPLETA, EPM_FEEDBACK, EPM_FLYER, EPM_RELATORIO, EPM_SITUACAO_VAGAS, GRUPOS_EMPREGABILIDADE_GESTAO, MODULOS_EMPREGABILIDADE_GESTAO } from "./catalogo-empregabilidade-gestao"

// has_permission casa `sys_permissions.module LIKE recurso || '%'`: um id novo que comece com um recurso
// já checado concederia esse recurso por engano. Varre o código e as migrations atrás dos recursos checados.
function arquivos(dir: string): string[] {
    return readdirSync(dir).flatMap(nome => {
        const caminho = join(dir, nome)
        if (nome === "node_modules" || nome.startsWith(".")) return []
        return statSync(caminho).isDirectory() ? arquivos(caminho) : [caminho]
    })
}

function recursosChecados(): Set<string> {
    const raiz = join(__dirname, "..", "..", "..")
    const fontes = [...arquivos(join(raiz, "src")), ...arquivos(join(raiz, "supabase", "migrations"))]
        .filter(f => /\.(ts|tsx|sql)$/.test(f) && !f.endsWith(".test.ts"))
    const recursos = new Set<string>()
    const padroes = [/has_permission\(\s*['"]([a-z_]+)['"]/g, /p_recurso:\s*['"]([a-z_]+)['"]/g, /hasPermission\(\s*['"]([a-z_]+)['"]/g, /recurso:\s*['"]([a-z_]+)['"]/g]
    for (const f of fontes) {
        const texto = readFileSync(f, "utf8")
        for (const re of padroes) for (const m of texto.matchAll(re)) recursos.add(m[1])
    }
    return recursos
}

describe("catálogo Emprega+ (EMP-GES)", () => {
    it("GES-01 a GES-09: permissões de ação única, em grupos próprios", () => {
        expect(MODULOS_EMPREGABILIDADE_GESTAO).toEqual([...Object.values(EPM_FEEDBACK), ...Object.values(EPM_RELATORIO), ...Object.values(EPM_SITUACAO_VAGAS), ...Object.values(EPM_EDICAO_COMPLETA), ...Object.values(EPM_FLYER)])
        for (const grupo of GRUPOS_EMPREGABILIDADE_GESTAO) {
            for (const m of grupo.modules) expect(m.acoes).toEqual(ACAO_UNICA)
        }
    })

    it("nenhum id novo é prefixo de outro id do catálogo", () => {
        for (const a of MODULOS_EMPREGABILIDADE_GESTAO) {
            for (const b of MODULOS_EMPREGABILIDADE_GESTAO) {
                if (a !== b) expect(b.startsWith(a)).toBe(false)
            }
        }
    })

    it("nenhum id novo começa com um recurso checado hoje por has_permission (fora os próprios ids)", () => {
        const proprios = new Set(MODULOS_EMPREGABILIDADE_GESTAO)
        const checados = [...recursosChecados()].filter(r => !proprios.has(r))
        expect(checados.length).toBeGreaterThan(10)
        for (const id of MODULOS_EMPREGABILIDADE_GESTAO) {
            const colisoes = checados.filter(r => id.startsWith(r))
            expect(colisoes, `${id} colide com ${colisoes.join(", ")}`).toEqual([])
        }
    })

    it("GES-09: os ids novos não casam por LIKE com nenhum recurso checado, nem o contrário", () => {
        const novos: string[] = Object.values(EPM_SITUACAO_VAGAS)
        const outros = [...new Set([...recursosChecados(), ...MODULOS_EMPREGABILIDADE_GESTAO])].filter(r => !novos.includes(r))
        for (const id of novos) {
            for (const r of outros) {
                expect(casaPorLike(id, r), `${id} seria concedido por ${r}`).toBe(false)
                expect(casaPorLike(r, id), `${r} seria concedido por ${id}`).toBe(false)
            }
        }
    })

    it("edição completa: os ids novos não casam por LIKE com nenhum recurso checado, nem o contrário", () => {
        const novos: string[] = Object.values(EPM_EDICAO_COMPLETA)
        const outros = [...new Set([...recursosChecados(), ...MODULOS_EMPREGABILIDADE_GESTAO])].filter(r => !novos.includes(r))
        for (const id of novos) {
            for (const r of outros) {
                expect(casaPorLike(id, r), `${id} seria concedido por ${r}`).toBe(false)
                expect(casaPorLike(r, id), `${r} seria concedido por ${id}`).toBe(false)
            }
        }
    })

    it("FLY-01 (AC7): os 7 ids de flyer não casam por LIKE com nenhum recurso checado, nem o contrário", () => {
        const novos: string[] = Object.values(EPM_FLYER)
        expect(novos).toHaveLength(7)
        const outros = [...new Set([...recursosChecados(), ...MODULOS_EMPREGABILIDADE_GESTAO])].filter(r => !novos.includes(r))
        expect(outros).toEqual(expect.arrayContaining(["empreg_vagas", "epm_feedback_ver", "epm_vagas_abertas_ver"]))
        for (const id of novos) {
            for (const r of outros) {
                expect(casaPorLike(id, r), `${id} seria concedido por ${r}`).toBe(false)
                expect(casaPorLike(r, id), `${r} seria concedido por ${id}`).toBe(false)
            }
            for (const outro of novos) {
                if (outro !== id) expect(casaPorLike(id, outro), `${id} seria concedido por ${outro}`).toBe(false)
            }
        }
    })

    it("FLY-01 (AC6/AC10): grupo Flyers no catálogo e no agregado da tela de Perfis", () => {
        const grupo = GRUPOS_EMPREGABILIDADE_GESTAO.find(g => g.category === "Empregabilidade — Flyers")
        expect(grupo?.modules.map(m => m.id)).toEqual(Object.values(EPM_FLYER))
        const perfis = readFileSync(join(__dirname, "..", "..", "app", "(dashboard)", "configuracoes", "perfis", "page.tsx"), "utf8")
        expect(perfis).toMatch(/import\s*\{[^}]*\bGRUPOS_EMPREGABILIDADE_GESTAO\b[^}]*\}\s*from\s*["']@\/lib\/rbac\/catalogo-empregabilidade-gestao["']/)
        expect(perfis).toContain("...GRUPOS_EMPREGABILIDADE_GESTAO")
    })
})
