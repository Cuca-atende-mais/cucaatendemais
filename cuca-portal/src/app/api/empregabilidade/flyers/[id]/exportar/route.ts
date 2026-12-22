import { NextResponse, type NextRequest } from "next/server"
import { BUCKET_FLYERS } from "@/lib/empregabilidade/flyer/arquivos-servidor"
import { lerResumosVagas } from "@/lib/empregabilidade/flyer/leituras-servidor"
import { TAMANHOS, type TamanhoFlyer } from "@/lib/empregabilidade/flyer/medidas"
import { erroDaFuncao, erroFlyer, MSG_NAO_FINAL, UUID_FLYER } from "@/lib/empregabilidade/flyer/regras-rotas"
import { nomeArquivoFlyer } from "@/lib/empregabilidade/flyer/tela"
import { exigirPermissao } from "@/lib/rbac/exigir-permissao-servidor"
import { createAdminClient } from "@/lib/supabase/admin"

// S-EMP-FLY-05 (AC3): link de 60 s para baixar um PNG final. O link só é entregue depois de o download ser registrado
// (D8); é criado antes do registro para uma falha do storage não deixar no histórico um download que não houve.

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const TTL_SEGUNDOS = 60

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    const permissao = await exigirPermissao("epm_flyer_exportar")
    if (!permissao.ok) return permissao.resposta
    const { supabase } = permissao

    const tamanho = request.nextUrl.searchParams.get("tamanho") as TamanhoFlyer | null
    if (!tamanho || !TAMANHOS.includes(tamanho)) return erroFlyer("Tamanho inválido. Use retrato ou vertical.", 400)
    const { id } = await params
    if (!UUID_FLYER.test(id)) return erroFlyer("Flyer não encontrado.", 404)

    try {
        const { data: flyer, error: erroLeitura } = await supabase
            .from("empregabilidade_flyers")
            .select("id, vaga_id, status, arquivos, excluido_em")
            .eq("id", id)
            .maybeSingle()
        if (erroLeitura) throw new Error(`Falha ao ler o flyer: ${erroLeitura.message}`)
        if (!flyer || flyer.excluido_em) return erroFlyer("Flyer não encontrado.", 404)
        if (flyer.status !== "final") return erroFlyer(MSG_NAO_FINAL, 409)
        const caminho = (flyer.arquivos as Partial<Record<TamanhoFlyer, string>> | null)?.[tamanho]
        if (!caminho) throw new Error(`Flyer final sem o arquivo ${tamanho}`)

        const admin = createAdminClient()
        const vaga = (await lerResumosVagas(admin, [flyer.vaga_id])).get(flyer.vaga_id)
        const { data: link, error: erroLink } = await admin.storage
            .from(BUCKET_FLYERS)
            .createSignedUrl(caminho, TTL_SEGUNDOS, { download: nomeArquivoFlyer(vaga?.numero_vaga ?? null, tamanho) })
        if (erroLink || !link?.signedUrl) throw new Error(`Falha ao criar o link: ${erroLink?.message ?? "sem link"}`)

        const { error } = await supabase.rpc("emp_flyer_registrar_exportacao", { p_flyer_id: flyer.id, p_tamanho: tamanho })
        if (error) {
            const conhecido = erroDaFuncao(error)
            if (conhecido) return conhecido
            throw new Error(`emp_flyer_registrar_exportacao: ${error.message}`)
        }
        return NextResponse.json({ url: link.signedUrl }, { headers: { "Cache-Control": "no-store" } })
    } catch (e) {
        console.error("[flyer/exportar] falha:", e)
        return erroFlyer("Não foi possível baixar o flyer. Tente de novo.", 500)
    }
}
