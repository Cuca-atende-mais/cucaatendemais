import { readFileSync } from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { CONTEUDO_188, CONTEUDO_191, EMPRESA_188, EMPRESA_191, NUMERO, SELECAO_188, UNIDADES, VAGA_191 } from "./fixtures.test-util"
import { NumeroFlyerNaoConfiguradoErro } from "./dados-vaga"
import { lerInfoImagem } from "./imagem"
import { MEDIDAS, TAMANHOS } from "./medidas"
import { ConteudoFlyerInvalidoErro, renderizarFlyer } from "./renderizar"

// AC13/AC15: teste de fumaça do render real (Satori + resvg em wasm rodam no vitest).

const LOGO_JPEG = new Uint8Array(readFileSync(path.join(__dirname, "logo-teste.fixture.jpg")))
const LOGO_PNG = new Uint8Array(readFileSync(path.join(process.cwd(), "src/assets/flyer/logos/rede-cuca.png")))

const VAGA = { vaga: VAGA_191, empresa: EMPRESA_191, unidades: UNIDADES, conteudo: CONTEUDO_191, numero: NUMERO }
const SELECAO = { vaga: SELECAO_188, empresa: EMPRESA_188, unidades: UNIDADES, conteudo: CONTEUDO_188, numero: NUMERO }

function confereePng(png: Uint8Array, tamanho: (typeof TAMANHOS)[number]) {
    const info = lerInfoImagem(png)
    expect(info?.mime).toBe("image/png")
    expect([info?.largura, info?.altura]).toEqual([MEDIDAS[tamanho].largura, MEDIDAS[tamanho].altura])
}

describe("renderizarFlyer (AC13)", () => {
    for (const tamanho of TAMANHOS) {
        it(`vaga sem logo, ${tamanho}`, async () => confereePng(await renderizarFlyer({ ...VAGA, logo: null, tamanho }), tamanho), 60_000)
        it(`seleção com logo JPEG, ${tamanho}`, async () => confereePng(await renderizarFlyer({ ...SELECAO, logo: LOGO_JPEG, tamanho }), tamanho), 60_000)
    }
    it("vaga com logo PNG, retrato", async () => confereePng(await renderizarFlyer({ ...VAGA, logo: LOGO_PNG, tamanho: "retrato" }), "retrato"), 60_000)
    it("seleção sem logo, vertical", async () => confereePng(await renderizarFlyer({ ...SELECAO, logo: null, tamanho: "vertical" }), "vertical"), 60_000)

    it("conteúdo inválido: erro claro, sem PNG", async () => {
        await expect(renderizarFlyer({ ...VAGA, conteudo: { ...CONTEUDO_191, atividades: [] }, logo: null, tamanho: "retrato" })).rejects.toThrow(ConteudoFlyerInvalidoErro)
        // Conteúdo de seleção numa vaga normal também é recusado.
        await expect(renderizarFlyer({ ...VAGA, conteudo: CONTEUDO_188, logo: null, tamanho: "retrato" })).rejects.toThrow(ConteudoFlyerInvalidoErro)
    })

    it("sem número configurado: erro claro, sem PNG", async () => {
        await expect(renderizarFlyer({ ...VAGA, numero: null, logo: null, tamanho: "retrato" })).rejects.toThrow(NumeroFlyerNaoConfiguradoErro)
    })

    it("logo que não é PNG nem JPEG: erro", async () => {
        await expect(renderizarFlyer({ ...VAGA, logo: new TextEncoder().encode("<svg/>"), tamanho: "retrato" })).rejects.toThrow("não é PNG nem JPEG")
    })
})

describe("lerInfoImagem", () => {
    it("lê tipo e dimensões de PNG e JPEG", () => {
        expect(lerInfoImagem(LOGO_JPEG)).toEqual({ mime: "image/jpeg", largura: 480, altura: 160 })
        expect(lerInfoImagem(LOGO_PNG)?.mime).toBe("image/png")
        expect(lerInfoImagem(new Uint8Array([1, 2, 3]))).toBeNull()
    })
})
