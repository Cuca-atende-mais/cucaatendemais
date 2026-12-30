"use client"

import { useRef, useState } from "react"
import Link from "next/link"
import { useParams, useRouter } from "next/navigation"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { Copy, ImageDown, ImageUp, Loader2, Sparkles, Trash2 } from "lucide-react"
import toast from "react-hot-toast"
import { BaixarFlyer } from "@/components/empregabilidade/flyers/baixar-flyer"
import { ExcluirFlyerDialog } from "@/components/empregabilidade/flyers/excluir-flyer"
import { chaveHistorico, HistoricoFlyer } from "@/components/empregabilidade/flyers/historico-flyer"
import { PreviaFlyer } from "@/components/empregabilidade/flyers/previa-flyer"
import { SeloStatusFlyer } from "@/components/empregabilidade/flyers/selo-status-flyer"
import {
    AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
    AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { Textarea } from "@/components/ui/textarea"
import { useUser } from "@/lib/auth/user-provider"
import { chamarFlyer, LOGO_MAX_BYTES, montarLegenda, nomeDaVaga, PEDIDO_MAX, rotuloTipo, urlDaVaga, type FlyerDetalhe } from "@/lib/empregabilidade/flyer/tela"
import { EPM_FLYER } from "@/lib/rbac/catalogo-empregabilidade-gestao"

// S-EMP-FLY-03 (AC4): página do flyer. Toda mudança é gravada na hora pelas rotas; a tela só relê o que ficou salvo.

type Acao = { tipo: "ajuste"; pedido: string } | { tipo: "enviar-logo"; arquivo: File } | { tipo: "remover-logo" } | { tipo: "gerar-final" }

export default function FlyerPage() {
    const { id } = useParams<{ id: string }>()
    const router = useRouter()
    const qc = useQueryClient()
    const { loading, hasPermission } = useUser()
    const podeVer = hasPermission(EPM_FLYER.ver, "read")
    const podeAjustar = hasPermission(EPM_FLYER.ajustar, "read")
    const podeFinalizar = hasPermission(EPM_FLYER.finalizar, "read")
    const podeExportar = hasPermission(EPM_FLYER.exportar, "read")
    const podeExcluir = hasPermission(EPM_FLYER.excluir, "read")
    const podeVerHistorico = hasPermission(EPM_FLYER.historicoVer, "read")

    const [pedido, setPedido] = useState("")
    const [executando, setExecutando] = useState<Acao["tipo"] | null>(null)
    const [erro, setErro] = useState<string | null>(null)
    const [aConfirmar, setAConfirmar] = useState<Acao | null>(null)
    const [excluir, setExcluir] = useState(false)
    // Gerar final não muda `atualizado_em`, mas usa o cadastro atual da vaga: a prévia recarrega para mostrar o mesmo.
    const [finaisGerados, setFinaisGerados] = useState(0)
    // Pega o segundo clique antes de a tela redesenhar: cada ajuste é uma chamada paga.
    const trava = useRef(false)
    const seletorLogo = useRef<HTMLInputElement>(null)

    const base = `/api/empregabilidade/flyers/${id}`
    const { data: flyer, isPending, error, refetch } = useQuery({
        queryKey: ["empregabilidade", "flyer", id],
        enabled: !loading && podeVer,
        refetchOnMount: "always",
        queryFn: () => chamarFlyer<FlyerDetalhe>(base, {}, "Não foi possível carregar o flyer."),
    })

    const executar = async (acao: Acao) => {
        if (trava.current) return
        trava.current = true
        setExecutando(acao.tipo)
        setErro(null)
        try {
            if (acao.tipo === "ajuste") {
                await chamarFlyer(`${base}/ajustar`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ pedido: acao.pedido }),
                }, "Não foi possível ajustar o flyer.")
                setPedido("")
                toast.success("Ajuste feito.")
            } else if (acao.tipo === "enviar-logo") {
                const corpo = new FormData()
                corpo.append("logo", acao.arquivo)
                await chamarFlyer(`${base}/logo`, { method: "POST", body: corpo }, "Não foi possível enviar a logo.")
                toast.success("Logo enviada.")
            } else if (acao.tipo === "gerar-final") {
                await chamarFlyer(`${base}/gerar-final`, { method: "POST" }, "Não foi possível gerar o flyer final. Tente de novo.")
                setFinaisGerados(n => n + 1)
                toast.success("Flyer final gerado.")
            } else {
                await chamarFlyer(`${base}/logo`, { method: "DELETE" }, "Não foi possível remover a logo.")
                toast.success("Logo removida.")
            }
        } catch (e) {
            setErro((e as Error).message)
        } finally {
            // Também no erro: o ajuste recusado pelo teto grava um evento no histórico.
            await Promise.all([refetch(), qc.invalidateQueries({ queryKey: chaveHistorico(id) })])
            setExecutando(null)
            trava.current = false
        }
    }

    // D7: mexer num flyer final volta para rascunho; pede confirmação antes.
    const pedir = (acao: Acao) => (flyer?.status === "final" ? setAConfirmar(acao) : void executar(acao))

    const escolherLogo = (arquivo: File | undefined) => {
        if (!arquivo) return
        if (arquivo.size > LOGO_MAX_BYTES) return setErro("A logo pode ter no máximo 2 MB.")
        pedir({ tipo: "enviar-logo", arquivo })
    }

    if (!loading && !podeVer) return <p className="py-16 text-center text-muted-foreground">Você não tem permissão para ver os flyers.</p>
    if (!flyer) {
        if (isPending) return <Skeleton className="h-[60vh] w-full" />
        return (
            <div role="alert" className="flex min-h-[50vh] flex-col items-center justify-center gap-4 text-center">
                <p className="text-muted-foreground">{error?.message}</p>
                <div className="flex gap-2">
                    <Button variant="outline" className="h-11 md:h-9" onClick={() => void refetch()}>Tentar de novo</Button>
                    <Button asChild variant="outline" className="h-11 md:h-9"><Link href="/empregabilidade/flyers">Voltar para a lista</Link></Button>
                </div>
            </div>
        )
    }

    const legenda = montarLegenda(flyer.conteudo.legenda, flyer.numero)
    const copiar = async () => {
        try {
            await navigator.clipboard.writeText(legenda)
            toast.success("Legenda copiada.")
        } catch {
            toast.error("Não foi possível copiar. Selecione o texto e copie.")
        }
    }
    const final = flyer.status === "final"
    const rascunhoEditavel = podeAjustar && flyer.status === "rascunho"
    const ocupado = executando !== null

    return (
        <div className="space-y-6 pb-10">
            <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 space-y-1.5">
                    <p className="text-xs text-muted-foreground">Empregabilidade / Flyers</p>
                    <h1 className="text-xl font-bold leading-tight break-words">
                        <Link href={urlDaVaga(flyer.vaga)} className="hover:underline">{nomeDaVaga(flyer.vaga)}</Link>
                    </h1>
                    <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                        <SeloStatusFlyer status={flyer.status} /> {rotuloTipo(flyer.vaga.tipo)} · {flyer.conteudo.nome_empresa}
                    </div>
                </div>
                <div className="space-y-1 max-sm:w-full">
                    <div className="flex flex-wrap justify-end gap-2 max-md:[&>*]:h-11">
                        {podeExcluir && (
                            <Button variant="outline" className="border-destructive/30 text-destructive hover:bg-destructive/10" disabled={ocupado} onClick={() => setExcluir(true)}>
                                <Trash2 className="h-4 w-4 mr-1.5" aria-hidden /> Excluir
                            </Button>
                        )}
                        <Button variant={rascunhoEditavel ? "default" : "outline"} disabled={ocupado} onClick={() => router.push("/empregabilidade/flyers")}>
                            {rascunhoEditavel ? "Salvar rascunho e sair" : "Voltar para a lista"}
                        </Button>
                    </div>
                    {rascunhoEditavel && <p className="text-right text-xs text-muted-foreground">O rascunho fica salvo automaticamente</p>}
                </div>
            </div>

            <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]">
                <Card>
                    <CardHeader className="pb-3"><CardTitle className="text-base">Prévia</CardTitle></CardHeader>
                    <CardContent><PreviaFlyer flyerId={flyer.id} versao={`${flyer.atualizado_em}|${finaisGerados}`} /></CardContent>
                </Card>

                <div className="space-y-6">
                    {erro && <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/10 p-3 text-sm">{erro}</p>}

                    {(podeFinalizar || (final && podeExportar)) && (
                        <Card>
                            <CardHeader className="pb-3"><CardTitle className="text-base">Flyer final</CardTitle></CardHeader>
                            <CardContent className="space-y-3">
                                {podeFinalizar && (
                                    <>
                                        <p className="text-sm text-muted-foreground">
                                            {final
                                                ? "As imagens estão prontas. Se o cadastro da vaga mudou, gere de novo para atualizar."
                                                : "Confira a prévia nos dois tamanhos e gere as imagens para baixar."}
                                        </p>
                                        <Button className="h-11 w-full md:h-9" variant={final ? "outline" : "default"} disabled={ocupado} onClick={() => void executar({ tipo: "gerar-final" })}>
                                            {executando === "gerar-final"
                                                ? <><Loader2 className="h-4 w-4 mr-2 animate-spin" aria-hidden /> Gerando o final…</>
                                                : <><ImageDown className="h-4 w-4 mr-2" aria-hidden /> {final ? "Gerar final de novo" : "Gerar final"}</>}
                                        </Button>
                                    </>
                                )}
                                {final && podeExportar && (
                                    <BaixarFlyer
                                        flyerId={flyer.id} disabled={ocupado}
                                        onTentativa={() => { void refetch(); void qc.invalidateQueries({ queryKey: chaveHistorico(id) }) }}
                                    />
                                )}
                            </CardContent>
                        </Card>
                    )}

                    {podeAjustar && (
                        <Card>
                            <CardHeader className="pb-3"><CardTitle className="text-base">Pedir ajuste no texto</CardTitle></CardHeader>
                            <CardContent className="space-y-3">
                                <Textarea
                                    aria-label="Pedido de ajuste"
                                    aria-describedby="contador-pedido"
                                    rows={4}
                                    maxLength={PEDIDO_MAX}
                                    value={pedido}
                                    disabled={ocupado}
                                    placeholder={"Troque o nome pelo nome fantasia: Marca X\nInclua: Não precisa de experiência\nTire o item sobre CNH"}
                                    onChange={e => setPedido(e.target.value)}
                                />
                                <div className="flex items-center justify-between gap-3">
                                    <span id="contador-pedido" className="text-xs text-muted-foreground">{pedido.length}/{PEDIDO_MAX}</span>
                                    <Button className="h-11 md:h-9" disabled={ocupado || !pedido.trim()} onClick={() => pedir({ tipo: "ajuste", pedido: pedido.trim() })}>
                                        {executando === "ajuste"
                                            ? <><Loader2 className="h-4 w-4 mr-2 animate-spin" aria-hidden /> Ajustando…</>
                                            : <><Sparkles className="h-4 w-4 mr-2" aria-hidden /> Pedir ajuste</>}
                                    </Button>
                                </div>
                            </CardContent>
                        </Card>
                    )}

                    {podeAjustar && (
                        <Card>
                            <CardHeader className="pb-3"><CardTitle className="text-base">Logo da empresa</CardTitle></CardHeader>
                            <CardContent className="space-y-3">
                                <p className="text-sm text-muted-foreground">
                                    Sem logo, a caixa mostra o nome da empresa, que pode ser trocado com um pedido de ajuste. PNG ou JPG, até 2 MB.
                                </p>
                                <input
                                    ref={seletorLogo} type="file" accept="image/png,image/jpeg" className="hidden" aria-label="Arquivo da logo"
                                    // Limpa o campo para o mesmo arquivo poder ser escolhido de novo.
                                    onChange={e => { const arquivo = e.target.files?.[0]; e.target.value = ""; escolherLogo(arquivo) }}
                                />
                                <div className="flex flex-wrap gap-2 max-md:[&>*]:h-11">
                                    <Button variant="outline" size="sm" disabled={ocupado} onClick={() => seletorLogo.current?.click()}>
                                        {executando === "enviar-logo" ? <Loader2 className="h-4 w-4 mr-1.5 animate-spin" aria-hidden /> : <ImageUp className="h-4 w-4 mr-1.5" aria-hidden />}
                                        Enviar logo da empresa
                                    </Button>
                                    {flyer.tem_logo && (
                                        <Button variant="outline" size="sm" disabled={ocupado} onClick={() => pedir({ tipo: "remover-logo" })}>
                                            {executando === "remover-logo" && <Loader2 className="h-4 w-4 mr-1.5 animate-spin" aria-hidden />} Remover logo
                                        </Button>
                                    )}
                                </div>
                            </CardContent>
                        </Card>
                    )}

                    <Card>
                        <CardHeader className="pb-3"><CardTitle className="text-base">Legenda do post</CardTitle></CardHeader>
                        <CardContent className="space-y-3">
                            <p className="whitespace-pre-wrap break-words rounded-md bg-muted/40 p-3 text-sm">{legenda}</p>
                            {!flyer.numero && <p className="text-xs text-amber-700 dark:text-amber-400">Número do Emprega+ não configurado: a legenda está sem a linha do WhatsApp.</p>}
                            <Button variant="outline" size="sm" className="h-11 md:h-8" onClick={copiar}><Copy className="h-4 w-4 mr-1.5" aria-hidden /> Copiar</Button>
                        </CardContent>
                    </Card>

                    {podeVerHistorico && <HistoricoFlyer flyerId={flyer.id} />}
                </div>
            </div>

            <AlertDialog open={aConfirmar !== null} onOpenChange={aberto => { if (!aberto) setAConfirmar(null) }}>
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>Este flyer já é final</AlertDialogTitle>
                        <AlertDialogDescription>O flyer volta para rascunho e precisa ser gerado de novo antes de exportar.</AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel>Cancelar</AlertDialogCancel>
                        <AlertDialogAction onClick={() => { if (aConfirmar) void executar(aConfirmar) }}>Continuar</AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>

            <ExcluirFlyerDialog
                flyer={excluir ? { id: flyer.id, nome: nomeDaVaga(flyer.vaga) } : null}
                onFechar={() => setExcluir(false)}
                onExcluido={() => router.push("/empregabilidade/flyers")}
            />
        </div>
    )
}
