// S-ATD-01: agrupamento das mensagens da conversa por dia, no fuso de Fortaleza.
// O `created_at` vem em UTC; o dia é sempre o do calendário de Fortaleza (UTC-3, sem horário de
// verão), senão a mensagem das 22h cai no bloco do dia seguinte.

const FUSO = "America/Fortaleza"

const FORMATO_CHAVE = new Intl.DateTimeFormat("en-CA", {
    timeZone: FUSO,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
})

/** Dia (AAAA-MM-DD) de um instante no calendário de Fortaleza. "" quando o instante é inválido. */
export function chaveDiaFortaleza(instante: Date | string): string {
    const data = instante instanceof Date ? instante : new Date(instante)
    if (Number.isNaN(data.getTime())) return ""
    const partes = FORMATO_CHAVE.formatToParts(data)
    const p = (tipo: string) => partes.find(x => x.type === tipo)?.value ?? ""
    return `${p("year")}-${p("month")}-${p("day")}`
}

/** Dia anterior a uma chave AAAA-MM-DD, pelo calendário (vira mês e ano corretamente). */
function diaAnterior(chave: string): string {
    const [ano, mes, dia] = chave.split("-").map(Number)
    return new Date(Date.UTC(ano, mes - 1, dia - 1)).toISOString().slice(0, 10)
}

/** Rótulo do separador: "Hoje", "Ontem" ou DD/MM/AAAA, comparando com `agora` em Fortaleza. */
export function rotuloDia(chave: string, agora: Date = new Date()): string {
    if (!chave) return "Sem data"
    const hoje = chaveDiaFortaleza(agora)
    if (chave === hoje) return "Hoje"
    if (chave === diaAnterior(hoje)) return "Ontem"
    const [ano, mes, dia] = chave.split("-")
    return `${dia}/${mes}/${ano}`
}

export type BlocoDia<T> = {
    /** Chave estável para o React: dia + id da primeira mensagem do bloco. */
    id: string
    chave: string
    rotulo: string
    mensagens: T[]
}

/**
 * Agrupa mensagens já em ordem cronológica em blocos de dias consecutivos.
 * Uma mensagem de um dia diferente da anterior abre um bloco novo; do mesmo dia, entra no bloco atual.
 */
export function agruparPorDia<T extends { id: string; created_at: string }>(
    mensagens: T[],
    agora: Date = new Date(),
): BlocoDia<T>[] {
    const blocos: BlocoDia<T>[] = []
    for (const msg of mensagens) {
        const chave = chaveDiaFortaleza(msg.created_at)
        const atual = blocos[blocos.length - 1]
        if (atual && atual.chave === chave) {
            atual.mensagens.push(msg)
        } else {
            blocos.push({ id: `${chave}-${msg.id}`, chave, rotulo: rotuloDia(chave, agora), mensagens: [msg] })
        }
    }
    return blocos
}
