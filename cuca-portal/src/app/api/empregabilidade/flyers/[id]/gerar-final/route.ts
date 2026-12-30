import { NextResponse, type NextRequest } from "next/server"
import type { SupabaseClient } from "@supabase/supabase-js"
import { apagarArquivos, BUCKET_FLYERS } from "@/lib/empregabilidade/flyer/arquivos-servidor"
import { nomeUnidadeFlyer, NumeroFlyerNaoConfiguradoErro } from "@/lib/empregabilidade/flyer/dados-vaga"
import { FlyerNaoCabeErro } from "@/lib/empregabilidade/flyer/layout"
import { lerConfigFlyer, lerUnidadesFlyer, lerVagaFlyer } from "@/lib/empregabilidade/flyer/leituras-servidor"
import { TAMANHOS, type TamanhoFlyer } from "@/lib/empregabilidade/flyer/medidas"
import { erroDaFuncao, erroFlyer, MSG_FLYER_MUDOU, UUID_FLYER } from "@/lib/empregabilidade/flyer/regras-rotas"
import { ConteudoFlyerInvalidoErro, renderizarFlyer } from "@/lib/empregabilidade/flyer/renderizar"
import { exigirPermissao } from "@/lib/rbac/exigir-permissao-servidor"
import { createAdminClient } from "@/lib/supabase/admin"

// S-EMP-FLY-05 (AC1, AC2): gera os 2 PNGs e só então marca o flyer como final. A função do banco recusa se o flyer
// mudou desde a leitura ou se os PNGs não são mais novos que o texto.

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

type FlyerLido = { id: string; vaga_id: string; conteudo: unknown; logo_path: string | null; atualizado_em: string; excluido_em: string | null }

/** Pela sessão: a RLS aplica o dono da vaga (D22). */
async function lerFlyer(supabase: SupabaseClient, id: string): Promise<FlyerLido | null> {
    const { data, error } = await supabase
        .from("empregabilidade_flyers")
        .select("id, vaga_id, conteudo, logo_path, atualizado_em, excluido_em")
        .eq("id", id)
        .maybeSingle()
    if (error) throw new Error(`Falha ao ler o flyer: ${error.message}`)
    return data && !data.excluido_em ? (data as FlyerLido) : null
}

export async function POST(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    const permissao = await exigirPermissao("epm_flyer_finalizar")
    if (!permissao.ok) return permissao.resposta
    const { supabase } = permissao

    const { id } = await params
    if (!UUID_FLYER.test(id)) return erroFlyer("Flyer não encontrado.", 404)

    try {
        const flyer = await lerFlyer(supabase, id)
        if (!flyer) return erroFlyer("Flyer não encontrado.", 404)

        const admin = createAdminClient()
        const [lida, config, unidades] = await Promise.all([lerVagaFlyer(admin, flyer.vaga_id), lerConfigFlyer(admin), lerUnidadesFlyer(admin)])
        if (!lida) return erroFlyer("Flyer não encontrado.", 404)
        const { vaga, empresa } = lida

        let logo: Uint8Array | null = null
        if (flyer.logo_path) {
            const { data, error } = await admin.storage.from(BUCKET_FLYERS).download(flyer.logo_path)
            if (error || !data) throw new Error(`Falha ao ler a logo: ${error?.message ?? "arquivo vazio"}`)
            logo = new Uint8Array(await data.arrayBuffer())
        }

        // `renderizarFlyer` valida a copy e o número antes de desenhar. Um por vez, para não somar a memória dos dois.
        const pngs: { tamanho: TamanhoFlyer; png: Uint8Array }[] = []
        for (const tamanho of TAMANHOS) {
            pngs.push({ tamanho, png: await renderizarFlyer({ vaga, empresa, unidades, conteudo: flyer.conteudo, logo, numero: config.numero, tamanho }) })
        }

        // O caminho dos finais é fixo: sem reler aqui, uma geração atrasada gravaria a imagem do texto antigo por cima
        // da de quem ajustou e gerou o final nesse meio tempo.
        const atual = await lerFlyer(supabase, id)
        if (!atual) return erroFlyer("Flyer não encontrado.", 404)
        if (atual.atualizado_em !== flyer.atualizado_em) return erroFlyer(MSG_FLYER_MUDOU, 409)

        const arquivos: Partial<Record<TamanhoFlyer, string>> = {}
        for (const { tamanho, png } of pngs) {
            const caminho = `${flyer.id}/final/${tamanho}.png`
            // Sem cache: o mesmo caminho recebe outra imagem no próximo "Gerar final".
            const { error } = await admin.storage.from(BUCKET_FLYERS).upload(caminho, png, { contentType: "image/png", upsert: true, cacheControl: "0" })
            if (error) throw new Error(`Falha ao gravar ${caminho}: ${error.message}`)
            arquivos[tamanho] = caminho
        }

        const { error } = await supabase.rpc("emp_flyer_gerar_final", {
            p_flyer_id: flyer.id,
            p_arquivos: arquivos,
            p_dados_vaga: { vaga, empresa, unidade: nomeUnidadeFlyer(vaga, unidades) },
            p_atualizado_em: flyer.atualizado_em,
        })
        if (error) {
            // Excluído durante a geração: a limpeza da exclusão já passou, então estes arquivos ficariam órfãos.
            if (error.code === "P0002") await apagarArquivos(admin, Object.values(arquivos))
            const conhecido = erroDaFuncao(error)
            if (conhecido) return conhecido
            throw new Error(`emp_flyer_gerar_final: ${error.message}`)
        }
        return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } })
    } catch (e) {
        if (e instanceof ConteudoFlyerInvalidoErro || e instanceof FlyerNaoCabeErro || e instanceof NumeroFlyerNaoConfiguradoErro) {
            return erroFlyer(e.message, 422)
        }
        console.error("[flyer/gerar-final] falha:", e)
        return erroFlyer("Não foi possível gerar o flyer final. Tente de novo.", 500)
    }
}
