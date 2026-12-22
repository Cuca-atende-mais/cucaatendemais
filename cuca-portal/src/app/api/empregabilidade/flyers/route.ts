import { NextResponse, type NextRequest } from "next/server"
import { isDeveloperEmail } from "@/lib/auth/developers"
import { nomeEmpresaInicial } from "@/lib/empregabilidade/flyer/dados-vaga"
import { gerarCopy } from "@/lib/empregabilidade/flyer/ia"
import { lerConfigFlyer, lerResumosVagas, lerVagaFlyer } from "@/lib/empregabilidade/flyer/leituras-servidor"
import { PROMPT_VERSAO } from "@/lib/empregabilidade/flyer/prompt"
import { erroDaFuncao, erroFlyer, limiteDiarioAtingido, MSG_IA_FALHOU, UUID_FLYER } from "@/lib/empregabilidade/flyer/regras-rotas"
import type { FlyerDaLista } from "@/lib/empregabilidade/flyer/tela"
import { exigirPermissao } from "@/lib/rbac/exigir-permissao-servidor"
import { createAdminClient } from "@/lib/supabase/admin"

// S-EMP-FLY-04 (AC1): cria o flyer com a copy escrita pela IA. Tudo que pode recusar o pedido é conferido antes
// da chamada paga. O client admin só lê apoio e grava consumo; o flyer é gravado pela sessão.

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const PAGINA = 1000

// S-EMP-FLY-03 (AC2, AC14): lista. Os flyers vêm pela sessão (a RLS aplica `epm_flyer_ver` e o dono da vaga, D22);
// o admin só completa número, título e tipo das vagas desses flyers.
export async function GET() {
    const permissao = await exigirPermissao("epm_flyer_ver")
    if (!permissao.ok) return permissao.resposta

    try {
        const linhas: (Omit<FlyerDaLista, "vaga"> & { vaga_id: string })[] = []
        for (let inicio = 0; ; inicio += PAGINA) {
            const { data, error } = await permissao.supabase
                .from("empregabilidade_flyers")
                .select("id, vaga_id, status, nome_empresa:conteudo->>nome_empresa, criado_por_nome, criado_em, finalizado_por_nome, finalizado_em")
                .is("excluido_em", null)
                .order("criado_em", { ascending: false })
                .order("id")
                .range(inicio, inicio + PAGINA - 1)
            if (error) throw new Error(`Falha ao ler os flyers: ${error.message}`)
            linhas.push(...((data ?? []) as unknown as typeof linhas))
            if (!data || data.length < PAGINA) break
        }
        const vagas = linhas.length > 0 ? await lerResumosVagas(createAdminClient(), linhas.map(l => l.vaga_id)) : new Map()
        const flyers: FlyerDaLista[] = linhas.map(({ vaga_id, ...l }) => ({ ...l, vaga: vagas.get(vaga_id) ?? null }))
        return NextResponse.json({ flyers }, { headers: { "Cache-Control": "no-store" } })
    } catch (e) {
        console.error("[flyer/lista] falha:", e)
        return erroFlyer("Não foi possível carregar os flyers.", 500)
    }
}

export async function POST(request: NextRequest) {
    const permissao = await exigirPermissao("epm_flyer_criar")
    if (!permissao.ok) return permissao.resposta
    const { supabase, user } = permissao

    const corpo = await request.json().catch(() => null)
    const vagaId = corpo?.vaga_id
    if (typeof vagaId !== "string" || !UUID_FLYER.test(vagaId)) return erroFlyer("Informe a vaga ou seleção.", 400)

    try {
        const admin = createAdminClient()
        const lida = await lerVagaFlyer(admin, vagaId)
        if (!lida) return erroFlyer("Vaga não encontrada.", 404)
        const { vaga, empresa } = lida
        // A leitura com o admin passa por cima da RLS: o dono da vaga (D22) é conferido aqui, e de novo na função.
        const developer = isDeveloperEmail(user.email)
        if (!developer && vaga.liberada_por_usuario !== user.id) return erroFlyer("Só quem liberou esta vaga pode criar o flyer", 403)
        if (vaga.status !== "aberta") return erroFlyer("Esta vaga ou seleção não está aberta", 409)
        const nomeEmpresa = nomeEmpresaInicial(empresa.nome)
        if (!nomeEmpresa) return erroFlyer("A empresa desta vaga está sem nome no cadastro.", 422)

        const config = await lerConfigFlyer(admin)
        if (!developer && (await limiteDiarioAtingido(supabase, config))) return erroFlyer("Limite de gerações de hoje atingido", 429)

        const ia = await gerarCopy({ admin, config, vaga, nomeEmpresa })
        if (!ia.ok) return erroFlyer(MSG_IA_FALHOU, 502)

        const { data, error } = await supabase.rpc("emp_flyer_criar", {
            p_vaga_id: vagaId,
            p_conteudo: ia.conteudo,
            p_detalhe: { modelo: ia.modelo, prompt_versao: PROMPT_VERSAO },
        })
        if (error) {
            const conhecido = erroDaFuncao(error)
            if (conhecido) return conhecido
            throw new Error(`emp_flyer_criar: ${error.message}`)
        }
        return NextResponse.json({ id: (data as { id: string }).id }, { status: 201, headers: { "Cache-Control": "no-store" } })
    } catch (e) {
        console.error("[flyer/criar] falha:", e)
        return erroFlyer("Não foi possível criar o flyer.", 500)
    }
}
