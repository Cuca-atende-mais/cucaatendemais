"use client"

import { useRef, useState } from "react"
import { Download, Loader2 } from "lucide-react"
import toast from "react-hot-toast"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import type { TamanhoFlyer } from "@/lib/empregabilidade/flyer/medidas"
import { chamarFlyer } from "@/lib/empregabilidade/flyer/tela"

const OPCOES: { tamanho: TamanhoFlyer; rotulo: string }[] = [
    { tamanho: "retrato", rotulo: "Baixar para o feed (1080×1350)" },
    { tamanho: "vertical", rotulo: "Baixar para status/stories (1080×1920)" },
]

// S-EMP-FLY-05 (AC4): downloads do flyer final, em botões na página e em menu na lista. `onTentativa` roda depois de
// cada pedido, com ou sem erro: a tela relê o histórico ou descobre que o flyer voltou para rascunho.
export function BaixarFlyer({ flyerId, menuDe, disabled, onTentativa }: {
    flyerId: string
    /** Nome do flyer: se vier, mostra o menu compacto da lista. */
    menuDe?: string
    disabled?: boolean
    onTentativa: () => void
}) {
    const [baixando, setBaixando] = useState<TamanhoFlyer | null>(null)
    // Cada pedido grava um evento: a trava pega o segundo clique antes de a tela redesenhar.
    const trava = useRef(false)

    const baixar = async (tamanho: TamanhoFlyer) => {
        if (trava.current) return
        trava.current = true
        setBaixando(tamanho)
        try {
            const { url } = await chamarFlyer<{ url: string }>(`/api/empregabilidade/flyers/${flyerId}/exportar?tamanho=${tamanho}`, {}, "Não foi possível baixar o flyer.")
            // O link já vem como anexo, com o nome do arquivo: o navegador baixa sem sair da página.
            const a = document.createElement("a")
            a.href = url
            document.body.appendChild(a)
            a.click()
            a.remove()
        } catch (e) {
            toast.error((e as Error).message)
        } finally {
            setBaixando(null)
            trava.current = false
            onTentativa()
        }
    }

    const icone = (ativo: boolean, classe: string) => ativo
        ? <Loader2 className={`${classe} animate-spin`} aria-hidden />
        : <Download className={classe} aria-hidden />

    if (menuDe !== undefined) {
        return (
            <DropdownMenu>
                <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="icon" className="h-11 w-11 shrink-0 md:h-8 md:w-8" disabled={disabled || baixando !== null} aria-label={`Baixar o flyer de ${menuDe}`}>
                        {icone(baixando !== null, "h-4 w-4")}
                    </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                    {OPCOES.map(o => <DropdownMenuItem key={o.tamanho} className="max-md:h-11" onSelect={() => void baixar(o.tamanho)}>{o.rotulo}</DropdownMenuItem>)}
                </DropdownMenuContent>
            </DropdownMenu>
        )
    }
    return (
        <div className="flex flex-col gap-2">
            {OPCOES.map(o => (
                <Button key={o.tamanho} variant="outline" className="h-auto min-h-11 whitespace-normal md:min-h-9" disabled={disabled || baixando !== null} onClick={() => void baixar(o.tamanho)}>
                    {icone(baixando === o.tamanho, "h-4 w-4 mr-2 shrink-0")} {o.rotulo}
                </Button>
            ))}
        </div>
    )
}
