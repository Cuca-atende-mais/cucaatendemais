import { NextResponse, type NextRequest } from "next/server"
import { apagarArquivosDoFlyer } from "@/lib/empregabilidade/flyer/arquivos-servidor"
import type { ConteudoFlyer } from "@/lib/empregabilidade/flyer/conteudo"
import { formatarTelefoneFlyer, NumeroFlyerNaoConfiguradoErro } from "@/lib/empregabilidade/flyer/dados-vaga"
import { lerConfigFlyer, lerResumosVagas } from "@/lib/empregabilidade/flyer/leituras-servidor"
import { erroDaFuncao, erroFlyer, UUID_FLYER } from "@/lib/empregabilidade/flyer/regras-rotas"
import type { FlyerDetalhe } from "@/lib/empregabilidade/flyer/tela"
import { exigirPermissao } from "@/lib/rbac/exigir-permissao-servidor"
import { createAdminClient } from "@/lib/supabase/admin"

// S-EMP-FLY-03: dados da página do flyer (AC14) e exclusão (AC6).

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

type Contexto = { params: Promise<{ id: string }> }

export async function GET(_request: NextRequest, { params }: Contexto) {
    const permissao = await exigirPermissao("epm_flyer_ver")
    if (!permissao.ok) return permissao.resposta

    const { id } = await params
    if (!UUID_FLYER.test(id)) return erroFlyer("Flyer não encontrado.", 404)

    try {
        // Pela sessão: a RLS aplica o dono da vaga (D22). Só depois o admin lê a vaga e o número.
        const { data: flyer, error } = await permissao.supabase
            .from("empregabilidade_flyers")
            .select("id, vaga_id, status, conteudo, logo_path, criado_por_nome, criado_em, atualizado_em, excluido_em")
            .eq("id", id)
            .maybeSingle()
        if (error) throw new Error(`Falha ao ler o flyer: ${error.message}`)
        if (!flyer || flyer.excluido_em) return erroFlyer("Flyer não encontrado.", 404)

        const admin = createAdminClient()
        const [config, vagas] = await Promise.all([lerConfigFlyer(admin), lerResumosVagas(admin, [flyer.vaga_id])])
        const vaga = vagas.get(flyer.vaga_id)
        if (!vaga) return erroFlyer("Flyer não encontrado.", 404)

        let numero: string | null = null
        try {
            numero = formatarTelefoneFlyer(config.numero)
        } catch (e) {
            // Sem número, a página abre do mesmo jeito; a prévia mostra o motivo.
            if (!(e instanceof NumeroFlyerNaoConfiguradoErro)) throw e
        }

        const detalhe: FlyerDetalhe = {
            id: flyer.id,
            status: flyer.status,
            conteudo: flyer.conteudo as ConteudoFlyer,
            tem_logo: !!flyer.logo_path,
            criado_por_nome: flyer.criado_por_nome,
            criado_em: flyer.criado_em,
            atualizado_em: flyer.atualizado_em,
            vaga,
            numero,
        }
        return NextResponse.json(detalhe, { headers: { "Cache-Control": "no-store" } })
    } catch (e) {
        console.error("[flyer/detalhe] falha:", e)
        return erroFlyer("Não foi possível carregar o flyer.", 500)
    }
}

export async function DELETE(_request: NextRequest, { params }: Contexto) {
    const permissao = await exigirPermissao("epm_flyer_excluir")
    if (!permissao.ok) return permissao.resposta

    const { id } = await params
    if (!UUID_FLYER.test(id)) return erroFlyer("Flyer não encontrado.", 404)

    try {
        // A função confere o dono da vaga e grava a exclusão com o evento. Os arquivos só saem depois.
        const { data, error } = await permissao.supabase.rpc("emp_flyer_excluir", { p_flyer_id: id })
        if (error) {
            const conhecido = erroDaFuncao(error)
            if (conhecido) return conhecido
            throw new Error(`emp_flyer_excluir: ${error.message}`)
        }
        await apagarArquivosDoFlyer(createAdminClient(), (data as { id: string }).id)
        return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } })
    } catch (e) {
        console.error("[flyer/excluir] falha:", e)
        return erroFlyer("Não foi possível excluir o flyer.", 500)
    }
}
