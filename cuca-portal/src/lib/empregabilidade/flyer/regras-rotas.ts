import { NextResponse } from "next/server"
import type { SupabaseClient } from "@supabase/supabase-js"
import type { ConfigFlyer } from "./leituras-servidor"

// S-EMP-FLY-04 e 05: regras comuns às rotas do flyer.

export const UUID_FLYER = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const MSG_IA_FALHOU = "Não foi possível gerar o flyer agora. Tente de novo em instantes."
export const MSG_TETO = "O limite de ajustes deste flyer foi atingido. O texto anterior foi mantido."

export const MSG_FLYER_MUDOU = "O flyer mudou enquanto era gerado. Clique em Gerar final de novo."
export const MSG_NAO_FINAL = "Gere o flyer final antes de exportar"

// Reservas para chave ausente ou inválida: os valores decididos no épico (P4 e D21). O teto repete o do SQL.
const LIMITE_DIARIO_RESERVA = 30
const TETO_AJUSTES_RESERVA = 0.1

export function erroFlyer(mensagem: string, status: number) {
    return NextResponse.json({ error: mensagem }, { status, headers: { "Cache-Control": "no-store" } })
}

export function tetoAjustes(config: ConfigFlyer): number {
    return config.limiteAjustesUsd ?? TETO_AJUSTES_RESERVA
}

/** AC7: usos do dia pela função do banco, com o client da SESSÃO (com o admin, `auth.uid()` seria nulo). */
export async function limiteDiarioAtingido(supabase: SupabaseClient, config: ConfigFlyer): Promise<boolean> {
    const { data, error } = await supabase.rpc("emp_flyer_ia_usos_hoje")
    if (error || typeof data !== "number") throw new Error(`Falha ao ler os usos do dia: ${error?.message ?? "resposta inesperada"}`)
    return data >= (config.limiteDiario ?? LIMITE_DIARIO_RESERVA)
}

/** Erros das funções `emp_flyer_*`: a situação mudou entre a conferência da rota e a gravação. */
export function erroDaFuncao(error: { code?: string; message: string }): NextResponse | null {
    if (error.message.includes("vaga_de_outro_usuario")) return erroFlyer("Só quem liberou esta vaga pode criar o flyer", 403)
    if (error.code === "42501") return erroFlyer("Sem permissão para esta ação.", 403)
    if (error.message.includes("vaga_nao_aberta")) return erroFlyer("Esta vaga ou seleção não está aberta", 409)
    if (error.message.includes("flyer_mudou") || error.message.includes("imagens_desatualizadas")) return erroFlyer(MSG_FLYER_MUDOU, 409)
    if (error.message.includes("flyer_nao_final")) return erroFlyer(MSG_NAO_FINAL, 409)
    if (error.message.includes("vaga_nao_encontrada")) return erroFlyer("Vaga não encontrada.", 404)
    if (error.code === "P0002") return erroFlyer("Flyer não encontrado.", 404)
    return null
}
