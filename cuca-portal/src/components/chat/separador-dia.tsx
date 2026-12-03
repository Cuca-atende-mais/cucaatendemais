// S-ATD-01: rótulo do dia na conversa ("Hoje", "Ontem", "30/11/2026").
// Fica dentro do bloco do seu dia e é `sticky top-0`: preso no topo enquanto o bloco está na tela,
// empurrado pelo rótulo do próximo bloco. O `z-20` deixa o rótulo acima dos balões (que têm
// `relative`); ele vive dentro da área de mensagens (`relative z-10`), abaixo do cabeçalho.
import type { ReactNode } from "react"

export function SeparadorDia({ rotulo }: { rotulo: string }) {
    return (
        <div
            role="separator"
            aria-label={rotulo}
            className="sticky top-0 z-20 flex justify-center py-1 pointer-events-none"
        >
            <span className="px-3 py-1 rounded-full border border-border/50 bg-muted text-xs font-medium text-muted-foreground shadow-sm">
                {rotulo}
            </span>
        </div>
    )
}

/** Bloco de um dia: o separador e, logo abaixo, as mensagens daquele dia. */
export function BlocoDiaConversa({ rotulo, children }: { rotulo: string; children: ReactNode }) {
    return (
        <div className="space-y-4">
            <SeparadorDia rotulo={rotulo} />
            {children}
        </div>
    )
}
