import type { ConteudoSelecao, ConteudoVaga } from "./conteudo"
import type { EmpresaFlyer, UnidadeFlyer, VagaFlyer } from "./dados-vaga"

// Dados reais de produção (leitura de 2026-12-21) das vagas dos flyers de referência, #191 e #188.

export const UNIDADES: UnidadeFlyer[] = [
    { id: "ecbc8153-a94f-4d9b-9e61-7b0e0cd68740", nome: "CUCA Barra" },
    { id: "e325a27a-c25b-4627-8ce4-b0eb5ae21d65", nome: "CUCA Jangurussu" },
    { id: "5f8724d7-0e2b-4992-86ab-e58e9a3990e4", nome: "CUCA José Walter" },
    { id: "bdc783d9-c572-434a-8e65-5d4bf6d5d1e2", nome: "CUCA Mondubim" },
    { id: "2a1f2bee-f89a-4d2b-b1bd-175c7c9e18d4", nome: "CUCA Pici" },
]

const base: VagaFlyer = {
    id: "00000000-0000-4000-8000-000000000000",
    numero_vaga: null,
    tipo: "vaga_normal",
    status: "aberta",
    titulo: null,
    tipo_contrato: null,
    salario: null,
    carga_horaria: null,
    beneficios: null,
    faixa_etaria: "Maior de 18 anos",
    total_vagas: null,
    unidade_cuca: null,
    unidade_tratamento: null,
    cargos_lista: null,
    datas_selecao: null,
    data_selecao_prevista: null,
    liberada_por_usuario: null,
    empresa_id: "00000000-0000-4000-8000-0000000000e1",
    descricao: null,
    requisitos: null,
    escolaridade_minima: null,
    pcd_vaga: false,
    pcd_tipo: null,
    observacoes_selecao: null,
}

export function vaga(campos: Partial<VagaFlyer> = {}): VagaFlyer {
    return { ...base, ...campos }
}

export const VAGA_191 = vaga({
    numero_vaga: 191,
    titulo: "Bombeiro Hidráulico ",
    tipo_contrato: "CLT",
    salario: "R$ 2.382,00",
    carga_horaria: " | Seg à Sex",
    beneficios: "Refeitório no Local, Cesta Básica, Vale Transporte",
    total_vagas: 1,
    unidade_cuca: "CUCA Pici",
    unidade_tratamento: "2a1f2bee-f89a-4d2b-b1bd-175c7c9e18d4",
    data_selecao_prevista: "2026-12-16",
})
export const EMPRESA_191: EmpresaFlyer = { nome: "SPE PICI MD EMPREENDIMENTOS IMOBILIARIOS LTDA", nome_fantasia: null }
// Mesma copy do flyer de referência.
export const CONTEUDO_191: ConteudoVaga = {
    nome_empresa: "SPE PICI MD",
    atividades: [
        "Executar instalações de tubulações de água fria, água quente e esgoto",
        "Realizar montagem e instalação de conexões, registros e válvulas",
        "Instalar louças, metais e acessórios sanitários",
        "Realizar manutenção e reparos em sistemas hidráulicos",
    ],
    requisitos: ["Maior de 18 anos"],
    legenda: "Vaga para bombeiro hidráulico no CUCA Pici.",
}

export const SELECAO_188 = vaga({
    numero_vaga: 188,
    tipo: "selecao_evento",
    titulo: "Processo Seletivo — THCC ALIMENTOS LTDA",
    tipo_contrato: "a_definir",
    total_vagas: 13,
    unidade_cuca: "CUCA Barra",
    unidade_tratamento: "ecbc8153-a94f-4d9b-9e61-7b0e0cd68740",
    cargos_lista: [
        { titulo: "CUMIM", quantidade: 4, faixa_etaria: "Maior de 18 anos" },
        { titulo: "GARÇOM", quantidade: 4, faixa_etaria: "Maior de 18 anos" },
        { titulo: "APRENDIZ", quantidade: 4, faixa_etaria: "A partir de 14 anos" },
        { titulo: "AUXILIAR DE SERVIÇOS GERAIS", quantidade: 1, faixa_etaria: "Maior de 18 anos" },
    ],
    datas_selecao: [
        { data: "2026-12-15", hora: "09:00" },
        { data: "2026-12-15", hora: "14:00" },
    ],
})
export const EMPRESA_188: EmpresaFlyer = { nome: "THCC ALIMENTOS LTDA", nome_fantasia: null }
export const CONTEUDO_188: ConteudoSelecao = {
    nome_empresa: "THCC ALIMENTOS",
    requisitos: ["Maior de 18 anos (Aprendiz: a partir de 14)"],
    leve_no_dia: ["Currículo impresso"],
    legenda: "Seleção da THCC Alimentos no CUCA Barra.",
}

export const NUMERO = "5585999401057"

// Textos no limite máximo do schema (AC1), para os testes de encaixe (AC6).
export const CONTEUDO_VAGA_MAXIMO: ConteudoVaga = {
    nome_empresa: "CEARENSE DISTRIBUIDORA IMPORTADORA EXPOR",
    atividades: [
        "Organizar o recebimento, a conferência e a armazenagem das mercadorias",
        "Controlar o estoque no sistema e emitir relatórios diários de inventár",
        "Coordenar a equipe de separação e acompanhar os indicadores do setor a",
        "Garantir a segurança e a limpeza do armazém conforme normas internas.",
    ],
    // Os 2 requisitos com exatamente 43 caracteres (máximo do AC1), em caixa normal, como a IA escreve.
    requisitos: [
        "Maior de 18 anos (Aprendiz: a partir de 14)",
        "CNH categoria D e curso MOPP em dia (NR-35)",
    ],
    legenda: "x".repeat(600),
}

export const CONTEUDO_SELECAO_MAXIMO: ConteudoSelecao = {
    nome_empresa: "PRAIA DO FUTURO 2 SM EMPREENDIMENTOS IMO",
    requisitos: CONTEUDO_VAGA_MAXIMO.requisitos,
    leve_no_dia: [
        "Currículo impresso e documento com foto",
        "Carteira de trabalho física ou digital",
        "Comprovante de residência atualizado ok",
        "Calça comprida e sapato fechado no dia",
    ],
    legenda: "",
}
