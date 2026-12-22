import { NextResponse, type NextRequest } from "next/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { exigirPermissao } from "@/lib/rbac/exigir-permissao-servidor"
import { NumeroFlyerNaoConfiguradoErro } from "@/lib/empregabilidade/flyer/dados-vaga"
import { FlyerNaoCabeErro } from "@/lib/empregabilidade/flyer/layout"
import { lerConfigFlyer, lerUnidadesFlyer, lerVagaFlyer } from "@/lib/empregabilidade/flyer/leituras-servidor"
import { TAMANHOS, type TamanhoFlyer } from "@/lib/empregabilidade/flyer/medidas"
import { ConteudoFlyerInvalidoErro, renderizarFlyer } from "@/lib/empregabilidade/flyer/renderizar"

// S-EMP-FLY-02 (AC14): prévia do flyer, sempre do estado salvo. Não grava nada nem registra evento.
// Ordem: permissão → flyer pelo client da sessão (RLS `epm_flyer_ver` + dono da vaga, D22) → só então o
// client admin, para a vaga, a configuração, as unidades e a logo (AC16).

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const BUCKET = "empregabilidade-flyers"
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SEM_CACHE = { "Cache-Control": "no-store" }

function erro(mensagem: string, status: number) {
    return NextResponse.json({ error: mensagem }, { status, headers: SEM_CACHE })
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    const permissao = await exigirPermissao("epm_flyer_ver")
    if (!permissao.ok) {
        permissao.resposta.headers.set("Cache-Control", "no-store")
        return permissao.resposta
    }

    const tamanho = request.nextUrl.searchParams.get("tamanho")
    if (!tamanho || !(TAMANHOS as readonly string[]).includes(tamanho)) {
        return erro("Tamanho inválido. Use retrato ou vertical.", 400)
    }

    const { id } = await params
    if (!UUID.test(id)) return erro("Flyer não encontrado.", 404)

    const { data: flyer, error: erroFlyer } = await permissao.supabase
        .from("empregabilidade_flyers")
        .select("id, vaga_id, conteudo, logo_path, excluido_em")
        .eq("id", id)
        .maybeSingle()
    if (erroFlyer) {
        console.error("[flyer/previa] falha ao ler o flyer:", erroFlyer.message)
        return erro("Não foi possível carregar o flyer.", 500)
    }
    if (!flyer || flyer.excluido_em) return erro("Flyer não encontrado.", 404)

    try {
        const admin = createAdminClient()
        const [vagaEmpresa, config, unidades] = await Promise.all([lerVagaFlyer(admin, flyer.vaga_id), lerConfigFlyer(admin), lerUnidadesFlyer(admin)])
        if (!vagaEmpresa) return erro("Flyer não encontrado.", 404)

        let logo: Uint8Array | null = null
        if (flyer.logo_path) {
            const { data: arquivo, error: erroLogo } = await admin.storage.from(BUCKET).download(flyer.logo_path)
            if (erroLogo || !arquivo) throw new Error(`Falha ao ler a logo: ${erroLogo?.message ?? "arquivo vazio"}`)
            logo = new Uint8Array(await arquivo.arrayBuffer())
        }

        const png = await renderizarFlyer({
            vaga: vagaEmpresa.vaga,
            empresa: vagaEmpresa.empresa,
            unidades,
            conteudo: flyer.conteudo,
            logo,
            numero: config.numero,
            tamanho: tamanho as TamanhoFlyer,
        })
        return new NextResponse(Buffer.from(png), { status: 200, headers: { "Content-Type": "image/png", ...SEM_CACHE } })
    } catch (e) {
        // Problemas de conteúdo ou de configuração voltam com a mensagem clara; o resto é falha interna.
        if (e instanceof ConteudoFlyerInvalidoErro || e instanceof FlyerNaoCabeErro || e instanceof NumeroFlyerNaoConfiguradoErro) {
            return erro(e.message, 422)
        }
        console.error("[flyer/previa] falha ao gerar a prévia:", e)
        return erro("Não foi possível gerar a prévia do flyer.", 500)
    }
}
