"use client"

import { Suspense, useMemo, useRef, useState } from "react"
import { useRouter, useSearchParams } from "next/navigation"
import { useQuery } from "@tanstack/react-query"
import { ArrowLeft, Loader2, Search, Sparkles } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { useUser } from "@/lib/auth/user-provider"
import { buscarVagas, chamarFlyer, nomeDaVaga, rotuloTipo, type VagaAbertaFlyer } from "@/lib/empregabilidade/flyer/tela"
import { EPM_FLYER } from "@/lib/rbac/catalogo-empregabilidade-gestao"
import { cn } from "@/lib/utils"

// S-EMP-FLY-03 (AC3): escolher uma vaga ou seleção aberta e gerar o flyer. `?vaga=` vem do atalho das telas de
// detalhe e só deixa a vaga escolhida; gerar é sempre um clique, porque chama a IA.

function NovoFlyer() {
    const router = useRouter()
    const daUrl = useSearchParams().get("vaga")
    const { loading, isDeveloper, hasPermission } = useUser()
    const podeCriar = hasPermission(EPM_FLYER.criar, "read")

    const [busca, setBusca] = useState("")
    const [escolha, setEscolha] = useState<string | null>(null)
    const [gerando, setGerando] = useState(false)
    const [erro, setErro] = useState<string | null>(null)
    // O estado só trava o botão no próximo desenho da tela; esta trava pega o segundo clique na hora.
    const trava = useRef(false)

    const { data, isPending, error, refetch } = useQuery({
        queryKey: ["empregabilidade", "flyers-vagas-abertas"],
        enabled: !loading && podeCriar,
        refetchOnMount: "always",
        queryFn: () => chamarFlyer<{ vagas: VagaAbertaFlyer[] }>("/api/empregabilidade/flyers/vagas-abertas", {}, "Não foi possível carregar as vagas abertas."),
    })
    const vagas = data?.vagas
    const visiveis = useMemo(() => buscarVagas(vagas ?? [], busca), [vagas, busca])
    const escolhida = vagas?.find(v => v.id === (escolha ?? daUrl)) ?? null
    const daUrlIndisponivel = !!vagas && !!daUrl && !escolha && !escolhida

    const gerar = async () => {
        if (!escolhida || trava.current) return
        trava.current = true
        setGerando(true)
        setErro(null)
        try {
            const { id } = await chamarFlyer<{ id: string }>("/api/empregabilidade/flyers", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ vaga_id: escolhida.id }),
            }, "Não foi possível gerar o flyer agora. Tente de novo em instantes.")
            // Continua travado até a página do flyer abrir. Troca o endereço: "voltar" leva à lista.
            router.replace(`/empregabilidade/flyers/${id}`)
        } catch (e) {
            setErro((e as Error).message)
            setGerando(false)
            trava.current = false
        }
    }

    if (!loading && !podeCriar) return <p className="py-16 text-center text-muted-foreground">Você não tem permissão para criar flyers.</p>

    return (
        <div className="space-y-6 pb-10">
            <div className="flex items-center gap-3">
                <Button variant="outline" size="icon" className="h-11 w-11 md:h-9 md:w-9 shrink-0" aria-label="Voltar para flyers" disabled={gerando} onClick={() => router.push("/empregabilidade/flyers")}>
                    <ArrowLeft className="h-4 w-4" />
                </Button>
                <div className="min-w-0">
                    <p className="text-xs text-muted-foreground">Empregabilidade / Flyers</p>
                    <h1 className="text-xl font-bold leading-tight">Novo flyer</h1>
                </div>
            </div>

            <Card>
                <CardContent className="space-y-4 p-5">
                    <p className="text-sm text-muted-foreground">Escolha a vaga ou seleção aberta e clique em Gerar.</p>
                    <div className="relative">
                        <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
                        <Input className="h-11 pl-10 md:h-9" placeholder="Buscar por número, título, empresa ou unidade..." aria-label="Buscar vaga ou seleção" value={busca} disabled={gerando} onChange={e => setBusca(e.target.value)} />
                    </div>

                    {daUrlIndisponivel && (
                        <p role="alert" className="rounded-md border border-amber-500/30 bg-amber-500/10 p-3 text-sm">
                            A vaga escolhida não está aberta ou não foi liberada por você. Escolha outra na lista.
                        </p>
                    )}

                    {isPending ? (
                        <Skeleton className="h-40 w-full" />
                    ) : error ? (
                        <div role="alert" className="space-y-3 py-8 text-center text-sm">
                            <p>{error.message}</p>
                            <Button variant="outline" size="sm" className="h-11 md:h-8" onClick={() => void refetch()}>Tentar de novo</Button>
                        </div>
                    ) : vagas!.length === 0 ? (
                        <p className="py-8 text-center text-sm text-muted-foreground">
                            {isDeveloper ? "Não há vagas ou seleções abertas." : "Você não tem vagas ou seleções abertas liberadas por você"}
                        </p>
                    ) : visiveis.length === 0 ? (
                        <p className="py-8 text-center text-sm text-muted-foreground">Nenhuma vaga ou seleção encontrada com essa busca.</p>
                    ) : (
                        <fieldset disabled={gerando} className="max-h-[50svh] space-y-2 overflow-y-auto">
                            <legend className="sr-only">Vagas e seleções abertas</legend>
                            {visiveis.map(v => (
                                <label key={v.id} className={cn(
                                    "flex cursor-pointer items-start gap-3 rounded-lg border p-3 text-sm hover:bg-muted/40",
                                    escolhida?.id === v.id && "border-cuca-blue bg-cuca-blue/5",
                                )}>
                                    <input type="radio" name="vaga" className="mt-1" checked={escolhida?.id === v.id} onChange={() => { setEscolha(v.id); setErro(null) }} />
                                    <span className="min-w-0">
                                        <span className="block break-words font-medium">{nomeDaVaga(v)}</span>
                                        <span className="block break-words text-muted-foreground">{[rotuloTipo(v.tipo), v.empresa, v.unidade].filter(Boolean).join(" · ")}</span>
                                    </span>
                                </label>
                            ))}
                        </fieldset>
                    )}

                    {erro && <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/10 p-3 text-sm">{erro}</p>}

                    <div className="flex flex-wrap items-center justify-end gap-3 border-t pt-4">
                        {escolhida && <p className="min-w-0 flex-1 break-words text-sm">Escolhida: <strong>{nomeDaVaga(escolhida)}</strong></p>}
                        <Button className="h-11 md:h-9" onClick={gerar} disabled={!escolhida || gerando} aria-live="polite">
                            {gerando
                                ? <><Loader2 className="h-4 w-4 mr-2 animate-spin" aria-hidden /> Gerando o flyer…</>
                                : <><Sparkles className="h-4 w-4 mr-2" aria-hidden /> Gerar</>}
                        </Button>
                    </div>
                </CardContent>
            </Card>
        </div>
    )
}

export default function NovoFlyerPage() {
    return <Suspense fallback={<Skeleton className="h-64 w-full" />}><NovoFlyer /></Suspense>
}
