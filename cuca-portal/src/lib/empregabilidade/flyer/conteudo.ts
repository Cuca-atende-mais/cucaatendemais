import { z } from "zod"

// S-EMP-FLY-02 (AC1): formato único da copy do flyer. A 04 usa este schema na resposta da IA, as funções
// da 01 gravam o resultado em `empregabilidade_flyers.conteudo` e o render (02) desenha a partir dele.
// Os limites saem do espaço do template no tamanho mais apertado (retrato); ver encaixe em layout.ts.

export type VersaoFlyer = "vaga" | "selecao"

export const LIMITES_CONTEUDO = {
    nomeEmpresa: 40,
    atividades: { min: 1, max: 4, caracteres: 70 },
    // Ajustado pelo @dev (AC1 permite) depois de montar o layout: a proposta era 3 × 50, mas no retrato 3 requisitos
    // (ou 2 de duas linhas) não deixam espaço para os benefícios ou o "leve no dia" (AC6). Com 2 de até 43
    // caracteres, cada um fica em 1 linha e o bloco de baixo mostra tudo (4 benefícios, ou 3 + "e mais X", ou 4
    // itens de "leve no dia"). 43 mantém válida a copy da referência ("Maior de 18 anos (Aprendiz: a partir de 14)").
    requisitos: { min: 1, max: 2, caracteres: 43 },
    leveNoDia: { min: 0, max: 4, caracteres: 40 },
    legenda: 600,
} as const

// Telefone e link só entram pelo template (número do Emprega+, AC4/AC7). Telefone = 8 ou mais dígitos
// numa sequência com separadores comuns; "Maior de 18 anos" ou "R$ 1.500,00" não chegam a 8 dígitos.
function temTelefoneOuLink(texto: string): boolean {
    if (/https?:|www\.|@/i.test(texto)) return true
    const sequencias = texto.match(/\+?\d[\d\s().-]*\d/g) ?? []
    return sequencias.some(s => s.replace(/\D/g, "").length >= 8)
}

const MSG_SEM_CONTATO = "Não use telefone, link ou e-mail: o número do Emprega+ já entra no flyer."

function texto(max: number, rotulo: string) {
    return z
        .string()
        .trim()
        .min(1, `${rotulo}: não pode ficar vazio.`)
        .max(max, `${rotulo}: no máximo ${max} caracteres.`)
        .refine(t => !temTelefoneOuLink(t), MSG_SEM_CONTATO)
}

function lista(limite: { min: number; max: number; caracteres: number }, rotulo: string) {
    return z
        .array(texto(limite.caracteres, rotulo))
        .min(limite.min, `${rotulo}: pelo menos ${limite.min} item.`)
        .max(limite.max, `${rotulo}: no máximo ${limite.max} itens.`)
}

const nomeEmpresa = texto(LIMITES_CONTEUDO.nomeEmpresa, "Nome da empresa")
const legenda = z
    .string()
    .trim()
    .max(LIMITES_CONTEUDO.legenda, `Legenda: no máximo ${LIMITES_CONTEUDO.legenda} caracteres.`)
    .refine(t => !temTelefoneOuLink(t), MSG_SEM_CONTATO)

export const schemaConteudoVaga = z.strictObject({
    nome_empresa: nomeEmpresa,
    atividades: lista(LIMITES_CONTEUDO.atividades, "Atividades"),
    requisitos: lista(LIMITES_CONTEUDO.requisitos, "Requisitos"),
    legenda,
})

export const schemaConteudoSelecao = z.strictObject({
    nome_empresa: nomeEmpresa,
    requisitos: lista(LIMITES_CONTEUDO.requisitos, "Requisitos"),
    leve_no_dia: lista(LIMITES_CONTEUDO.leveNoDia, "Leve no dia"),
    legenda,
})

export type ConteudoVaga = z.infer<typeof schemaConteudoVaga>
export type ConteudoSelecao = z.infer<typeof schemaConteudoSelecao>
export type ConteudoFlyer = ConteudoVaga | ConteudoSelecao

export function versaoDoTipo(tipo: string | null | undefined): VersaoFlyer {
    return tipo === "selecao_evento" ? "selecao" : "vaga"
}

export function schemaConteudoPara(versao: VersaoFlyer) {
    return versao === "selecao" ? schemaConteudoSelecao : schemaConteudoVaga
}

export type ResultadoConteudo =
    | { ok: true; versao: "vaga"; conteudo: ConteudoVaga }
    | { ok: true; versao: "selecao"; conteudo: ConteudoSelecao }
    | { ok: false; erros: string[] }

/** Valida a copy para a versão da vaga. Os textos voltam sem espaços nas pontas. */
export function validarConteudo(conteudo: unknown, versao: VersaoFlyer): ResultadoConteudo {
    if (versao === "selecao") {
        const r = schemaConteudoSelecao.safeParse(conteudo)
        return r.success ? { ok: true, versao, conteudo: r.data } : { ok: false, erros: r.error.issues.map(i => i.message) }
    }
    const r = schemaConteudoVaga.safeParse(conteudo)
    return r.success ? { ok: true, versao, conteudo: r.data } : { ok: false, erros: r.error.issues.map(i => i.message) }
}
