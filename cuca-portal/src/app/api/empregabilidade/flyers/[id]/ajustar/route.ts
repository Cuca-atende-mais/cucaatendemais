import { NextResponse, type NextRequest } from "next/server"
import { isDeveloperEmail } from "@/lib/auth/developers"
import type { ConteudoFlyer } from "@/lib/empregabilidade/flyer/conteudo"
import { nomeEmpresaInicial } from "@/lib/empregabilidade/flyer/dados-vaga"
import { gerarCopy, modeloDoFlyer, precoDoModelo } from "@/lib/empregabilidade/flyer/ia"
import { lerConfigFlyer, lerVagaFlyer } from "@/lib/empregabilidade/flyer/leituras-servidor"
import { erroDaFuncao, erroFlyer, limiteDiarioAtingido, MSG_IA_FALHOU, MSG_TETO, tetoAjustes, UUID_FLYER } from "@/lib/empregabilidade/flyer/regras-rotas"
import { exigirPermissao } from "@/lib/rbac/exigir-permissao-servidor"
import { createAdminClient } from "@/lib/supabase/admin"

// S-EMP-FLY-04 (AC4): ajusta a copy por um pedido em texto. O flyer é lido pela sessão, e a RLS aplica o dono da
// vaga (D22). O custo de toda chamada entra no teto do flyer (D21), mesmo quando o ajuste falha.

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const PEDIDO_MAX = 300

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    const permissao = await exigirPermissao("epm_flyer_ajustar")
    if (!permissao.ok) return permissao.resposta
    const { supabase, user } = permissao

    const { id } = await params
    if (!UUID_FLYER.test(id)) return erroFlyer("Flyer não encontrado.", 404)
    const corpo = await request.json().catch(() => null)
    const pedido = typeof corpo?.pedido === "string" ? corpo.pedido.trim() : ""
    if (!pedido) return erroFlyer("Escreva o que você quer ajustar.", 400)
    if (pedido.length > PEDIDO_MAX) return erroFlyer(`O pedido pode ter no máximo ${PEDIDO_MAX} caracteres.`, 400)

    const somarCusto = async (custo: number) => {
        if (custo <= 0) return
        const { error } = await supabase.rpc("emp_flyer_somar_custo_ajuste", { p_flyer_id: id, p_custo_usd: custo })
        if (error) console.error("[flyer/ajustar] falha ao somar o custo do ajuste:", error.message)
    }

    try {
        const { data: flyer, error: erroLeitura } = await supabase
            .from("empregabilidade_flyers")
            .select("id, vaga_id, conteudo, custo_ajustes_usd, excluido_em")
            .eq("id", id)
            .maybeSingle()
        if (erroLeitura) throw new Error(`Falha ao ler o flyer: ${erroLeitura.message}`)
        if (!flyer || flyer.excluido_em) return erroFlyer("Flyer não encontrado.", 404)

        const admin = createAdminClient()
        const [config, lida] = await Promise.all([lerConfigFlyer(admin), lerVagaFlyer(admin, flyer.vaga_id)])
        if (!lida) return erroFlyer("Flyer não encontrado.", 404)

        const developer = isDeveloperEmail(user.email)
        if (!developer) {
            if (await limiteDiarioAtingido(supabase, config)) return erroFlyer("Limite de gerações de hoje atingido", 429)
            if (Number(flyer.custo_ajustes_usd) >= tetoAjustes(config)) return erroFlyer(MSG_TETO, 409)
        }
        // Vale também para Developer: sem preço, o custo do ajuste não pode ser gravado.
        if (!precoDoModelo(modeloDoFlyer(config), config.precos)) {
            const { error } = await supabase.rpc("emp_flyer_alertar_modelo_sem_preco", { p_flyer_id: id })
            if (error) console.error("[flyer/ajustar] falha ao alertar modelo sem preço:", error.message)
            return erroFlyer("Ajuste indisponível no momento. O Developer foi avisado.", 503)
        }

        const ia = await gerarCopy({
            admin,
            config,
            vaga: lida.vaga,
            nomeEmpresa: nomeEmpresaInicial(lida.empresa.nome),
            ajuste: { copyAtual: flyer.conteudo as ConteudoFlyer, pedido },
        })
        if (!ia.ok) {
            await somarCusto(ia.custoUsd)
            return erroFlyer(MSG_IA_FALHOU, 502)
        }

        const { data, error } = await supabase.rpc("emp_flyer_ajustar", {
            p_flyer_id: id,
            p_conteudo: ia.conteudo,
            p_pedido: pedido,
            p_custo_usd: ia.custoUsd,
        })
        if (error) {
            const conhecido = erroDaFuncao(error)
            if (conhecido) return conhecido
            await somarCusto(ia.custoUsd)
            throw new Error(`emp_flyer_ajustar: ${error.message}`)
        }
        if ((data as { limite_atingido: boolean }).limite_atingido) return erroFlyer(MSG_TETO, 409)
        return NextResponse.json({ conteudo: ia.conteudo }, { headers: { "Cache-Control": "no-store" } })
    } catch (e) {
        console.error("[flyer/ajustar] falha:", e)
        return erroFlyer("Não foi possível ajustar o flyer.", 500)
    }
}
