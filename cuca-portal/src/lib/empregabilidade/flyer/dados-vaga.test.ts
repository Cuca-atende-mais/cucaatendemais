import { afterEach, describe, expect, it, vi } from "vitest"
import {
    diasDaCargaHoraria,
    formatarTelefoneFlyer,
    linhaLocal,
    listaBeneficios,
    montarDadosFlyer,
    nomeEmpresaInicial,
    nomeUnidadeFlyer,
    NumeroFlyerNaoConfiguradoErro,
    textoDatasSelecao,
    textoHorariosSelecao,
} from "./dados-vaga"
import { EMPRESA_188, EMPRESA_191, SELECAO_188, UNIDADES, VAGA_191, vaga } from "./fixtures.test-util"

const textos = (v: Parameters<typeof montarDadosFlyer>[0]) => montarDadosFlyer(v, EMPRESA_191, UNIDADES).selos.map(s => s.texto)

describe("montarDadosFlyer — vaga (AC2)", () => {
    it("#191: título limpo e selos de contrato, salário e dias", () => {
        const d = montarDadosFlyer(VAGA_191, EMPRESA_191, UNIDADES)
        expect(d.versao).toBe("vaga")
        expect(d.faixa).toBe("VAGA ABERTA")
        expect(d.titulo).toBe("BOMBEIRO HIDRÁULICO")
        expect(d.unidade).toBe("CUCA PICI")
        expect(d.selos.map(s => [s.tipo, s.cor, s.texto])).toEqual([
            ["contrato", "verde", "CLT"],
            ["salario", "laranja", "R$ 2.382,00"],
            ["dias", "azul", "SEG À SEX"],
        ])
        expect(d.beneficios).toEqual(["Refeitório no Local", "Cesta Básica", "Vale Transporte"])
    })

    it("cada tipo de contrato; a_definir e desconhecido não viram selo", () => {
        const contrato = (t: string) => textos(vaga({ tipo_contrato: t }))
        expect(contrato("clt")).toEqual(["CLT"])
        expect(contrato("aprendiz")).toEqual(["APRENDIZ"])
        expect(contrato("estagio")).toEqual(["ESTÁGIO"])
        expect(contrato("pj")).toEqual(["PJ"])
        expect(contrato("Temporário")).toEqual(["TEMPORÁRIO"])
        expect(contrato("freelancer")).toEqual(["FREELANCER"])
        expect(contrato("a_definir")).toEqual([])
        expect(contrato("outro")).toEqual([])
    })

    it("salário vazio some; selos ficam só com o que existe", () => {
        expect(textos(vaga({ tipo_contrato: "CLT", salario: "  " }))).toEqual(["CLT"])
        expect(textos(vaga())).toEqual([])
    })

    it("título com espaços duplos", () => {
        expect(montarDadosFlyer(vaga({ titulo: "Auxiliar  de   Cozinha " }), EMPRESA_191, UNIDADES).titulo).toBe("AUXILIAR DE COZINHA")
    })
})

describe("dias da carga horária (formatos reais)", () => {
    it.each([
        [" | Seg à Sex", "SEG À SEX"],
        ["8h24h/dia | Seg à Sex", "SEG À SEX"],
        [" | Ter à sab", "TER À SAB"],
        ["12x36", "12X36"],
        ["44h semanais | ", null],
        [null, null],
        ["", null],
    ])("%j → %j", (entrada, esperado) => {
        expect(diasDaCargaHoraria(entrada)).toBe(esperado)
    })
})

describe("benefícios", () => {
    it("vírgula sobrando e itens vazios", () => {
        expect(listaBeneficios("Vale Transporte, , Cesta Básica,")).toEqual(["Vale Transporte", "Cesta Básica"])
    })
    it("vazio", () => {
        expect(listaBeneficios(null)).toEqual([])
        expect(listaBeneficios("  ")).toEqual([])
    })
    it("'Outros:' com ponto e vírgula (#176, #194)", () => {
        expect(listaBeneficios("Cesta Básica, Outros: Plano odontológico; Seguro de vida")).toEqual(["Cesta Básica", "Plano odontológico", "Seguro de vida"])
    })
    it("4 e 5 itens são mantidos inteiros aqui (o corte é do layout)", () => {
        expect(listaBeneficios("a, b, c, d")).toHaveLength(4)
        expect(listaBeneficios("a, b, c, d, e")).toHaveLength(5)
    })
})

describe("montarDadosFlyer — seleção (AC2, AC3)", () => {
    it("#188: total de vagas, data com dia da semana e 2 horários", () => {
        const d = montarDadosFlyer(SELECAO_188, EMPRESA_188, UNIDADES)
        expect(d.versao).toBe("selecao")
        expect(d.faixa).toBe("SELEÇÃO ABERTA")
        expect(d.titulo).toBe("PROCESSO SELETIVO")
        expect(d.unidade).toBe("CUCA BARRA")
        expect(d.selos.map(s => s.texto)).toEqual(["13 VAGAS", "TER 15/12", "9H E 14H"])
        expect(d.cargos).toHaveLength(4)
        expect(d.beneficios).toEqual([])
    })

    it("1 vaga no singular; sem total some o selo", () => {
        const sel = (campos: Parameters<typeof vaga>[0]) => montarDadosFlyer(vaga({ tipo: "selecao_evento", ...campos }), EMPRESA_188, UNIDADES).selos.map(s => s.texto)
        expect(sel({ total_vagas: 1 })).toEqual(["1 VAGA"])
        expect(sel({ total_vagas: 0 })).toEqual([])
        expect(sel({})).toEqual([])
    })

    it("1, 2 e 3 datas", () => {
        expect(textoDatasSelecao([{ data: "2026-12-15" }], null)).toBe("TER 15/12")
        expect(textoDatasSelecao([{ data: "2026-12-16" }, { data: "2026-12-15" }], null)).toBe("15/12 E 16/12")
        expect(textoDatasSelecao([{ data: "2026-12-17" }, { data: "2026-12-15" }, { data: "2026-12-16" }], null)).toBe("A PARTIR DE 15/12")
    })

    it("sem datas_selecao usa data_selecao_prevista; sem nada, sem selo", () => {
        expect(textoDatasSelecao(null, "2026-12-19")).toBe("SÁB 19/12")
        expect(textoDatasSelecao([], null)).toBeNull()
    })

    it("1, 2 e 3 horários (repetidos contam uma vez)", () => {
        expect(textoHorariosSelecao([{ hora: "09:00" }])).toBe("9H")
        expect(textoHorariosSelecao([{ hora: "07:30" }, { hora: "07:30" }])).toBe("7H30")
        expect(textoHorariosSelecao([{ hora: "14:00" }, { hora: "09:00" }])).toBe("9H E 14H")
        expect(textoHorariosSelecao([{ hora: "14:00" }, { hora: "09:00" }, { hora: "10:30" }])).toBe("A PARTIR DAS 9H")
        expect(textoHorariosSelecao(null)).toBeNull()
    })

    describe("fuso (AC3): o dia da semana não muda com o fuso do servidor", () => {
        const original = process.env.TZ
        afterEach(() => {
            process.env.TZ = original
            vi.useRealTimers()
        })
        it.each(["UTC", "America/Fortaleza", "Pacific/Kiritimati", "Pacific/Pago_Pago"])("%s", tz => {
            process.env.TZ = tz
            vi.useFakeTimers()
            vi.setSystemTime(new Date("2026-12-15T02:30:00Z"))
            expect(textoDatasSelecao([{ data: "2026-12-15" }], null)).toBe("TER 15/12")
            expect(textoDatasSelecao([{ data: "2027-01-03" }], null)).toBe("DOM 03/01")
        })
    })
})

describe("nomeUnidadeFlyer (D17)", () => {
    it("nome igual ao cadastro", () => {
        expect(nomeUnidadeFlyer({ unidade_cuca: "CUCA Pici", unidade_tratamento: null }, UNIDADES)).toBe("CUCA PICI")
    })
    it("outra grafia e sem o prefixo", () => {
        expect(nomeUnidadeFlyer({ unidade_cuca: "Cuca Mondubim", unidade_tratamento: null }, UNIDADES)).toBe("CUCA MONDUBIM")
        expect(nomeUnidadeFlyer({ unidade_cuca: "jose walter", unidade_tratamento: null }, UNIDADES)).toBe("CUCA JOSÉ WALTER")
    })
    it("uuid em unidade_cuca", () => {
        expect(nomeUnidadeFlyer({ unidade_cuca: "ecbc8153-a94f-4d9b-9e61-7b0e0cd68740", unidade_tratamento: null }, UNIDADES)).toBe("CUCA BARRA")
    })
    it("vazio com unidade_tratamento", () => {
        expect(nomeUnidadeFlyer({ unidade_cuca: null, unidade_tratamento: "e325a27a-c25b-4627-8ce4-b0eb5ae21d65" }, UNIDADES)).toBe("CUCA JANGURUSSU")
    })
    it("sem nenhum", () => {
        expect(nomeUnidadeFlyer({ unidade_cuca: null, unidade_tratamento: null }, UNIDADES)).toBeNull()
    })
})

describe("nomeEmpresaInicial", () => {
    it.each([
        ["SPE PICI MD EMPREENDIMENTOS IMOBILIARIOS LTDA", "SPE PICI MD EMPREENDIMENTOS IMOBILIARIOS"],
        ["THCC ALIMENTOS LTDA.", "THCC ALIMENTOS"],
        ["PADARIA BOA ME", "PADARIA BOA"],
        ["LOJA X EPP", "LOJA X"],
        ["COMERCIO Y EIRELI", "COMERCIO Y"],
        ["RAIA DROGASIL S/A", "RAIA DROGASIL"],
        ["CONSTRUTORA Z S.A", "CONSTRUTORA Z"],
        ["CONSTRUTORA Z S.A.", "CONSTRUTORA Z"],
        ["TBM S A INDUSTRIA TEXTIL", "TBM S A INDUSTRIA TEXTIL"],
        ["EMPRESA W - ME", "EMPRESA W"],
        ["MERCADINHO SÃO JOSÉ", "MERCADINHO SÃO JOSÉ"],
        ["  ", ""],
        [null, ""],
    ])("%j → %j", (entrada, esperado) => {
        expect(nomeEmpresaInicial(entrada)).toBe(esperado)
    })
})

describe("linha do local e telefone (AC2, AC4)", () => {
    it("empresa • unidade, ou só a empresa", () => {
        expect(linhaLocal("SPE Pici MD", "CUCA PICI")).toBe("SPE PICI MD • CUCA PICI")
        expect(linhaLocal("SPE Pici MD", null)).toBe("SPE PICI MD")
    })
    it("formata o número", () => {
        expect(formatarTelefoneFlyer("5585999401057")).toBe("(85) 9 9940-1057")
        expect(formatarTelefoneFlyer("+55 (11) 98765-4321")).toBe("(11) 9 8765-4321")
    })
    it("sem número válido → erro claro", () => {
        for (const ruim of [null, "", "85999401057", "558599940105", "5585399401057"]) {
            expect(() => formatarTelefoneFlyer(ruim)).toThrow(NumeroFlyerNaoConfiguradoErro)
            expect(() => formatarTelefoneFlyer(ruim)).toThrow("Número do Emprega+ não configurado")
        }
    })
})

describe("nomeEmpresaInicial com CNPJ ou CPF na razão social", () => {
    it.each([
        ["12.345.678 FULANO DE TAL SILVA", "FULANO DE TAL SILVA"],
        ["FULANA GASTRONOMIA MEI - 12.345.678/0001-90", "FULANA GASTRONOMIA MEI"],
        ["BELTRANO DE SOUZA 01234567890", "BELTRANO DE SOUZA"],
        ["COMERCIAL XPTO LTDA - 12.345.678/0001-90", "COMERCIAL XPTO"],
        ["PRAIA DO FUTURO 2 SM LTDA", "PRAIA DO FUTURO 2 SM"],
        ["12.345.678/0001-90", ""],
    ])("%s → %s", (razao, esperado) => expect(nomeEmpresaInicial(razao)).toBe(esperado))
})
