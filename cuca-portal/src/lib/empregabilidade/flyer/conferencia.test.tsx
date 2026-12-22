import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { describe, it } from "vitest"
import { CONTEUDO_188, CONTEUDO_191, CONTEUDO_SELECAO_MAXIMO, CONTEUDO_VAGA_MAXIMO, EMPRESA_188, EMPRESA_191, NUMERO, SELECAO_188, UNIDADES, VAGA_191, vaga } from "./fixtures.test-util"
import { TAMANHOS } from "./medidas"
import { renderizarFlyer, type EntradaRender } from "./renderizar"

// AC9: gera os PNGs de conferência lado a lado com a referência (output/flyers-teste/*-portal.png) e os casos
// extremos do encaixe. Só roda quando pedido, porque grava arquivos fora do portal:
//   FLYER_CONFERENCIA=/caminho/da/pasta npx vitest run src/lib/empregabilidade/flyer/conferencia.test.tsx
const destino = process.env.FLYER_CONFERENCIA

const CARGOS_20 = Array.from({ length: 20 }, (_, i) => ({ titulo: `Cargo de teste número ${i + 1}`, quantidade: i + 1, faixa_etaria: "Maior de 18 anos" }))

const casos: Record<string, Omit<EntradaRender, "tamanho">> = {
    "flyer-vaga-191": { vaga: VAGA_191, empresa: EMPRESA_191, unidades: UNIDADES, conteudo: CONTEUDO_191, logo: null, numero: NUMERO },
    "flyer-selecao-188": { vaga: SELECAO_188, empresa: EMPRESA_188, unidades: UNIDADES, conteudo: CONTEUDO_188, logo: null, numero: NUMERO },
    "flyer-selecao-188-com-logo": { vaga: SELECAO_188, empresa: EMPRESA_188, unidades: UNIDADES, conteudo: CONTEUDO_188, logo: new Uint8Array(readFileSync(path.join(__dirname, "logo-teste.fixture.jpg"))), numero: NUMERO },
    "extremo-vaga-maximo": {
        vaga: vaga({
            titulo: "Motorista  (Categoria D) -  Rota Interior",
            tipo_contrato: "Temporário",
            salario: "R$ 2.218,78 + comissão",
            carga_horaria: "8h24h/dia | Seg à Sex",
            beneficios: "Plano de Saúde (co-participação), Cesta Básica, Refeitório no Local, Cartão Alimentação/Refeição, Vale Transporte, Outros: Plano de saude e odontologico (Sem coorpatipação)",
            unidade_cuca: "CUCA José Walter",
        }),
        empresa: EMPRESA_191, unidades: UNIDADES, conteudo: CONTEUDO_VAGA_MAXIMO, logo: null, numero: NUMERO,
    },
    "extremo-selecao-20-cargos": {
        vaga: vaga({ tipo: "selecao_evento", total_vagas: 90, unidade_cuca: "CUCA José Walter", cargos_lista: CARGOS_20, datas_selecao: [{ data: "2026-12-28", hora: "07:30" }, { data: "2026-12-29", hora: "07:30" }, { data: "2027-01-05", hora: "07:30" }] }),
        empresa: EMPRESA_188, unidades: UNIDADES, conteudo: CONTEUDO_SELECAO_MAXIMO, logo: null, numero: NUMERO,
    },
}

describe.skipIf(!destino)("conferência visual (AC9)", () => {
    for (const [nome, caso] of Object.entries(casos)) {
        for (const tamanho of TAMANHOS) {
            it(`${nome} ${tamanho}`, async () => {
                const png = await renderizarFlyer({ ...caso, tamanho })
                mkdirSync(destino!, { recursive: true })
                writeFileSync(path.join(destino!, `${nome}-${tamanho}-portal.png`), png)
            }, 60_000)
        }
    }
})
