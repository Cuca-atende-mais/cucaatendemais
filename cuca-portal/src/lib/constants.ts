export const menuItems = [
    {
        title: "Dashboard",
        url: "/dashboard",
        icon: "LayoutDashboard",
        permission: { recurso: "dashboard", acao: "read" } // Dashboard base
    },
    {
        title: "Leads",
        url: "/leads",
        icon: "Users",
        permission: { recurso: "leads_overview", acao: "read" }
    },
    {
        title: "Atendimento",
        url: "/atendimento",
        icon: "MessageSquare",
        permission: { recurso: "atendimentos_institucional", acao: "read" }
    },
    {
        title: "Programação",
        url: "/programacao",
        icon: "Calendar",
        permission: { recurso: "programacao_mensal", acao: "read" },
        // Fallback for parent menu logic if needed, usually handles visibleChildren
        items: [
            // S-PROG-17: a página também lista a programação pontual.
            { title: "Mensal", url: "/programacao", permissions: [{ recurso: "programacao_mensal", acao: "read" }, { recurso: "pgp_ver", acao: "read" }] },
            { title: "Atendimento", url: "/programacao/mensagens", permission: { recurso: "atendimentos_programacao", acao: "read" } },
            // S-PROG-18: opção própria, nasce desmarcada em todos os perfis (a Rede Cuca libera).
            { title: "Exportar planilha", url: "/programacao/exportar", permission: { recurso: "pgm_exportacao_consolidada_ver", acao: "read" } },
        ],
    },
    {
        title: "Empregabilidade",
        url: "/empregabilidade",
        icon: "Briefcase",
        permission: { recurso: "empreg_painel", acao: "read" },
        items: [
            { title: "Painel Geral", url: "/empregabilidade", permission: { recurso: "empreg_painel", acao: "read" } },
            { title: "Atendimento", url: "/empregabilidade/mensagens", permission: { recurso: "atendimentos_empregabilidade", acao: "read" } },
            { title: "Empresas", url: "/empregabilidade/empresas", permission: { recurso: "empreg_empresas", acao: "read" } },
            { title: "Vagas", url: "/empregabilidade/vagas", permission: { recurso: "empreg_vagas", acao: "read" } },
            { title: "Seleções", url: "/empregabilidade/selecoes", permission: { recurso: "empreg_selecao", acao: "read" } },
            { title: "Candidatos", url: "/empregabilidade/candidatos", permission: { recurso: "empreg_candidatos", acao: "read" } },
            { title: "Banco de Talentos", url: "/empregabilidade/banco-talentos", permission: { recurso: "empreg_banco_cv", acao: "read" } },
            { title: "Feedback", url: "/empregabilidade/feedback", permission: { recurso: "epm_feedback_ver", acao: "read" } },
            { title: "Flyers", url: "/empregabilidade/flyers", permission: { recurso: "epm_flyer_ver", acao: "read" } },
            { title: "Relatórios", url: "/empregabilidade/relatorios", permissions: [{ recurso: "epm_relatorio_ver", acao: "read" }, { recurso: "epm_vagas_abertas_ver", acao: "read" }] },
            { title: "Criar Currículo", url: "/empregabilidade/criar-curriculo", permission: { recurso: "empreg_curriculos", acao: "read" } },
        ],
    },
    {
        title: "Academia Enem",
        url: "/academia-enem",
        icon: "GraduationCap",
        permission: { recurso: "ae_painel", acao: "read" },
        items: [
            { title: "Painel Geral", url: "/academia-enem", permission: { recurso: "ae_painel", acao: "read" } },
            { title: "Atendimento", url: "/academia-enem/mensagens", permission: { recurso: "atendimentos_academia_enem", acao: "read" } },
            { title: "Instâncias WhatsApp", url: "/academia-enem/instancias", permission: { recurso: "ae_infra_meta", acao: "read" } },
            { title: "Base de Conhecimento", url: "/academia-enem/base-conhecimento", permission: { recurso: "ae_rag", acao: "read" } },
            { title: "Presença", url: "/academia-enem/presencas", permission: { recurso: "ae_presenca", acao: "read" } },
            { title: "KPIs de Presença", url: "/academia-enem/kpis", permission: { recurso: "ae_kpis", acao: "read" } },
            { title: "Público / Matrículas", url: "/academia-enem/leads-publico", permission: { recurso: "ae_leads_filtro", acao: "read" } },
            { title: "Disparo de Avisos", url: "/academia-enem/disparo", permission: { recurso: "ae_disparo", acao: "read" } },
            { title: "Transbordo", url: "/academia-enem/transbordo", permission: { recurso: "ae_transbordo_config", acao: "read" } },
        ],
    },
    {
        title: "Acesso CUCA",
        url: "/acesso-cuca",
        icon: "DoorOpen",
        items: [
            { title: "Solicitações", url: "/acesso-cuca", permissions: [{ recurso: "acesso_solicitacoes_n1", acao: "read" }, { recurso: "acesso_solicitacoes_n2", acao: "read" }] },
            { title: "Espaços & Equipamentos", url: "/acesso-cuca/espacos", permission: { recurso: "acesso_espacos", acao: "read" } },
        ],
    },
    {
        title: "Ouvidoria",
        url: "/ouvidoria",
        icon: "Megaphone",
        permission: { recurso: "ouvidoria_painel", acao: "read" },
        items: [
            { title: "Painel de Manifestações", url: "/ouvidoria", permission: { recurso: "ouvidoria_painel", acao: "read" } },
            { title: "Eventos de Escuta", url: "/ouvidoria/eventos", permission: { recurso: "ouvidoria_eventos", acao: "read" } },
        ],
    },
    {
        // S-PLA-02: o grupo só aparece com pelo menos um item visível.
        title: "Planejamento 2027",
        url: "/planejamento",
        icon: "ClipboardList",
        items: [
            { title: "Projetos", url: "/planejamento", permission: { recurso: "pla_proj_ver", acao: "read" } },
            // S-PLA-06
            { title: "Apresentações", url: "/planejamento/apresentacoes", permission: { recurso: "pla_apresent_ver", acao: "read" } },
            // S-PLA-07
            { title: "Calendário 2027", url: "/planejamento/calendario", permission: { recurso: "pla_calendario_ver", acao: "read" } },
            // S-PLA-10
            { title: "Calendário Geral", url: "/planejamento/calendario-geral", permission: { recurso: "pla_calgeral_ver", acao: "read" } },
            // S-PLA-08
            { title: "Indicadores", url: "/planejamento/indicadores", permission: { recurso: "pla_indic_ver", acao: "read" } },
        ],
    },
    {
        title: "Divulgação",
        url: "/divulgacao",
        icon: "Radio",
        permission: { recurso: "pgm_divulgacao_ver", acao: "read" },
    },
    {
        title: "Configurações",
        url: "/configuracoes",
        icon: "Settings",
        // Parent menu doesn't need strict perm now, sidebar relies on children
        items: [
            { title: "Atendimento Humano", url: "/configuracoes/transbordo", permission: { recurso: "config_whatsapp", acao: "read" } },
            { title: "WhatsApp", url: "/configuracoes/whatsapp", permission: { recurso: "config_whatsapp", acao: "read" } },
            { title: "Colaboradores", url: "/configuracoes/colaboradores", permission: { recurso: "config_colaboradores", acao: "read" } },
            { title: "Perfis (RBAC)", url: "/configuracoes/perfis", permission: { recurso: "config_perfis", acao: "read" } },
            { title: "Unidades", url: "/unidades", permission: { recurso: "config_unidades", acao: "read" } },
            { title: "Categorias", url: "/categorias", permission: { recurso: "config_categorias", acao: "read" } },
            { title: "Base Conhecimento Global", url: "/configuracoes/rag-global", permission: { recurso: "pgr_ver", acao: "read" } },
            { title: "Acompanhamento de Envios", url: "/configuracoes/acompanhamento-envios", permission: { recurso: "config_acompanhamento_envios", acao: "read" } },
        ],
    },
    {
        title: "Developer Console",
        url: "/developer",
        icon: "BarChart2",
        permission: { recurso: "developer", acao: "read" }
    },
]

export const unidadesCuca = [
    "Cuca Barra",
    "Cuca Mondubim",
    "Cuca Jangurussu",
    "Cuca José Walter",
    "Cuca Pici",
] as const

export type UnidadeCuca = typeof unidadesCuca[number]
