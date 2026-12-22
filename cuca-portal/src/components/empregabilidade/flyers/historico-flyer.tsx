"use client"

import { useQuery } from "@tanstack/react-query"
import { History } from "lucide-react"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { formatarDataAlerta as dataHora } from "@/lib/alertas/alertas"
import { detalheEvento, rotuloAcao, type EventoFlyer } from "@/lib/empregabilidade/flyer/tela"
import { createClient } from "@/lib/supabase/client"

export const chaveHistorico = (flyerId: string) => ["empregabilidade", "flyer-historico", flyerId] as const

// S-EMP-FLY-03 (AC7): todos os eventos do flyer, lidos pela sessão (a RLS exige `epm_flyer_historico_ver`).
export function HistoricoFlyer({ flyerId }: { flyerId: string }) {
    const { data: eventos, isPending, isError } = useQuery({
        queryKey: chaveHistorico(flyerId),
        refetchOnMount: "always",
        queryFn: async () => {
            const { data, error } = await createClient()
                .from("empregabilidade_flyer_eventos")
                .select("id, acao, usuario_nome, criado_em, detalhe")
                .eq("flyer_id", flyerId)
                .order("criado_em", { ascending: false })
            if (error) throw error
            return (data ?? []) as EventoFlyer[]
        },
    })

    return (
        <Card>
            <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-base"><History className="h-4 w-4 text-cuca-blue" aria-hidden /> Histórico</CardTitle>
            </CardHeader>
            <CardContent>
                {isPending ? (
                    <p className="text-sm text-muted-foreground">Carregando…</p>
                ) : isError ? (
                    <p className="text-sm text-muted-foreground">Não foi possível carregar o histórico.</p>
                ) : (
                    <ol className="space-y-3">
                        {eventos.map(e => {
                            const d = detalheEvento(e)
                            return (
                                <li key={e.id} className="space-y-1 border-l-2 border-border pl-3 text-sm">
                                    <p className="font-medium">{rotuloAcao(e.acao)}{d.tamanho && `: ${d.tamanho}`}</p>
                                    <p className="text-xs text-muted-foreground break-words">{e.usuario_nome} · {dataHora(e.criado_em)}</p>
                                    {d.pedido && <p className="break-words">Pedido: “{d.pedido}”</p>}
                                    {d.custo && <p className="text-xs text-muted-foreground">Custo somado dos ajustes: {d.custo}</p>}
                                    {d.textoAnterior && (
                                        <details>
                                            <summary className="cursor-pointer py-2 text-xs text-cuca-blue md:py-0">Ver texto anterior</summary>
                                            <dl className="mt-2 space-y-2 rounded-md bg-muted/40 p-3 text-xs">
                                                {d.textoAnterior.map(b => (
                                                    <div key={b.rotulo}>
                                                        <dt className="font-semibold">{b.rotulo}</dt>
                                                        {b.itens.map((t, i) => <dd key={i} className="whitespace-pre-wrap break-words">{t}</dd>)}
                                                    </div>
                                                ))}
                                            </dl>
                                        </details>
                                    )}
                                </li>
                            )
                        })}
                    </ol>
                )}
            </CardContent>
        </Card>
    )
}
