/**
 * S-EMP-GES-15: monta a resposta do painel principal de Empregabilidade a partir dos agregados da
 * função `emp_painel_indicadores` (contados no banco, na base inteira).
 *
 * Antes a rota fazia 7 buscas sem paginação e contava no servidor; o PostgREST corta cada resposta
 * em 1.000 linhas, então totais, distribuições e o ranking usavam só parte da base.
 * O formato devolvido aqui é o mesmo que a tela `empregabilidade/page.tsx` já lê.
 */

export type AgregadosPainel = {
    tb_por_status?: Record<string, number | string> | null
    tb_com_skills?: number | string | null
    tb_primeiro_emprego?: number | string | null
    tb_por_area?: Record<string, number | string> | null
    tb_por_escolaridade?: Record<string, number | string> | null
    vagas_por_status?: Record<string, number | string> | null
    cand_por_status?: Record<string, number | string> | null
    vagas_mais_disputadas?: { titulo?: string | null; empresa?: string | null; total?: number | string | null }[] | null
}

export type RespostaPainel = {
    talent_bank: {
        total: number
        por_status: Record<string, number>
        primeiro_emprego: number
        com_experiencia: number
        total_com_skills: number
    }
    areas: { name: string; value: number }[]
    escolaridade: { name: string; value: number }[]
    vagas: { total: number; por_status: Record<string, number> }
    candidaturas: { total: number; por_status: Record<string, number> }
    vagas_mais_disputadas: { titulo: string; empresa: string; total: number }[]
}

function numero(v: unknown): number {
    const n = Number(v)
    return Number.isFinite(n) ? n : 0
}

function mapaNumerico(m: Record<string, number | string> | null | undefined): Record<string, number> {
    const saida: Record<string, number> = {}
    for (const [chave, valor] of Object.entries(m ?? {})) saida[chave] = numero(valor)
    return saida
}

function soma(m: Record<string, number>): number {
    return Object.values(m).reduce((a, b) => a + b, 0)
}

export function montarRespostaPainel(agregados: AgregadosPainel | null | undefined): RespostaPainel {
    const a = agregados ?? {}

    const tbPorStatus = mapaNumerico(a.tb_por_status)
    const totalComSkills = numero(a.tb_com_skills)
    const primeiroEmprego = numero(a.tb_primeiro_emprego)

    // Mesmo tratamento de antes: ordenar por total, top 8, nome cortado no primeiro "(".
    const areas = Object.entries(mapaNumerico(a.tb_por_area))
        .sort((x, y) => y[1] - x[1])
        .slice(0, 8)
        .map(([name, value]) => ({ name: name.split("(")[0].trim(), value }))

    // Mesmo tratamento de antes: ordenar por total, top 11 (HF37-04).
    const escolaridade = Object.entries(mapaNumerico(a.tb_por_escolaridade))
        .sort((x, y) => y[1] - x[1])
        .slice(0, 11)
        .map(([name, value]) => ({ name, value }))

    const vagasPorStatus = mapaNumerico(a.vagas_por_status)
    const candPorStatus = mapaNumerico(a.cand_por_status)

    const vagasMaisDisputadas = (a.vagas_mais_disputadas ?? []).map(v => ({
        titulo: v?.titulo ?? "Vaga sem título",
        empresa: v?.empresa ?? "Empresa não informada",
        total: numero(v?.total),
    }))

    return {
        talent_bank: {
            total: soma(tbPorStatus),
            por_status: tbPorStatus,
            primeiro_emprego: primeiroEmprego,
            com_experiencia: totalComSkills - primeiroEmprego,
            total_com_skills: totalComSkills,
        },
        areas,
        escolaridade,
        vagas: { total: soma(vagasPorStatus), por_status: vagasPorStatus },
        candidaturas: { total: soma(candPorStatus), por_status: candPorStatus },
        vagas_mais_disputadas: vagasMaisDisputadas,
    }
}
