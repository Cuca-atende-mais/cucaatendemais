import type { VersaoFlyer } from "./conteudo"
import { versaoDoTipo } from "./conteudo"

// S-EMP-FLY-02 (AC2 a AC4): tudo o que o flyer mostra sem passar pela IA, montado só a partir do cadastro
// da vaga. Funções puras: quem lê o banco é leituras-servidor.ts.

export type CargoCadastro = { titulo?: string | null; quantidade?: number | null; faixa_etaria?: string | null }
export type DataSelecaoCadastro = { data?: string | null; hora?: string | null }

export type VagaFlyer = {
    id: string
    numero_vaga: number | null
    tipo: string | null
    status: string | null
    titulo: string | null
    tipo_contrato: string | null
    salario: string | null
    carga_horaria: string | null
    beneficios: string | null
    faixa_etaria: string | null
    total_vagas: number | null
    unidade_cuca: string | null
    unidade_tratamento: string | null
    cargos_lista: CargoCadastro[] | null
    datas_selecao: DataSelecaoCadastro[] | null
    data_selecao_prevista: string | null
    liberada_por_usuario: string | null
    empresa_id: string | null
    // Só para a IA escrever a copy (prompt.ts); o template não mostra estes campos direto.
    descricao: string | null
    requisitos: string | null
    escolaridade_minima: string | null
    pcd_vaga: boolean | null
    pcd_tipo: string | null
    observacoes_selecao: string | null
}

export type EmpresaFlyer = { nome: string | null; nome_fantasia: string | null }
export type UnidadeFlyer = { id: string; nome: string }

export type TipoSelo = "contrato" | "salario" | "dias" | "vagas" | "data" | "horario"
export type CorSelo = "verde" | "laranja" | "azul"
export type IconeSelo = "maleta" | "moedas" | "calendario" | "relogio"
export type Selo = { tipo: TipoSelo; cor: CorSelo; icone: IconeSelo; texto: string }

export type DadosFlyer = {
    versao: VersaoFlyer
    faixa: "VAGA ABERTA" | "SELEÇÃO ABERTA"
    titulo: string
    unidade: string | null
    selos: Selo[]
    /** Vaga: benefícios do cadastro, já limpos. A regra de "e mais X" e o encaixe ficam em layout.ts. */
    beneficios: string[]
    /** Seleção: cargos do cadastro, para montarCargos. */
    cargos: CargoCadastro[]
    faixaEtariaVaga: string | null
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function limpar(texto: string | null | undefined): string {
    return (texto ?? "").replace(/\s+/g, " ").trim()
}

function normalizarNome(texto: string): string {
    return texto.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, "").replace(/^cuca/, "")
}

function paraExibicaoUnidade(nome: string): string {
    const maiusculo = limpar(nome).toUpperCase()
    return /^CUCA\b/.test(maiusculo) ? maiusculo : `CUCA ${maiusculo}`
}

/** AC2 (D17): unidade mostrada na linha do local, como "CUCA BARRA"; null quando a vaga não tem unidade. */
export function nomeUnidadeFlyer(vaga: Pick<VagaFlyer, "unidade_cuca" | "unidade_tratamento">, unidades: UnidadeFlyer[]): string | null {
    const porId = (id: string) => unidades.find(u => u.id.toLowerCase() === id.toLowerCase())?.nome ?? null
    const texto = limpar(vaga.unidade_cuca)
    if (texto && !UUID.test(texto)) {
        const alvo = normalizarNome(texto)
        const casada = unidades.find(u => normalizarNome(u.nome) === alvo)
        return paraExibicaoUnidade(casada?.nome ?? texto)
    }
    if (texto && UUID.test(texto)) {
        const nome = porId(texto)
        if (nome) return paraExibicaoUnidade(nome)
    }
    const tratamento = limpar(vaga.unidade_tratamento)
    if (tratamento && UUID.test(tratamento)) {
        const nome = porId(tratamento)
        if (nome) return paraExibicaoUnidade(nome)
    }
    return null
}

// Sufixo societário no fim do nome, com o que vier antes (espaço, ponto, vírgula, hífen).
const SUFIXO_SOCIETARIO = /[\s.,\-–]+(LTDA|ME|EPP|EIRELI|S\/A|S\.A\.?|S\s?A)\.?\s*$/i

// CNPJ ou CPF dentro da razão social, comum em MEI ("12.345.678 FULANO DE TAL", "FULANA - 12.345.678/0001-90").
// Sai do nome: não pode ir para o flyer, e o schema da copy recusaria o nome por parecer telefone.
function semDocumento(nome: string): string {
    const sem = nome.replace(/\d[\d./-]*\d/g, trecho => (trecho.replace(/\D/g, "").length >= 8 ? " " : trecho))
    // Sem o documento, sobra o separador da ponta ("LTDA -"), que esconderia o sufixo societário.
    return sem === nome ? nome : limpar(sem).replace(/^[\s.,\-–]+|[\s,\-–]+$/g, "")
}

/** AC2: nome inicial da empresa a partir da razão social, sem CNPJ/CPF e sem sufixos societários. A 04 usa na criação. */
export function nomeEmpresaInicial(razaoSocial: string | null | undefined): string {
    let nome = semDocumento(limpar(razaoSocial))
    for (let anterior = ""; anterior !== nome; ) {
        anterior = nome
        nome = nome.replace(SUFIXO_SOCIETARIO, "")
    }
    return nome.replace(/[\s.,\-–]+$/, "").trim()
}

/** AC2: linha do local, "EMPRESA • CUCA UNIDADE". Sem unidade, só a empresa. */
export function linhaLocal(nomeEmpresa: string, unidade: string | null): string {
    const empresa = limpar(nomeEmpresa).toUpperCase()
    return unidade ? `${empresa} • ${unidade}` : empresa
}

export class NumeroFlyerNaoConfiguradoErro extends Error {
    constructor() {
        super("Número do Emprega+ não configurado")
    }
}

/** AC4: "5585999401057" → "(85) 9 9940-1057". Sem número válido, o flyer não é gerado. */
export function formatarTelefoneFlyer(numero: string | null | undefined): string {
    const d = (numero ?? "").replace(/\D/g, "")
    if (!/^55\d{2}9\d{8}$/.test(d)) throw new NumeroFlyerNaoConfiguradoErro()
    return `(${d.slice(2, 4)}) ${d.slice(4, 5)} ${d.slice(5, 9)}-${d.slice(9)}`
}

const CONTRATOS: Record<string, string> = {
    clt: "CLT",
    aprendiz: "APRENDIZ",
    estagio: "ESTÁGIO",
    pj: "PJ",
    temporario: "TEMPORÁRIO",
    freelancer: "FREELANCER",
}

function chave(texto: string): string {
    return texto.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim()
}

function seloContrato(tipo: string | null): string | null {
    return CONTRATOS[chave(tipo ?? "")] ?? null
}

/** Dias de trabalho: a parte depois do último "|" de `carga_horaria`, ou o texto inteiro. */
export function diasDaCargaHoraria(carga: string | null): string | null {
    const texto = limpar(carga)
    if (!texto) return null
    const dias = limpar(texto.includes("|") ? texto.slice(texto.lastIndexOf("|") + 1) : texto)
    return dias ? dias.toUpperCase() : null
}

const DIAS_SEMANA = ["DOM", "SEG", "TER", "QUA", "QUI", "SEX", "SÁB"]

// AC3: a data de `datas_selecao` é só data ("2026-12-15"). O dia da semana sai da aritmética em UTC, para o
// fuso do servidor (Fortaleza ou UTC) nunca trocar o dia.
function partesData(iso: string): { dia: number; mes: number; semana: string } | null {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso.trim())
    if (!m) return null
    const [ano, mes, dia] = [Number(m[1]), Number(m[2]), Number(m[3])]
    const semana = DIAS_SEMANA[new Date(Date.UTC(ano, mes - 1, dia)).getUTCDay()]
    return { dia, mes, semana }
}

function ddmm(p: { dia: number; mes: number }): string {
    return `${String(p.dia).padStart(2, "0")}/${String(p.mes).padStart(2, "0")}`
}

/** AC2: selo da data da seleção. */
export function textoDatasSelecao(datas: DataSelecaoCadastro[] | null, prevista: string | null): string | null {
    let isos = [...new Set((datas ?? []).map(d => limpar(d?.data)).filter(d => partesData(d)))].sort()
    if (isos.length === 0 && prevista && partesData(prevista)) isos = [prevista.slice(0, 10)]
    const partes = isos.map(d => partesData(d)!)
    if (partes.length === 0) return null
    if (partes.length === 1) return `${partes[0].semana} ${ddmm(partes[0])}`
    if (partes.length === 2) return `${ddmm(partes[0])} E ${ddmm(partes[1])}`
    return `A PARTIR DE ${ddmm(partes[0])}`
}

function textoHora(hhmm: string): string | null {
    const m = /^(\d{1,2}):(\d{2})/.exec(hhmm.trim())
    if (!m) return null
    const h = Number(m[1])
    return m[2] === "00" ? `${h}H` : `${h}H${m[2]}`
}

/** AC2: selo do horário da seleção. */
export function textoHorariosSelecao(datas: DataSelecaoCadastro[] | null): string | null {
    const horas = [...new Set((datas ?? []).map(d => limpar(d?.hora)).filter(h => textoHora(h)))]
        .sort((a, b) => a.padStart(5, "0").localeCompare(b.padStart(5, "0")))
        .map(h => textoHora(h)!)
    const unicas = [...new Set(horas)]
    if (unicas.length === 0) return null
    if (unicas.length === 1) return unicas[0]
    if (unicas.length === 2) return `${unicas[0]} E ${unicas[1]}`
    return `A PARTIR DAS ${unicas[0]}`
}

/**
 * AC2: benefícios do cadastro, separados por vírgula, sem itens vazios. Além da vírgula, separa também por
 * ponto e vírgula e tira o rótulo "Outros:" do formulário: nas vagas reais (#176, #194) o campo "Outros"
 * chega como um texto único com vários benefícios separados por ";".
 */
export function listaBeneficios(beneficios: string | null): string[] {
    return (beneficios ?? "")
        .split(/[,;]/)
        .map(b => limpar(b).replace(/^outros\s*:\s*/i, ""))
        .map(b => limpar(b))
        .filter(Boolean)
}

/** AC2: dados do cadastro que o template mostra. */
export function montarDadosFlyer(vaga: VagaFlyer, _empresa: EmpresaFlyer, unidades: UnidadeFlyer[]): DadosFlyer {
    const versao = versaoDoTipo(vaga.tipo)
    const selos: Selo[] = []
    const add = (tipo: TipoSelo, cor: CorSelo, icone: IconeSelo, texto: string | null) => {
        if (texto) selos.push({ tipo, cor, icone, texto })
    }

    if (versao === "vaga") {
        add("contrato", "verde", "maleta", seloContrato(vaga.tipo_contrato))
        const salario = limpar(vaga.salario)
        add("salario", "laranja", "moedas", salario ? salario.toUpperCase() : null)
        add("dias", "azul", "calendario", diasDaCargaHoraria(vaga.carga_horaria))
    } else {
        const total = vaga.total_vagas ?? 0
        add("vagas", "verde", "maleta", total > 0 ? `${total} ${total === 1 ? "VAGA" : "VAGAS"}` : null)
        add("data", "laranja", "calendario", textoDatasSelecao(vaga.datas_selecao, vaga.data_selecao_prevista))
        add("horario", "azul", "relogio", textoHorariosSelecao(vaga.datas_selecao))
    }

    return {
        versao,
        faixa: versao === "vaga" ? "VAGA ABERTA" : "SELEÇÃO ABERTA",
        titulo: versao === "vaga" ? limpar(vaga.titulo).toUpperCase() : "PROCESSO SELETIVO",
        unidade: nomeUnidadeFlyer(vaga, unidades),
        selos,
        beneficios: versao === "vaga" ? listaBeneficios(vaga.beneficios) : [],
        cargos: versao === "selecao" && Array.isArray(vaga.cargos_lista) ? vaga.cargos_lista : [],
        faixaEtariaVaga: vaga.faixa_etaria,
    }
}
