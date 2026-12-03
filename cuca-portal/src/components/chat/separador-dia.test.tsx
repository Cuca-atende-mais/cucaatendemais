// S-ATD-01 (AC12) — teste de componente sem navegador (react-dom/server, ambiente node).
// O ambiente não calcula layout nem rolagem: aqui se confere o rótulo, a posição dele no bloco e
// as classes que fazem o rótulo ficar preso no topo e acima dos balões. O efeito ao rolar é
// conferência visual.
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { renderToStaticMarkup } from "react-dom/server"
import { BlocoDiaConversa, SeparadorDia } from "./separador-dia"

describe("SeparadorDia — rótulo preso no topo", () => {
    it("mostra o rótulo e se anuncia como separador", () => {
        const html = renderToStaticMarkup(<SeparadorDia rotulo="Ontem" />)
        expect(html).toContain(">Ontem<")
        expect(html).toContain('role="separator"')
        expect(html).toContain('aria-label="Ontem"')
    })

    it("é sticky no topo, acima dos balões, e o rótulo tem fundo opaco", () => {
        const html = renderToStaticMarkup(<SeparadorDia rotulo="Hoje" />)
        const externo = (/class="([^"]*)"/.exec(html)?.[1] ?? "").split(" ")
        expect(externo).toEqual(expect.arrayContaining(["sticky", "top-0", "z-20"]))
        const pilula = (/<span class="([^"]*)"/.exec(html)?.[1] ?? "").split(" ")
        expect(pilula).toEqual(expect.arrayContaining(["rounded-full", "bg-muted", "text-xs"]))
    })
})

describe("BlocoDiaConversa — separador dentro do bloco do seu dia", () => {
    it("o separador vem antes das mensagens do dia, dentro do mesmo elemento", () => {
        const html = renderToStaticMarkup(
            <BlocoDiaConversa rotulo="30/11/2026">
                <div data-x="msg-1" />
                <div data-x="msg-2" />
            </BlocoDiaConversa>
        )
        const posRotulo = html.indexOf(">30/11/2026<")
        expect(posRotulo).toBeGreaterThan(-1)
        expect(posRotulo).toBeLessThan(html.indexOf('data-x="msg-1"'))
        expect(html.indexOf('data-x="msg-1"')).toBeLessThan(html.indexOf('data-x="msg-2"'))
        // O bloco envolve tudo: o sticky fica limitado ao bloco e o do dia seguinte o empurra.
        expect(html.startsWith('<div class="space-y-4"><div role="separator"')).toBe(true)
        expect(html.endsWith("</div>")).toBe(true)
    })
})

// AC6a: o ChatWindow inteiro depende do provider de usuário e do cliente do Supabase, então a
// regra "liga só nos dois módulos de atendimento" é conferida no código das 5 telas que o usam.
describe("separadorPorDia — ligado só nos dois módulos de atendimento", () => {
    const telas = (rel: string) => readFileSync(join(__dirname, "../../app/(dashboard)", rel), "utf8")

    it.each([
        "atendimento/page.tsx",
        "empregabilidade/mensagens/page.tsx",
    ])("%s liga o separador", (rel) => {
        expect(telas(rel)).toMatch(/<ChatWindow[^>]*\bseparadorPorDia\b/)
    })

    it.each([
        "programacao/mensagens/page.tsx",
        "academia-enem/mensagens/page.tsx",
        "ouvidoria/page.tsx",
    ])("%s continua sem separador", (rel) => {
        const codigo = telas(rel)
        expect(codigo).toContain("<ChatWindow")
        expect(codigo).not.toContain("separadorPorDia")
    })
})

// Ajuste pós-QA: o `sticky` desconta o padding da área com rolagem. Com o separador ligado, a área
// fica só com padding lateral e o padding vertical vai para o wrapper dos blocos, para o rótulo
// encostar no topo. Sem o separador, a área continua com `p-3 md:p-6`, como antes.
describe("área de mensagens — rótulo encostado no topo", () => {
    const chatWindow = readFileSync(join(__dirname, "chat-window.tsx"), "utf8")

    it("tira o padding vertical da área com rolagem só quando o separador está ligado", () => {
        expect(chatWindow).toContain('separadorPorDia ? "px-3 md:px-6" : "p-3 md:p-6"')
    })

    it("o padding vertical vai para o wrapper dos blocos", () => {
        expect(chatWindow).toMatch(/<div className="py-3 md:py-6 space-y-4">\s*\{blocosDia\.map/)
    })
})
