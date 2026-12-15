// Edição completa de vaga/seleção pela equipe (permissão `epm_*_editar_completa`).
// A tela manda ao banco só os campos que de fato mudaram: um campo que a empresa digitou e ninguém
// tocou nunca é regravado (evita reescrever carga horária em texto livre, contrato "CLT" virar
// "clt", etc.).

export type ValorCampo = string | number | boolean | null | undefined

// Texto vazio e só espaços viram null; números e booleanos passam como estão.
export function normalizarValor(v: ValorCampo): string | number | boolean | null {
    if (v === undefined || v === null) return null
    if (typeof v === "string") {
        const t = v.trim()
        return t === "" ? null : t
    }
    return v
}

// Inteiro positivo a partir do que veio do formulário; vazio ou inválido vira null.
export function inteiroOuNull(v: string | number | null | undefined): number | null {
    if (v === null || v === undefined || v === "") return null
    const n = typeof v === "number" ? v : parseInt(String(v), 10)
    return Number.isFinite(n) && n > 0 ? n : null
}

// Compara o valor atual de cada campo com o original e devolve só o que mudou, já normalizado.
export function camposAlterados(
    original: Record<string, ValorCampo>,
    atual: Record<string, ValorCampo>,
): Record<string, string | number | boolean | null> {
    const diff: Record<string, string | number | boolean | null> = {}
    for (const chave of Object.keys(atual)) {
        const novo = normalizarValor(atual[chave])
        const antigo = normalizarValor(original[chave])
        if (novo !== antigo) diff[chave] = novo
    }
    return diff
}

// Lista de opções de um select que sempre inclui o valor já gravado: vaga antiga ou criada por outro
// formulário pode ter valor fora da lista (ex.: "CLT" × "clt"), e ele precisa continuar aparecendo.
export function opcoesComAtual(opcoes: readonly string[], atual: string | null | undefined): string[] {
    const v = (atual ?? "").trim()
    if (!v || opcoes.includes(v)) return [...opcoes]
    return [v, ...opcoes]
}

// Título automático da seleção acompanha a empresa (mesma regra da criação em /api/empregabilidade/selecao).
export function tituloSelecao(nomeEmpresa: string): string {
    return `Processo Seletivo — ${nomeEmpresa}`
}
