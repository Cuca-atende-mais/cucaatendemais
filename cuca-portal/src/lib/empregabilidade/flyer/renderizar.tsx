import { readFile } from "node:fs/promises"
import path from "node:path"
import { ImageResponse } from "next/og"
import { validarConteudo, versaoDoTipo } from "./conteudo"
import { formatarTelefoneFlyer, montarDadosFlyer, type EmpresaFlyer, type UnidadeFlyer, type VagaFlyer } from "./dados-vaga"
import { dataUriImagem, lerInfoImagem } from "./imagem"
import { planejarFlyer } from "./layout"
import { MEDIDAS, type TamanhoFlyer } from "./medidas"
import { TemplateFlyer, type ImagemFlyer, type ImagensFlyer } from "./template"

// S-EMP-FLY-02 (AC13): a mesma função gera a prévia (rota GET .../previa) e os PNGs finais (05). O que se vê
// na tela é o que se baixa.
//
// Fontes e logos são lidas do disco. No container (output standalone) elas só existem porque o next.config
// inclui `src/assets/flyer/**` nas rotas do flyer (outputFileTracingIncludes, AC11).

export class ConteudoFlyerInvalidoErro extends Error {
    constructor(public erros: string[]) {
        super(`Conteúdo do flyer inválido: ${erros.join(" ")}`)
    }
}

const PASTA = path.join(process.cwd(), "src", "assets", "flyer")

type Recursos = {
    fontes: { name: string; data: Buffer; weight: 500 | 600 | 700; style: "normal" }[]
    emprega: ImagemFlyer
    redeCuca: ImagemFlyer
    prefeitura: ImagemFlyer
}

let recursos: Promise<Recursos> | null = null

async function imagemFixa(arquivo: string): Promise<ImagemFlyer> {
    const bytes = new Uint8Array(await readFile(path.join(PASTA, "logos", arquivo)))
    const info = lerInfoImagem(bytes)
    if (!info) throw new Error(`Logo do flyer inválida: ${arquivo}`)
    return { uri: dataUriImagem(bytes, info.mime), info }
}

function carregarRecursos(): Promise<Recursos> {
    recursos ??= (async () => {
        const fonte = async (arquivo: string, weight: 500 | 600 | 700) => ({
            name: "Fira Sans",
            data: await readFile(path.join(PASTA, "fonts", arquivo)),
            weight,
            style: "normal" as const,
        })
        const [medium, semibold, bold, emprega, redeCuca, prefeitura] = await Promise.all([
            fonte("FiraSans-Medium.ttf", 500),
            fonte("FiraSans-SemiBold.ttf", 600),
            fonte("FiraSans-Bold.ttf", 700),
            imagemFixa("emprega-mais.png"),
            imagemFixa("rede-cuca.png"),
            imagemFixa("prefeitura-fortaleza-juventude.png"),
        ])
        return { fontes: [medium, semibold, bold], emprega, redeCuca, prefeitura }
    })().catch(erro => {
        recursos = null
        throw erro
    })
    return recursos
}

export type EntradaRender = {
    vaga: VagaFlyer
    empresa: EmpresaFlyer
    unidades: UnidadeFlyer[]
    conteudo: unknown
    /** Bytes da logo enviada (PNG ou JPEG), ou null. */
    logo: Uint8Array | null
    /** Valor de `empregabilidade_numero_divulgacao`, como está na configuração. */
    numero: string | null
    tamanho: TamanhoFlyer
}

export async function renderizarFlyer({ vaga, empresa, unidades, conteudo, logo, numero, tamanho }: EntradaRender): Promise<Uint8Array> {
    const versao = versaoDoTipo(vaga.tipo)
    const validado = validarConteudo(conteudo, versao)
    if (!validado.ok) throw new ConteudoFlyerInvalidoErro(validado.erros)
    const numeroFormatado = formatarTelefoneFlyer(numero)

    let logoEmpresa: ImagemFlyer | null = null
    if (logo) {
        const info = lerInfoImagem(logo)
        if (!info) throw new Error("A logo da empresa não é PNG nem JPEG.")
        logoEmpresa = { uri: dataUriImagem(logo, info.mime), info }
    }

    const dados = montarDadosFlyer(vaga, empresa, unidades)
    const plano = planejarFlyer({ dados, conteudo: validado.conteudo, numero: numeroFormatado, tamanho, temLogo: !!logoEmpresa })
    const r = await carregarRecursos()
    const imagens: ImagensFlyer = { emprega: r.emprega, redeCuca: r.redeCuca, prefeitura: r.prefeitura, logoEmpresa }
    const { largura, altura } = MEDIDAS[tamanho]
    const resposta = new ImageResponse(<TemplateFlyer plano={plano} imagens={imagens} />, { width: largura, height: altura, fonts: r.fontes })
    return new Uint8Array(await resposta.arrayBuffer())
}
