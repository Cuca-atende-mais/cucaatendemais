import type { SupabaseClient } from "@supabase/supabase-js"

// S-EMP-FLY-03: arquivos do flyer no bucket privado, sempre com o client admin e depois de a rota conferir a
// permissão e o dono da vaga. Apagar é limpeza: falha aqui vai para o log e não desfaz a ação já gravada.

export const BUCKET_FLYERS = "empregabilidade-flyers"
const PASTAS = ["logo", "final"] as const

export async function apagarArquivos(admin: SupabaseClient, caminhos: string[]): Promise<void> {
    if (caminhos.length === 0) return
    try {
        const { error } = await admin.storage.from(BUCKET_FLYERS).remove(caminhos)
        if (error) throw error
    } catch (e) {
        console.error(`[flyer/arquivos] falha ao apagar ${caminhos.join(", ")}:`, e)
    }
}

/** Tudo o que está em `{flyer_id}/`. A listagem do storage não entra nas subpastas, por isso uma por vez. */
export async function apagarArquivosDoFlyer(admin: SupabaseClient, flyerId: string): Promise<void> {
    for (const pasta of PASTAS) {
        try {
            const { data, error } = await admin.storage.from(BUCKET_FLYERS).list(`${flyerId}/${pasta}`, { limit: 1000 })
            if (error) throw error
            await apagarArquivos(admin, (data ?? []).map(a => `${flyerId}/${pasta}/${a.name}`))
        } catch (e) {
            console.error(`[flyer/arquivos] falha ao listar ${flyerId}/${pasta}:`, e)
        }
    }
}
