import { NextResponse, type NextRequest } from "next/server"
import type { SupabaseClient } from "@supabase/supabase-js"
import { apagarArquivos, BUCKET_FLYERS } from "@/lib/empregabilidade/flyer/arquivos-servidor"
import { lerInfoImagem } from "@/lib/empregabilidade/flyer/imagem"
import { erroDaFuncao, erroFlyer, UUID_FLYER } from "@/lib/empregabilidade/flyer/regras-rotas"
import { LOGO_MAX_BYTES } from "@/lib/empregabilidade/flyer/tela"
import { exigirPermissao } from "@/lib/rbac/exigir-permissao-servidor"
import { createAdminClient } from "@/lib/supabase/admin"

// S-EMP-FLY-03 (AC5): envia ou remove a logo da empresa. O flyer é lido antes pela sessão: a RLS barra o de outro
// dono (D22) antes de qualquer upload, e a função devolve só a logo nova, então a anterior sai desta leitura.

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

type Contexto = { params: Promise<{ id: string }> }

const MSG_TAMANHO = "A logo pode ter no máximo 2 MB."
const MSG_TIPO = "Envie a logo em PNG ou JPG."
// Folga para os cabeçalhos do formulário em volta do arquivo.
const FOLGA_FORMULARIO = 64 * 1024
// Um PNG de 2 MB pode abrir em gigabytes de memória no render; nenhuma logo precisa de mais que isto.
const LADO_MAXIMO = 5000

async function lerFlyer(supabase: SupabaseClient, id: string): Promise<{ id: string; logo_path: string | null } | null> {
    if (!UUID_FLYER.test(id)) return null
    const { data, error } = await supabase.from("empregabilidade_flyers").select("id, logo_path, excluido_em").eq("id", id).maybeSingle()
    if (error) throw new Error(`Falha ao ler o flyer: ${error.message}`)
    return data && !data.excluido_em ? data : null
}

const sucesso = () => NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } })

export async function POST(request: NextRequest, { params }: Contexto) {
    const permissao = await exigirPermissao("epm_flyer_ajustar")
    if (!permissao.ok) return permissao.resposta
    const { supabase } = permissao

    try {
        const flyer = await lerFlyer(supabase, (await params).id)
        if (!flyer) return erroFlyer("Flyer não encontrado.", 404)

        if (Number(request.headers.get("content-length") ?? 0) > LOGO_MAX_BYTES + FOLGA_FORMULARIO) return erroFlyer(MSG_TAMANHO, 400)
        const arquivo = (await request.formData().catch(() => null))?.get("logo")
        if (!(arquivo instanceof File) || arquivo.size === 0) return erroFlyer("Escolha o arquivo da logo.", 400)
        if (arquivo.size > LOGO_MAX_BYTES) return erroFlyer(MSG_TAMANHO, 400)

        const bytes = new Uint8Array(await arquivo.arrayBuffer())
        const info = lerInfoImagem(bytes)
        if (!info || info.largura === 0 || info.altura === 0) return erroFlyer(MSG_TIPO, 400)
        if (info.largura > LADO_MAXIMO || info.altura > LADO_MAXIMO) return erroFlyer(`A logo pode ter no máximo ${LADO_MAXIMO} pixels de lado.`, 400)

        const admin = createAdminClient()
        const caminho = `${flyer.id}/logo/${Date.now()}.${info.mime === "image/png" ? "png" : "jpg"}`
        const { error: erroUpload } = await admin.storage.from(BUCKET_FLYERS).upload(caminho, bytes, { contentType: info.mime, upsert: false })
        if (erroUpload) throw new Error(`Falha ao gravar a logo: ${erroUpload.message}`)

        const { error } = await supabase.rpc("emp_flyer_definir_logo", { p_flyer_id: flyer.id, p_logo_path: caminho })
        if (error) {
            await apagarArquivos(admin, [caminho])
            const conhecido = erroDaFuncao(error)
            if (conhecido) return conhecido
            throw new Error(`emp_flyer_definir_logo: ${error.message}`)
        }
        if (flyer.logo_path) await apagarArquivos(admin, [flyer.logo_path])
        return sucesso()
    } catch (e) {
        console.error("[flyer/logo] falha ao enviar:", e)
        return erroFlyer("Não foi possível enviar a logo.", 500)
    }
}

export async function DELETE(_request: NextRequest, { params }: Contexto) {
    const permissao = await exigirPermissao("epm_flyer_ajustar")
    if (!permissao.ok) return permissao.resposta
    const { supabase } = permissao

    try {
        const flyer = await lerFlyer(supabase, (await params).id)
        if (!flyer) return erroFlyer("Flyer não encontrado.", 404)
        // Sem logo não há o que remover: chamar a função voltaria um flyer final para rascunho à toa.
        if (!flyer.logo_path) return sucesso()

        const { error } = await supabase.rpc("emp_flyer_definir_logo", { p_flyer_id: flyer.id, p_logo_path: null })
        if (error) {
            const conhecido = erroDaFuncao(error)
            if (conhecido) return conhecido
            throw new Error(`emp_flyer_definir_logo: ${error.message}`)
        }
        await apagarArquivos(createAdminClient(), [flyer.logo_path])
        return sucesso()
    } catch (e) {
        console.error("[flyer/logo] falha ao remover:", e)
        return erroFlyer("Não foi possível remover a logo.", 500)
    }
}
