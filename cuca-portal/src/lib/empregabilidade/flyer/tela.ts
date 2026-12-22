import { normalizarBusca } from "@/lib/empregabilidade/feedback-lista"
import type { ConteudoFlyer } from "./conteudo"
import type { TamanhoFlyer } from "./medidas"

// S-EMP-FLY-03: tipos e regras das telas de flyers que não dependem do banco nem do servidor.

export type StatusFlyer = "rascunho" | "final"
export type ResumoVagaFlyer = { id: string; numero_vaga: number | null; titulo: string | null; tipo: string | null; status: string | null }

export type FlyerDaLista = {
    id: string
    status: StatusFlyer
    nome_empresa: string | null
    criado_por_nome: string
    criado_em: string
    finalizado_por_nome: string | null
    finalizado_em: string | null
    vaga: ResumoVagaFlyer | null
}

export type VagaAbertaFlyer = {
    id: string
    numero_vaga: number | null
    titulo: string | null
    tipo: string | null
    empresa: string | null
    unidade: string | null
}

export type FlyerDetalhe = {
    id: string
    status: StatusFlyer
    conteudo: ConteudoFlyer
    tem_logo: boolean
    criado_por_nome: string
    criado_em: string
    /** Muda a cada ajuste ou troca de logo: é a chave da prévia. */
    atualizado_em: string
    vaga: ResumoVagaFlyer
    /** Número do Emprega+ já formatado; null se não estiver configurado. */
    numero: string | null
}

export type EventoFlyer = { id: string; acao: string; usuario_nome: string; criado_em: string; detalhe: Record<string, unknown> | null }

export const PEDIDO_MAX = 300
export const LOGO_MAX_BYTES = 2 * 1024 * 1024

export const ROTULO_STATUS_FLYER: Record<StatusFlyer, string> = { rascunho: "Rascunho", final: "Final" }

export type TipoVagaFlyer = "vaga" | "selecao"

export function tipoDaVaga(tipo: string | null | undefined): TipoVagaFlyer {
    return tipo === "selecao_evento" ? "selecao" : "vaga"
}

export function rotuloTipo(tipo: string | null | undefined): string {
    return tipoDaVaga(tipo) === "selecao" ? "Seleção" : "Vaga"
}

export function urlDaVaga(vaga: Pick<ResumoVagaFlyer, "id" | "tipo">): string {
    return `/empregabilidade/${tipoDaVaga(vaga.tipo) === "selecao" ? "selecoes" : "vagas"}/${vaga.id}`
}

/** "#191 · Bombeiro Hidráulico" */
export function nomeDaVaga(vaga: Pick<ResumoVagaFlyer, "numero_vaga" | "titulo"> | null): string {
    if (!vaga) return "Vaga não encontrada"
    return `${vaga.numero_vaga ? `#${vaga.numero_vaga} · ` : ""}${vaga.titulo?.trim() || "Sem título"}`
}

/** AC2: filtros da lista por status e por tipo. */
export function filtrarFlyers(flyers: FlyerDaLista[], filtro: { status: StatusFlyer | "todos"; tipo: TipoVagaFlyer | "todos" }): FlyerDaLista[] {
    return flyers.filter(f =>
        (filtro.status === "todos" || f.status === filtro.status)
        && (filtro.tipo === "todos" || (f.vaga !== null && tipoDaVaga(f.vaga.tipo) === filtro.tipo)))
}

/** AC3: busca por texto, sem diferença de maiúsculas e acentos. */
export function buscarVagas(vagas: VagaAbertaFlyer[], busca: string): VagaAbertaFlyer[] {
    const termo = normalizarBusca(busca)
    if (!termo) return vagas
    return vagas.filter(v => normalizarBusca([nomeDaVaga(v), rotuloTipo(v.tipo), v.empresa, v.unidade].filter(Boolean).join(" ")).includes(termo))
}

/** AC3 (D9 e D22): quem vê o atalho "Gerar flyer" na tela da vaga ou da seleção. */
export function podeGerarFlyer(
    vaga: { status?: string | null; liberada_por_usuario?: string | null },
    logado: { id: string | null | undefined; developer: boolean; temPermissao: boolean },
): boolean {
    if (!logado.temPermissao || vaga.status !== "aberta") return false
    return logado.developer || (!!logado.id && vaga.liberada_por_usuario === logado.id)
}

/** AC4: legenda do post com a linha do WhatsApp, o texto que "Copiar" leva. */
export function montarLegenda(legenda: string, numero: string | null): string {
    return [legenda.trim(), numero ? `Envie seu currículo pelo WhatsApp: ${numero}` : ""].filter(Boolean).join("\n")
}

const ROTULOS_ACAO: Record<string, string> = {
    criar: "Criado",
    ajustar_ia: "Ajuste pedido à IA",
    limite_ajustes: "Ajuste recusado (limite do flyer)",
    enviar_logo: "Logo enviada",
    remover_logo: "Logo removida",
    gerar_final: "Gerado final",
    exportar: "Exportado",
    excluir: "Excluído",
}

export function rotuloAcao(acao: string): string {
    return ROTULOS_ACAO[acao] ?? acao
}

const ROTULOS_TAMANHO: Record<string, string> = { retrato: "Feed (1080×1350)", vertical: "Status/Stories (1080×1920)" }

export function rotuloTamanho(tamanho: string): string {
    return ROTULOS_TAMANHO[tamanho] ?? tamanho
}

/** S-EMP-FLY-05 (AC3): nome do arquivo baixado. */
export function nomeArquivoFlyer(numeroVaga: number | null, tamanho: TamanhoFlyer): string {
    return `flyer-${numeroVaga ?? "vaga"}-${tamanho === "retrato" ? "feed" : "status"}.png`
}

/** AC7: o que o histórico mostra de cada evento, além de ação, autor e data. */
export function detalheEvento(evento: Pick<EventoFlyer, "acao" | "detalhe">): {
    pedido: string | null
    custo: string | null
    tamanho: string | null
    textoAnterior: { rotulo: string; itens: string[] }[] | null
} {
    const d = evento.detalhe ?? {}
    const comPedido = evento.acao === "ajustar_ia" || evento.acao === "limite_ajustes"
    const custo = Number(d.custo_total_usd)
    return {
        pedido: comPedido && typeof d.pedido === "string" ? d.pedido : null,
        custo: evento.acao === "limite_ajustes" && d.custo_total_usd != null && Number.isFinite(custo)
            ? `US$ ${custo.toFixed(4).replace(".", ",")}`
            : null,
        tamanho: evento.acao === "exportar" && typeof d.tamanho === "string" ? rotuloTamanho(d.tamanho) : null,
        textoAnterior: evento.acao === "ajustar_ia" ? blocosDaCopy(d.conteudo_anterior) : null,
    }
}

const BLOCOS: [string, string][] = [
    ["nome_empresa", "Empresa"],
    ["atividades", "Atividades"],
    ["requisitos", "Requisitos"],
    ["leve_no_dia", "Leve no dia"],
    ["legenda", "Legenda do post"],
]

function blocosDaCopy(copy: unknown): { rotulo: string; itens: string[] }[] | null {
    if (!copy || typeof copy !== "object") return null
    const c = copy as Record<string, unknown>
    const blocos = BLOCOS.map(([chave, rotulo]) => {
        const valor = c[chave]
        const itens = (Array.isArray(valor) ? valor : [valor]).filter((t): t is string => typeof t === "string" && t.trim() !== "")
        return { rotulo, itens }
    }).filter(b => b.itens.length > 0)
    return blocos.length > 0 ? blocos : null
}

/** Chamada às rotas do flyer: devolve o corpo ou lança com a mensagem da rota (ou a reserva). */
export async function chamarFlyer<T>(url: string, opcoes: RequestInit, reserva: string): Promise<T> {
    const r = await fetch(url, { cache: "no-store", ...opcoes }).catch(() => null)
    if (!r) throw new Error("Sem conexão com o servidor. Confira a internet e tente de novo.")
    const corpo = await r.json().catch(() => null)
    if (!r.ok || corpo === null) throw new Error(typeof corpo?.error === "string" ? corpo.error : reserva)
    return corpo as T
}
