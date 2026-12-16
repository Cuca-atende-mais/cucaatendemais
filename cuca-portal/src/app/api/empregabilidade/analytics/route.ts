import { NextResponse } from "next/server"
import { createClient } from "@supabase/supabase-js"
import { createClient as createServerClient } from "@/lib/supabase/server"
import { montarRespostaPainel, type AgregadosPainel } from "@/lib/empregabilidade/painel-indicadores"

export async function GET() {
    // SEC-08: analytics de negócio exige usuário autenticado
    const supabaseAuth = await createServerClient()
    const { data: { user }, error: authError } = await supabaseAuth.auth.getUser()
    if (authError || !user) {
        return NextResponse.json({ error: "Não autorizado" }, { status: 401 })
    }

    const supabase = createClient(
        process.env.NEXT_PUBLIC_SUPABASE_URL!,
        process.env.SUPABASE_SERVICE_ROLE_KEY!
    )

    try {
        // S-EMP-GES-15: os agregados são contados no banco, na base inteira. Antes eram 7 buscas sem
        // paginação, cortadas em 1.000 linhas pelo PostgREST (talentos e candidaturas já passam disso).
        // A função só aceita a chave de serviço; o formato da resposta continua o mesmo.
        const { data, error } = await supabase.rpc("emp_painel_indicadores")
        if (error) {
            console.error("[analytics] emp_painel_indicadores erro Supabase:", error)
            return NextResponse.json({ error: error.message ?? "Erro ao calcular os indicadores" }, { status: 500 })
        }
        return NextResponse.json(montarRespostaPainel(data as AgregadosPainel | null))
    } catch (err) {
        console.error("[analytics] falha inesperada:", err)
        return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 })
    }
}
