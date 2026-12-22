import type { SupabaseClient } from "@supabase/supabase-js"
import { LIMITES_CONTEUDO, validarConteudo, versaoDoTipo, type ConteudoFlyer, type VersaoFlyer } from "./conteudo"
import type { VagaFlyer } from "./dados-vaga"
import type { ConfigFlyer } from "./leituras-servidor"
import { formatoResposta, montarMensagens, PROMPT_VERSAO, type AjusteIa, type MensagemIa } from "./prompt"

// S-EMP-FLY-04 (AC5, AC6, AC8): chamada à OpenAI, validação da copy, uma nova tentativa e registro do consumo.

const URL_OPENAI = "https://api.openai.com/v1/chat/completions"
const TIMEOUT_MS = 30_000
const MODELO_RESERVA = "gpt-6-luna"

export function modeloDoFlyer(config: Pick<ConfigFlyer, "modelo">): string {
    if (config.modelo) return config.modelo
    console.warn(`[flyer/ia] empregabilidade_flyer_modelo vazio; usando ${MODELO_RESERVA}`)
    return MODELO_RESERVA
}

/**
 * Parâmetros que mudam de um modelo para outro (documentação da OpenAI, 2026-12-22):
 * - gpt-4o e gpt-4.1 não raciocinam: aceitam `temperature`, e 800 tokens cobrem a copy inteira;
 * - nos modelos de raciocínio, `temperature` pode dar HTTP 400 e o raciocínio conta em `max_completion_tokens`, por
 *   isso o limite maior;
 * - o gpt-6-luna raciocina em `medium` por padrão; `low` basta para um texto curto. O cache explícito sem nenhum
 *   ponto marcado desliga o cache: a escrita custa 1,25x a entrada, não está na tabela de preços e quase nunca seria
 *   reaproveitada aqui. Sem ela, o custo somado no teto do flyer (D21) é o cobrado.
 */
export function parametrosDoModelo(modelo: string): Record<string, unknown> {
    if (/^gpt-4(o|\.1)(-|$)/.test(modelo)) return { max_completion_tokens: 800, temperature: 0.3 }
    if (modelo === "gpt-6-luna") return { max_completion_tokens: 4000, reasoning_effort: "low", prompt_cache_options: { mode: "explicit" } }
    return { max_completion_tokens: 4000 }
}

export type PrecoModelo = { in: number; cached_in: number; out: number }

/**
 * Preço do modelo configurado, pela chave exata (a mesma regra de `emp_flyer_alertar_modelo_sem_preco`).
 * Modelo fora da tabela ou preço incompleto → null, nunca um preço aproximado.
 */
export function precoDoModelo(modelo: string, precos: ConfigFlyer["precos"]): PrecoModelo | null {
    if (!precos || !Object.hasOwn(precos, modelo)) return null
    const p = precos[modelo] as Partial<PrecoModelo> | null
    const valido = (n: unknown) => typeof n === "number" && Number.isFinite(n) && n >= 0
    return p && valido(p.in) && valido(p.cached_in) && valido(p.out) ? (p as PrecoModelo) : null
}

export type UsoTokens = { prompt: number; cached: number; completion: number }

export function custoUsd(preco: PrecoModelo, uso: UsoTokens): number {
    return ((uso.prompt - uso.cached) * preco.in + uso.cached * preco.cached_in + uso.completion * preco.out) / 1_000_000
}

type RespostaOpenAi = {
    id?: string
    model?: string
    choices?: { finish_reason?: string; message?: { content?: string | null; refusal?: string | null } }[]
    usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number | null } | null }
}

/** AC8: uma linha por chamada. Falha ao gravar é logada e nunca derruba a resposta ao logado. */
async function registrarConsumo(admin: SupabaseClient, resposta: RespostaOpenAi, modelo: string, uso: UsoTokens, custo: number | null, latenciaMs: number) {
    try {
        // `tokens_total` e `custo_estimado_usd` são colunas geradas pelo banco: enviá-las faria o insert falhar.
        const { error } = await admin.from("ai_usage_logs").insert({
            feature: "empregabilidade_flyer",
            agente_tipo: "Empregabilidade",
            modelo: resposta.model || modelo,
            tokens_prompt: uso.prompt,
            tokens_completion: uso.completion,
            tokens_prompt_cached: uso.cached,
            custo_usd: custo,
            latencia_ms: latenciaMs,
            prompt_versao: PROMPT_VERSAO,
            openai_request_id: resposta.id ?? null,
        })
        if (error) console.error("[flyer/ia] falha ao gravar o consumo:", error.message)
    } catch (e) {
        console.error("[flyer/ia] falha ao gravar o consumo:", e)
    }
}

type Validacao = { ok: true; conteudo: ConteudoFlyer } | { ok: false; erros: string[] }

function itensLongos(rotulo: string, itens: unknown, max: number): string[] {
    if (!Array.isArray(itens)) return []
    return itens
        .filter((t): t is string => typeof t === "string" && t.trim().length > max)
        .map(t => `${rotulo}: ${JSON.stringify(t)} tem ${t.trim().length} caracteres (máximo ${max}).`)
}

// "R$ 2.000", "2.000 reais", "2 mil reais".
const DINHEIRO = /R\s*\$|\d\s*(mil\s+)?reais\b/i
// "15/12" ou "15/12/2026", só com dia e mês possíveis: "NR 10/35" e "24/7" não são data.
const DATA = /(?<![\d/])(0[1-9]|[12]\d|3[01])\/(0[1-9]|1[0-2])(?!\d)/

/** AC5: schema da copy + recusa de dinheiro (tópicos e legenda) e de data (tópicos). `nomeFixo` é aplicado antes de validar (AC3). */
export function validarCopyIa(bruto: unknown, versao: VersaoFlyer, nomeFixo: string | null): Validacao {
    const objeto = bruto && typeof bruto === "object" && !Array.isArray(bruto) ? (bruto as Record<string, unknown>) : null
    if (!objeto) return { ok: false, erros: ["A resposta não é um objeto JSON."] }
    const candidato = nomeFixo ? { ...objeto, nome_empresa: nomeFixo } : objeto
    const r = validarConteudo(candidato, versao)
    if (!r.ok) {
        const L = LIMITES_CONTEUDO
        const detalhes = [
            ...itensLongos("Atividades", candidato.atividades, L.atividades.caracteres),
            ...itensLongos("Requisitos", candidato.requisitos, L.requisitos.caracteres),
            ...itensLongos("Leve no dia", candidato.leve_no_dia, L.leveNoDia.caracteres),
        ]
        return { ok: false, erros: [...new Set([...r.erros, ...detalhes])] }
    }
    const topicos = r.versao === "vaga" ? [...r.conteudo.atividades, ...r.conteudo.requisitos] : [...r.conteudo.requisitos, ...r.conteudo.leve_no_dia]
    const erros: string[] = []
    if ([...topicos, r.conteudo.legenda].some(t => DINHEIRO.test(t))) erros.push("Tópicos e legenda não podem ter valor em dinheiro. Tire o valor.")
    if (topicos.some(t => DATA.test(t))) erros.push("Tópicos não podem ter data. Tire a data.")
    if (erros.length > 0) return { ok: false, erros }
    return { ok: true, conteudo: r.conteudo }
}

function interpretar(resposta: RespostaOpenAi, versao: VersaoFlyer, nomeFixo: string | null): Validacao {
    const escolha = resposta.choices?.[0]
    if (escolha?.message?.refusal) return { ok: false, erros: ["A resposta foi recusada pelo modelo."] }
    if (escolha?.finish_reason === "length") return { ok: false, erros: ["A resposta passou do tamanho máximo e veio incompleta. Escreva mais curto."] }
    try {
        return validarCopyIa(JSON.parse(escolha?.message?.content ?? ""), versao, nomeFixo)
    } catch {
        return { ok: false, erros: ["A resposta não é um JSON válido."] }
    }
}

export type ResultadoIa =
    | { ok: true; conteudo: ConteudoFlyer; modelo: string; custoUsd: number }
    | { ok: false; modelo: string; custoUsd: number }

export type EntradaIa = {
    admin: SupabaseClient
    config: ConfigFlyer
    vaga: VagaFlyer
    /** Criação: nome inicial (razão social limpa). Ajuste: idem, só como dado do cadastro. */
    nomeEmpresa: string
    ajuste?: AjusteIa
}

/**
 * Gera ou ajusta a copy. Resposta inválida ganha UMA nova tentativa, com os erros de volta para o modelo; rede,
 * HTTP e timeout falham na hora. `custoUsd` soma todas as chamadas, inclusive quando falha (D21).
 */
export async function gerarCopy({ admin, config, vaga, nomeEmpresa, ajuste }: EntradaIa): Promise<ResultadoIa> {
    const versao = versaoDoTipo(vaga.tipo)
    const modelo = modeloDoFlyer(config)
    const preco = precoDoModelo(modelo, config.precos)
    if (!preco) console.warn(`[flyer/ia] modelo ${modelo} sem preço em openai_precos_usd_por_milhao; custo fica nulo`)
    const nomeFixo = !ajuste && nomeEmpresa.length <= LIMITES_CONTEUDO.nomeEmpresa ? nomeEmpresa : null
    const mensagens: MensagemIa[] = montarMensagens(vaga, nomeEmpresa, ajuste)
    let custoTotal = 0

    for (let tentativa = 1; tentativa <= 2; tentativa++) {
        let resposta: RespostaOpenAi
        const inicio = Date.now()
        try {
            const r = await fetch(URL_OPENAI, {
                method: "POST",
                headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
                body: JSON.stringify({
                    model: modelo,
                    messages: mensagens,
                    response_format: formatoResposta(versao),
                    ...parametrosDoModelo(modelo),
                }),
                // Vale até o fim da leitura do corpo, não só até os cabeçalhos.
                signal: AbortSignal.timeout(TIMEOUT_MS),
            })
            if (!r.ok) {
                console.error(`[flyer/ia] OpenAI respondeu ${r.status}:`, (await r.text()).slice(0, 500))
                return { ok: false, modelo, custoUsd: custoTotal }
            }
            resposta = (await r.json()) as RespostaOpenAi
        } catch (e) {
            console.error("[flyer/ia] falha ao chamar a OpenAI:", e)
            return { ok: false, modelo, custoUsd: custoTotal }
        }

        const uso: UsoTokens = {
            prompt: resposta.usage?.prompt_tokens ?? 0,
            completion: resposta.usage?.completion_tokens ?? 0,
            cached: resposta.usage?.prompt_tokens_details?.cached_tokens ?? 0,
        }
        const custo = preco && resposta.usage ? custoUsd(preco, uso) : null
        custoTotal += custo ?? 0
        await registrarConsumo(admin, resposta, modelo, uso, custo, Date.now() - inicio)

        const validacao = interpretar(resposta, versao, nomeFixo)
        if (validacao.ok) return { ok: true, conteudo: validacao.conteudo, modelo, custoUsd: custoTotal }
        console.warn(`[flyer/ia] resposta inválida (tentativa ${tentativa}):`, validacao.erros.join(" "))
        const anterior = resposta.choices?.[0]?.message?.content
        if (anterior) mensagens.push({ role: "assistant", content: anterior })
        mensagens.push({ role: "user", content: `A resposta não foi aceita. Corrija só estes pontos e devolva a copy completa:\n- ${validacao.erros.join("\n- ")}` })
    }
    return { ok: false, modelo, custoUsd: custoTotal }
}
