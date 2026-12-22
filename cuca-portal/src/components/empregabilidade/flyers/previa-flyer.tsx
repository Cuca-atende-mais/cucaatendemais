"use client"

import { useEffect, useState } from "react"
import { AlertTriangle, Loader2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { rotuloTamanho } from "@/lib/empregabilidade/flyer/tela"
import { cn } from "@/lib/utils"

const TAMANHOS = ["retrato", "vertical"] as const
type Tamanho = (typeof TAMANHOS)[number]

type Estado = { chave: string; url: string | null; erro: string | null }

// S-EMP-FLY-03 (AC4): prévia do flyer salvo. Só busca de novo quando muda o tamanho ou a `versao` (`atualizado_em`),
// nunca a cada tecla. Vem por fetch, e não direto no <img>, para mostrar o motivo quando a rota recusa.
export function PreviaFlyer({ flyerId, versao }: { flyerId: string; versao: string }) {
    const [tamanho, setTamanho] = useState<Tamanho>("retrato")
    const [tentativa, setTentativa] = useState(0)
    const [estado, setEstado] = useState<Estado | null>(null)
    const chave = `${flyerId}|${tamanho}|${versao}|${tentativa}`

    useEffect(() => {
        const controle = new AbortController()
        let url: string | null = null
        const carregar = async () => {
            try {
                const r = await fetch(`/api/empregabilidade/flyers/${flyerId}/previa?tamanho=${tamanho}&v=${encodeURIComponent(versao)}`, {
                    cache: "no-store",
                    signal: controle.signal,
                })
                if (!r.ok) {
                    const corpo = await r.json().catch(() => null)
                    throw new Error(typeof corpo?.error === "string" ? corpo.error : "Não foi possível gerar a prévia do flyer.")
                }
                const imagem = await r.blob()
                if (controle.signal.aborted) return
                url = URL.createObjectURL(imagem)
                setEstado({ chave, url, erro: null })
            } catch (e) {
                if (controle.signal.aborted) return
                const mensagem = e instanceof TypeError ? "Sem conexão com o servidor. Confira a internet e tente de novo." : (e as Error).message
                setEstado({ chave, url: null, erro: mensagem })
            }
        }
        void carregar()
        return () => {
            controle.abort()
            if (url) {
                URL.revokeObjectURL(url)
                // Sem isto, ir e voltar de tamanho antes de a outra imagem chegar mostraria a URL já descartada.
                setEstado(null)
            }
        }
    }, [chave, flyerId, tamanho, versao])

    // Resultado de outro tamanho ou de antes da mudança não aparece: a tela mostra "carregando".
    const atual = estado?.chave === chave ? estado : null

    return (
        <div className="space-y-3">
            <div role="group" aria-label="Tamanho da prévia" className="flex flex-wrap gap-1 rounded-lg bg-muted p-1">
                {TAMANHOS.map(t => (
                    <Button
                        key={t}
                        type="button"
                        size="sm"
                        variant={t === tamanho ? "secondary" : "ghost"}
                        aria-pressed={t === tamanho}
                        className="h-11 flex-1 text-xs md:h-8"
                        onClick={() => setTamanho(t)}
                    >
                        {rotuloTamanho(t)}
                    </Button>
                ))}
            </div>
            <div
                aria-busy={!atual}
                className={cn(
                    "relative mx-auto flex w-full items-center justify-center overflow-hidden rounded-lg border bg-muted/30",
                    tamanho === "retrato" ? "max-w-[480px] aspect-[1080/1350]" : "max-w-[380px] aspect-[1080/1920]",
                )}
            >
                {!atual ? (
                    <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
                        <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Carregando a prévia…
                    </p>
                ) : atual.url ? (
                    // eslint-disable-next-line @next/next/no-img-element -- imagem local (blob), sem otimização possível
                    <img src={atual.url} alt={`Prévia do flyer, ${rotuloTamanho(tamanho)}`} className="h-full w-full object-contain" />
                ) : (
                    <div role="alert" className="space-y-3 p-6 text-center text-sm">
                        <AlertTriangle className="mx-auto h-5 w-5 text-amber-600" aria-hidden />
                        <p>{atual.erro}</p>
                        <Button type="button" variant="outline" size="sm" className="h-11 md:h-8" onClick={() => setTentativa(n => n + 1)}>Tentar de novo</Button>
                    </div>
                )}
            </div>
        </div>
    )
}
