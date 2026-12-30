"use client"

import { useMemo, useState } from "react"
import Link from "next/link"
import { useQuery } from "@tanstack/react-query"
import { ChevronLeft, ChevronRight, Plus, Trash2 } from "lucide-react"
import { BaixarFlyer } from "@/components/empregabilidade/flyers/baixar-flyer"
import { ExcluirFlyerDialog } from "@/components/empregabilidade/flyers/excluir-flyer"
import { SeloStatusFlyer } from "@/components/empregabilidade/flyers/selo-status-flyer"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { formatarDataAlerta as dataHora } from "@/lib/alertas/alertas"
import { useUser } from "@/lib/auth/user-provider"
import { chamarFlyer, filtrarFlyers, nomeDaVaga, rotuloTipo, type FlyerDaLista, type StatusFlyer, type TipoVagaFlyer } from "@/lib/empregabilidade/flyer/tela"
import { EPM_FLYER } from "@/lib/rbac/catalogo-empregabilidade-gestao"

// S-EMP-FLY-03 (AC2): lista de flyers. A rota já devolve só os das vagas que o logado liberou (Developer vê todos).

const POR_PAGINA = 25

export default function FlyersPage() {
    const { loading, hasPermission } = useUser()
    const podeVer = hasPermission(EPM_FLYER.ver, "read")
    const podeCriar = hasPermission(EPM_FLYER.criar, "read")
    const podeExportar = hasPermission(EPM_FLYER.exportar, "read")
    const podeExcluir = hasPermission(EPM_FLYER.excluir, "read")

    const [status, setStatus] = useState<StatusFlyer | "todos">("todos")
    const [tipo, setTipo] = useState<TipoVagaFlyer | "todos">("todos")
    const [pagina, setPagina] = useState(0)
    const [excluindo, setExcluindo] = useState<{ id: string; nome: string } | null>(null)

    const { data, isPending, error, refetch } = useQuery({
        queryKey: ["empregabilidade", "flyers"],
        enabled: !loading && podeVer,
        refetchOnMount: "always",
        queryFn: () => chamarFlyer<{ flyers: FlyerDaLista[] }>("/api/empregabilidade/flyers", {}, "Não foi possível carregar os flyers."),
    })

    const flyers = data?.flyers
    const filtrados = useMemo(() => filtrarFlyers(flyers ?? [], { status, tipo }), [flyers, status, tipo])
    const totalPaginas = Math.max(1, Math.ceil(filtrados.length / POR_PAGINA))
    const paginaAtual = Math.min(pagina, totalPaginas - 1)
    const visiveis = filtrados.slice(paginaAtual * POR_PAGINA, (paginaAtual + 1) * POR_PAGINA)

    if (!loading && !podeVer) return <p className="py-16 text-center text-muted-foreground">Você não tem permissão para ver os flyers.</p>

    const botaoExcluir = (f: FlyerDaLista) => podeExcluir && (
        <Button
            variant="ghost" size="icon" className="h-11 w-11 shrink-0 text-destructive md:h-8 md:w-8"
            aria-label={`Excluir o flyer de ${nomeDaVaga(f.vaga)}`}
            onClick={() => setExcluindo({ id: f.id, nome: nomeDaVaga(f.vaga) })}
        >
            <Trash2 className="h-4 w-4" aria-hidden />
        </Button>
    )
    const botaoBaixar = (f: FlyerDaLista) => podeExportar && f.status === "final" && (
        <BaixarFlyer flyerId={f.id} menuDe={nomeDaVaga(f.vaga)} onTentativa={() => void refetch()} />
    )
    const quem = (nome: string | null, data: string | null) => nome && data
        ? <><span className="block break-words">{nome}</span><span className="block text-xs text-muted-foreground">{dataHora(data)}</span></>
        : "—"

    return (
        <div className="space-y-6 pb-10">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                    <h1 className="text-2xl font-bold">Flyers</h1>
                    <p className="text-sm text-muted-foreground">Flyers das vagas e seleções do Emprega+.</p>
                </div>
                {podeCriar && (
                    <Button asChild className="h-11 md:h-9">
                        <Link href="/empregabilidade/flyers/novo"><Plus className="h-4 w-4 mr-1.5" aria-hidden /> Novo flyer</Link>
                    </Button>
                )}
            </div>

            <Card>
                <CardHeader className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
                    <div>
                        <CardTitle className="text-lg">Lista de flyers</CardTitle>
                        <CardDescription>{flyers ? `${filtrados.length} ${filtrados.length === 1 ? "flyer" : "flyers"}` : " "}</CardDescription>
                    </div>
                    <div className="flex flex-col gap-2 sm:flex-row">
                        <Select value={status} onValueChange={v => { setStatus(v as typeof status); setPagina(0) }}>
                            <SelectTrigger className="w-full sm:w-44 max-md:data-[size=default]:h-11" aria-label="Filtrar por status"><SelectValue /></SelectTrigger>
                            <SelectContent>
                                <SelectItem value="todos">Todos os status</SelectItem>
                                <SelectItem value="rascunho">Rascunho</SelectItem>
                                <SelectItem value="final">Final</SelectItem>
                            </SelectContent>
                        </Select>
                        <Select value={tipo} onValueChange={v => { setTipo(v as typeof tipo); setPagina(0) }}>
                            <SelectTrigger className="w-full sm:w-44 max-md:data-[size=default]:h-11" aria-label="Filtrar por tipo"><SelectValue /></SelectTrigger>
                            <SelectContent>
                                <SelectItem value="todos">Vagas e seleções</SelectItem>
                                <SelectItem value="vaga">Vagas</SelectItem>
                                <SelectItem value="selecao">Seleções</SelectItem>
                            </SelectContent>
                        </Select>
                    </div>
                </CardHeader>
                <CardContent>
                    {isPending ? (
                        <Skeleton className="h-40 w-full" />
                    ) : error ? (
                        <div role="alert" className="space-y-3 py-8 text-center text-sm">
                            <p>{error.message}</p>
                            <Button variant="outline" size="sm" className="h-11 md:h-8" onClick={() => void refetch()}>Tentar de novo</Button>
                        </div>
                    ) : filtrados.length === 0 ? (
                        <p className="py-8 text-center text-sm text-muted-foreground">
                            {flyers?.length ? "Nenhum flyer encontrado com esses filtros." : "Nenhum flyer criado ainda."}
                        </p>
                    ) : (
                        <>
                            <ul className="space-y-2 lg:hidden">
                                {visiveis.map(f => (
                                    <li key={f.id} className="flex items-start gap-2 rounded-lg border p-3">
                                        <Link href={`/empregabilidade/flyers/${f.id}`} className="min-w-0 flex-1 space-y-1 text-sm">
                                            <span className="block break-words font-medium">{nomeDaVaga(f.vaga)}</span>
                                            <span className="block break-words text-muted-foreground">{rotuloTipo(f.vaga?.tipo)} · {f.nome_empresa || "—"}</span>
                                            <SeloStatusFlyer status={f.status} />
                                            <span className="block text-xs text-muted-foreground">Criado por {f.criado_por_nome} em {dataHora(f.criado_em)}</span>
                                            {f.finalizado_por_nome && f.finalizado_em && (
                                                <span className="block text-xs text-muted-foreground">Final gerado por {f.finalizado_por_nome} em {dataHora(f.finalizado_em)}</span>
                                            )}
                                        </Link>
                                        {botaoBaixar(f)}
                                        {botaoExcluir(f)}
                                    </li>
                                ))}
                            </ul>
                            <div className="hidden lg:block">
                                <Table aria-label="Flyers">
                                    <TableHeader>
                                        <TableRow>
                                            <TableHead>Vaga ou seleção</TableHead>
                                            <TableHead>Tipo</TableHead>
                                            <TableHead>Empresa</TableHead>
                                            <TableHead>Status</TableHead>
                                            <TableHead>Criado por</TableHead>
                                            <TableHead>Final gerado por</TableHead>
                                            {(podeExcluir || podeExportar) && <TableHead><span className="sr-only">Ações</span></TableHead>}
                                        </TableRow>
                                    </TableHeader>
                                    <TableBody>
                                        {visiveis.map(f => (
                                            <TableRow key={f.id}>
                                                <TableCell className="max-w-72 whitespace-normal">
                                                    <Link href={`/empregabilidade/flyers/${f.id}`} className="break-words font-medium hover:underline">{nomeDaVaga(f.vaga)}</Link>
                                                </TableCell>
                                                <TableCell>{rotuloTipo(f.vaga?.tipo)}</TableCell>
                                                <TableCell className="max-w-56 whitespace-normal break-words">{f.nome_empresa || "—"}</TableCell>
                                                <TableCell><SeloStatusFlyer status={f.status} /></TableCell>
                                                <TableCell className="whitespace-normal">{quem(f.criado_por_nome, f.criado_em)}</TableCell>
                                                <TableCell className="whitespace-normal">{quem(f.finalizado_por_nome, f.finalizado_em)}</TableCell>
                                                {(podeExcluir || podeExportar) && <TableCell className="whitespace-nowrap text-right">{botaoBaixar(f)}{botaoExcluir(f)}</TableCell>}
                                            </TableRow>
                                        ))}
                                    </TableBody>
                                </Table>
                            </div>
                            {totalPaginas > 1 && (
                                <div className="flex items-center justify-end gap-2 pt-4 text-sm">
                                    <Button variant="outline" size="icon" className="h-11 w-11 md:h-8 md:w-8" aria-label="Página anterior" disabled={paginaAtual === 0} onClick={() => setPagina(paginaAtual - 1)}><ChevronLeft className="h-4 w-4" /></Button>
                                    <span>Página {paginaAtual + 1} de {totalPaginas}</span>
                                    <Button variant="outline" size="icon" className="h-11 w-11 md:h-8 md:w-8" aria-label="Próxima página" disabled={paginaAtual >= totalPaginas - 1} onClick={() => setPagina(paginaAtual + 1)}><ChevronRight className="h-4 w-4" /></Button>
                                </div>
                            )}
                        </>
                    )}
                </CardContent>
            </Card>

            <ExcluirFlyerDialog flyer={excluindo} onFechar={() => setExcluindo(null)} onExcluido={() => { setExcluindo(null); void refetch() }} />
        </div>
    )
}
