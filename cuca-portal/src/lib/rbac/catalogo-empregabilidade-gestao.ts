import { ACAO_UNICA, type GrupoPermissao } from "./catalogo-programacao-mensal"

// Épico EMP-GES: permissões detalhadas do Emprega+ (decisão do Junior, 2026-10-08 — tudo que é criado
// entra no RBAC com uma permissão por ação, nascendo desmarcada; a Rede Cuca decide quem vê e quem mexe).
// Prefixo `epm_`: `has_permission` casa `module LIKE recurso || '%'`, então um id que começasse com um
// recurso já checado (ex.: `empreg_vagas_…`) concederia a permissão antiga por engano.

export const EPM_FEEDBACK = {
    ver: "epm_feedback_ver",
    statusIndividual: "epm_feedback_status_individual",
    statusLote: "epm_feedback_status_lote",
    contatoEditar: "epm_feedback_contato_editar",
    solicitar: "epm_feedback_solicitar",
    reenviar: "epm_feedback_reenviar",
} as const

// S-EMP-GES-04 (AC13): relatório Emprega+.
export const EPM_RELATORIO = {
    ver: "epm_relatorio_ver",
    exportar: "epm_relatorio_exportar",
    rede: "epm_relatorio_rede",
} as const

// S-EMP-GES-09 (AC9): relatório "Situação de vagas" (vagas e seleções abertas).
export const EPM_SITUACAO_VAGAS = {
    ver: "epm_vagas_abertas_ver",
    exportar: "epm_vagas_abertas_exportar",
    rede: "epm_vagas_abertas_rede",
} as const

// Edição completa: libera, na tela da equipe, os campos que a empresa preencheu (título, descrição,
// contrato, salário etc. na vaga; empresa e contato do responsável na seleção). Vale junto com
// `empreg_vagas`/`empreg_selecao` "editar", que continua sendo o que o banco exige para salvar.
export const EPM_EDICAO_COMPLETA = {
    vaga: "epm_vaga_editar_completa",
    selecao: "epm_selecao_editar_completa",
} as const

// S-EMP-FLY-01 (AC6): gerador de flyers de vagas e seleções. Além da permissão, o banco só deixa mexer
// no flyer de vaga que a própria pessoa liberou (D22); contas Developer passam sempre.
export const EPM_FLYER = {
    ver: "epm_flyer_ver",
    criar: "epm_flyer_criar",
    ajustar: "epm_flyer_ajustar",
    finalizar: "epm_flyer_finalizar",
    exportar: "epm_flyer_exportar",
    excluir: "epm_flyer_excluir",
    historicoVer: "epm_flyer_historico_ver",
} as const

export const GRUPOS_EMPREGABILIDADE_GESTAO: GrupoPermissao[] = [
    {
        category: "Empregabilidade — Feedback das empresas",
        modules: [
            { id: EPM_FEEDBACK.ver, label: "Ver a tela Feedback (empresa, vaga, contato e candidatos enviados)", acoes: ACAO_UNICA },
            { id: EPM_FEEDBACK.statusIndividual, label: "Mudar o status de um candidato por vez", acoes: ACAO_UNICA },
            { id: EPM_FEEDBACK.statusLote, label: "Mudar o status de vários candidatos em lote", acoes: ACAO_UNICA },
            { id: EPM_FEEDBACK.contatoEditar, label: "Editar o contato da vaga (nome, telefone, e-mail)", acoes: ACAO_UNICA },
            { id: EPM_FEEDBACK.solicitar, label: "Solicitar feedback à empresa", acoes: ACAO_UNICA },
            { id: EPM_FEEDBACK.reenviar, label: "Reenviar solicitação de feedback", acoes: ACAO_UNICA },
        ],
    },
    {
        category: "Empregabilidade — Relatório Emprega+",
        modules: [
            { id: EPM_RELATORIO.ver, label: "Ver o relatório (menu Relatórios e prévia na tela)", acoes: ACAO_UNICA },
            { id: EPM_RELATORIO.exportar, label: "Baixar o relatório em Excel", acoes: ACAO_UNICA },
            { id: EPM_RELATORIO.rede, label: "Ver todas as unidades e o consolidado da rede (sem ela, só a própria unidade)", acoes: ACAO_UNICA },
        ],
    },
    {
        category: "Empregabilidade — Relatório de vagas e seleções abertas",
        modules: [
            { id: EPM_SITUACAO_VAGAS.ver, label: "Ver o relatório Situação de vagas (menu Relatórios)", acoes: ACAO_UNICA },
            { id: EPM_SITUACAO_VAGAS.exportar, label: "Baixar o relatório Situação de vagas em Excel", acoes: ACAO_UNICA },
            { id: EPM_SITUACAO_VAGAS.rede, label: "Ver as vagas e seleções de todas as unidades (sem ela, só a própria unidade)", acoes: ACAO_UNICA },
        ],
    },
    {
        category: "Empregabilidade — Edição completa de vagas e seleções",
        modules: [
            { id: EPM_EDICAO_COMPLETA.vaga, label: "Editar todos os campos da vaga, inclusive os preenchidos pela empresa (exige também Gestão de Vagas: editar)", acoes: ACAO_UNICA },
            { id: EPM_EDICAO_COMPLETA.selecao, label: "Editar todos os campos da seleção, inclusive empresa e contato do responsável (exige também Gestão de Vagas: editar)", acoes: ACAO_UNICA },
        ],
    },
    {
        category: "Empregabilidade — Flyers",
        modules: [
            { id: EPM_FLYER.ver, label: "Ver a lista de flyers e abrir um flyer, sem alterar (só das vagas e seleções que a pessoa liberou)", acoes: ACAO_UNICA },
            { id: EPM_FLYER.criar, label: "Criar flyer a partir de uma vaga ou seleção aberta (inclui a primeira geração do texto pela IA)", acoes: ACAO_UNICA },
            { id: EPM_FLYER.ajustar, label: "Pedir ajuste do texto à IA e enviar ou remover a logo da empresa", acoes: ACAO_UNICA },
            { id: EPM_FLYER.finalizar, label: "Gerar final (gera os 2 PNGs)", acoes: ACAO_UNICA },
            { id: EPM_FLYER.exportar, label: "Baixar os PNGs de um flyer final", acoes: ACAO_UNICA },
            { id: EPM_FLYER.excluir, label: "Excluir flyer", acoes: ACAO_UNICA },
            { id: EPM_FLYER.historicoVer, label: "Ver o registro de ações do flyer", acoes: ACAO_UNICA },
        ],
    },
]

export const MODULOS_EMPREGABILIDADE_GESTAO: string[] = GRUPOS_EMPREGABILIDADE_GESTAO.flatMap(g => g.modules.map(m => m.id))
