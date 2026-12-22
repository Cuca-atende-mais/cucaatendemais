import { NextResponse } from "next/server"
import { isDeveloperEmail } from "@/lib/auth/developers"
import { lerVagasAbertas } from "@/lib/empregabilidade/flyer/leituras-servidor"
import { erroFlyer } from "@/lib/empregabilidade/flyer/regras-rotas"
import { exigirPermissao } from "@/lib/rbac/exigir-permissao-servidor"
import { createAdminClient } from "@/lib/supabase/admin"

// S-EMP-FLY-03 (AC3, AC14): vagas e seleções abertas que o logado liberou (D22); Developer recebe todas.

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function GET() {
    const permissao = await exigirPermissao("epm_flyer_criar")
    if (!permissao.ok) return permissao.resposta
    const { user } = permissao
    try {
        const vagas = await lerVagasAbertas(createAdminClient(), isDeveloperEmail(user.email) ? null : user.id)
        return NextResponse.json({ vagas }, { headers: { "Cache-Control": "no-store" } })
    } catch (e) {
        console.error("[flyer/vagas-abertas] falha:", e)
        return erroFlyer("Não foi possível carregar as vagas abertas.", 500)
    }
}
