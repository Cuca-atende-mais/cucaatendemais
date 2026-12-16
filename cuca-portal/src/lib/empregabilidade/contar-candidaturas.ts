/**
 * S-EMP-GES-14: total real de candidaturas por vaga/seleção (enviadas ou não à empresa).
 *
 * Conta no banco, pela função `emp_contar_candidaturas_por_vaga`, que devolve uma linha por vaga.
 * Antes a lista buscava uma linha por candidatura e contava no navegador, e o PostgREST corta toda
 * resposta em 1.000 linhas: vagas além desse corte apareciam com 0 ou com número parcial.
 * A função roda com as permissões de quem chama (RLS de `candidaturas` continua valendo).
 */

type ClienteRpc = {
    rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }>
}

/** Uma chamada só para as vagas da tela. Vaga sem candidatura não volta da função e fica fora do mapa (a tela mostra 0). */
export async function contarCandidaturasPorVaga(cliente: ClienteRpc, vagaIds: string[]): Promise<Record<string, number>> {
    if (vagaIds.length === 0) return {}
    const { data, error } = await cliente.rpc("emp_contar_candidaturas_por_vaga", { p_vaga_ids: vagaIds })
    if (error) {
        // A coluna mostra 0; a listagem não deixa de abrir por causa disso.
        console.error("[contar-candidaturas] Erro ao contar candidaturas:", error)
        return {}
    }
    const contagem: Record<string, number> = {}
    for (const linha of (data ?? []) as { vaga_id: string | null; total: number | string | null }[]) {
        if (!linha?.vaga_id || linha.total === null || linha.total === undefined) continue
        const total = Number(linha.total)
        if (Number.isFinite(total)) contagem[linha.vaga_id] = total
    }
    return contagem
}
