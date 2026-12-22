import type { SupabaseClient } from "@supabase/supabase-js"
import type { EmpresaFlyer, UnidadeFlyer, VagaFlyer } from "./dados-vaga"

// S-EMP-FLY-02 (AC16): leituras do flyer que precisam do client admin. Só as contas Developer leem
// `system_config` pela sessão, e a RLS de `vagas` esconde a vaga de quem é de outra unidade sem
// `empreg_vagas`. Sem este módulo, o flyer funcionaria só para Developer.
//
// Regra: a rota cria o client admin SÓ DEPOIS de `exigirPermissao` e de ler o flyer com o client da sessão
// (que aplica a RLS do flyer, inclusive o dono da vaga, D22). Este módulo não escreve nada.

export const CHAVES_CONFIG_FLYER = [
    "empregabilidade_numero_divulgacao",
    "empregabilidade_flyer_ia_limite_diario",
    "empregabilidade_flyer_limite_ajustes_usd",
    "empregabilidade_flyer_modelo",
    "openai_precos_usd_por_milhao",
] as const

export type ConfigFlyer = {
    numero: string | null
    limiteDiario: number | null
    limiteAjustesUsd: number | null
    modelo: string | null
    /** Tabela de preços por modelo, como está em `openai_precos_usd_por_milhao`. */
    precos: Record<string, unknown> | null
}

function numeroOuNulo(valor: string | undefined): number | null {
    if (valor === undefined || valor.trim() === "") return null
    const n = Number(valor.trim())
    return Number.isFinite(n) ? n : null
}

export async function lerConfigFlyer(admin: SupabaseClient): Promise<ConfigFlyer> {
    const { data, error } = await admin.from("system_config").select("chave, valor").in("chave", [...CHAVES_CONFIG_FLYER])
    if (error) throw new Error(`Falha ao ler a configuração do flyer: ${error.message}`)
    const valores = new Map<string, string>()
    for (const linha of (data ?? []) as { chave: string; valor: string | null }[]) {
        if (linha.valor !== null) valores.set(linha.chave, linha.valor)
    }
    let precos: Record<string, unknown> | null = null
    const precosTexto = valores.get("openai_precos_usd_por_milhao")
    if (precosTexto) {
        try {
            const p = JSON.parse(precosTexto)
            precos = p && typeof p === "object" && !Array.isArray(p) ? p : null
        } catch {
            precos = null
        }
    }
    return {
        numero: valores.get("empregabilidade_numero_divulgacao")?.trim() || null,
        limiteDiario: numeroOuNulo(valores.get("empregabilidade_flyer_ia_limite_diario")),
        limiteAjustesUsd: numeroOuNulo(valores.get("empregabilidade_flyer_limite_ajustes_usd")),
        modelo: valores.get("empregabilidade_flyer_modelo")?.trim() || null,
        precos,
    }
}

// Só as colunas que o flyer usa (esta story e a 04, AC2).
const COLUNAS_VAGA =
    "id, numero_vaga, tipo, status, titulo, tipo_contrato, salario, carga_horaria, beneficios, faixa_etaria, total_vagas, " +
    "unidade_cuca, unidade_tratamento, cargos_lista, datas_selecao, data_selecao_prevista, liberada_por_usuario, empresa_id, " +
    "descricao, requisitos, escolaridade_minima, pcd_vaga, pcd_tipo, observacoes_selecao"

export type VagaComEmpresa = { vaga: VagaFlyer; empresa: EmpresaFlyer }

export async function lerVagaFlyer(admin: SupabaseClient, vagaId: string): Promise<VagaComEmpresa | null> {
    const { data: vaga, error } = await admin.from("vagas").select(COLUNAS_VAGA).eq("id", vagaId).maybeSingle()
    if (error) throw new Error(`Falha ao ler a vaga do flyer: ${error.message}`)
    if (!vaga) return null
    const v = vaga as unknown as VagaFlyer
    let empresa: EmpresaFlyer = { nome: null, nome_fantasia: null }
    if (v.empresa_id) {
        const { data: e, error: erroEmpresa } = await admin.from("empresas").select("nome, nome_fantasia").eq("id", v.empresa_id).maybeSingle()
        if (erroEmpresa) throw new Error(`Falha ao ler a empresa do flyer: ${erroEmpresa.message}`)
        if (e) empresa = e as EmpresaFlyer
    }
    return { vaga: v, empresa }
}

export async function lerUnidadesFlyer(admin: SupabaseClient): Promise<UnidadeFlyer[]> {
    const { data, error } = await admin.from("unidades_cuca").select("id, nome")
    if (error) throw new Error(`Falha ao ler as unidades: ${error.message}`)
    return (data ?? []) as UnidadeFlyer[]
}
