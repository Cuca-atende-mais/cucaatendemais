"use client"

// SQS-49: Modal de criação/edição de Processo Seletivo por Evento (selecao_evento)
// Usado no dashboard interno — espelha os campos de /empregabilidade/selecao/nova

import { useState, useEffect } from "react"
import { createClient } from "@/lib/supabase/client"
import { Vaga } from "@/lib/types/database"
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { Badge } from "@/components/ui/badge"
import { Loader2, Plus, Save, Trash2, CalendarDays, Briefcase, MapPin } from "lucide-react"
import toast from "react-hot-toast"
import { dataMinimaSelecaoEvento, validarDatasSelecaoEvento } from "@/lib/empregabilidade/data-selecao-evento"
import { CamposUnidadesVaga, useErrosUnidades } from "@/components/empregabilidade/campos-unidades-vaga"
import { temErros, validarUnidadesVaga } from "@/lib/empregabilidade/unidades-vaga"
import { useUser } from "@/lib/auth/user-provider"
import { EPM_EDICAO_COMPLETA } from "@/lib/rbac/catalogo-empregabilidade-gestao"
import { camposAlterados, tituloSelecao } from "@/lib/empregabilidade/edicao-completa-vaga"

interface SelecaoModalProps {
    open: boolean
    onOpenChange: (open: boolean) => void
    onSuccess: () => void
    selecao?: Vaga | null
}

interface CargoLinha { titulo: string; quantidade: string; faixa_etaria: string }
interface DataHora { data: string; hora: string }

const FAIXAS_ETARIAS = ["A partir de 14 anos", "Maior de 18 anos"]

function cargoVazio(): CargoLinha {
    return { titulo: "", quantidade: "1", faixa_etaria: "A partir de 14 anos" }
}

export function SelecaoModal({ open, onOpenChange, onSuccess, selecao }: SelecaoModalProps) {
    const supabase = createClient()
    const { hasPermission } = useUser()
    // Edição completa: empresa e contato do responsável, além do que a edição normal já altera.
    // Exige também o "editar" de vagas, que é o que o banco cobra para salvar. Developer passa direto.
    const podeEditarCompleto = !!selecao && hasPermission("empreg_vagas", "update") && hasPermission(EPM_EDICAO_COMPLETA.selecao, "read")
    const [loading, setLoading] = useState(false)
    const [fetching, setFetching] = useState(false)
    const [erro, setErro] = useState("")

    const [empresas, setEmpresas] = useState<Array<{ id: string; nome: string; nome_fantasia?: string }>>([])
    const [unidades, setUnidades] = useState<Array<{ id: string; nome: string }>>([])

    const [empresaId, setEmpresaId] = useState("")
    // S-EMP-GES-13: Unidade de Tratamento (só unidade específica) e Unidade de Currículos
    // (unidade_destino, deixa de ser fixa em "global"). Seleção antiga sem unidade de tratamento salva
    // normalmente sem ela (D12).
    const [unidadeTratamento, setUnidadeTratamento] = useState("")
    const [tratamentoOriginal, setTratamentoOriginal] = useState<string | null>(null)
    const [unidadeDestino, setUnidadeDestino] = useState("")
    const errosUnidades = useErrosUnidades()
    const [status, setStatus] = useState("pre_cadastro")
    const [cargos, setCargos] = useState<CargoLinha[]>([cargoVazio()])
    const [datasSelecao, setDatasSelecao] = useState<DataHora[]>([{ data: "", hora: "08:00" }])
    const [observacoesSelecao, setObservacoesSelecao] = useState("")
    const [localEntrevista, setLocalEntrevista] = useState("")
    const [emailResponsavel, setEmailResponsavel] = useState("")
    const [telefoneResponsavel, setTelefoneResponsavel] = useState("")

    useEffect(() => {
        if (!open) return
        setFetching(true)
        Promise.all([
            supabase.from("empresas").select("id, nome, nome_fantasia").eq("ativa", true).order("nome"),
            supabase.from("unidades_cuca").select("id, nome").eq("ativo", true).order("nome"),
        ]).then(([empRes, uniRes]) => {
            setEmpresas(empRes.data ?? [])
            setUnidades(uniRes.data ?? [])
        }).finally(() => setFetching(false))
    }, [open])

    useEffect(() => {
        if (!open) return
        if (selecao) {
            setEmpresaId(selecao.empresa_id)
            setUnidadeTratamento(selecao.unidade_tratamento || "")
            setTratamentoOriginal(selecao.unidade_tratamento ?? null)
            setUnidadeDestino(selecao.unidade_destino || "global")
            setStatus(selecao.status)
            setCargos(
                selecao.cargos_lista?.length
                    ? selecao.cargos_lista
                    : [cargoVazio()]
            )
            setDatasSelecao(
                selecao.datas_selecao?.length
                    ? selecao.datas_selecao
                    : [{ data: "", hora: "08:00" }]
            )
            setObservacoesSelecao(selecao.observacoes_selecao || "")
            setLocalEntrevista(selecao.local_entrevista || "")
            setEmailResponsavel(selecao.email_responsavel || "")
            setTelefoneResponsavel(selecao.telefone_responsavel || "")
        } else {
            setEmpresaId("")
            setUnidadeTratamento("")
            setTratamentoOriginal(null)
            setUnidadeDestino("")
            setStatus("pre_cadastro")
            setCargos([cargoVazio()])
            setDatasSelecao([{ data: "", hora: "08:00" }])
            setObservacoesSelecao("")
            setLocalEntrevista("")
            setEmailResponsavel("")
            setTelefoneResponsavel("")
        }
        setErro("")
        errosUnidades.zerar()
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, selecao])

    // ── Cargos ──────────────────────────────────────────────────────────────────
    const addCargo = () => setCargos(p => [...p, cargoVazio()])
    const removeCargo = (i: number) => setCargos(p => p.filter((_, idx) => idx !== i))
    const updateCargo = (i: number, field: keyof CargoLinha, val: string) =>
        setCargos(p => p.map((c, idx) => idx === i ? { ...c, [field]: val } : c))

    // ── Datas ────────────────────────────────────────────────────────────────────
    const addData = () => setDatasSelecao(p => [...p, { data: "", hora: "08:00" }])
    const removeData = (i: number) => setDatasSelecao(p => p.filter((_, idx) => idx !== i))
    const updateData = (i: number, field: keyof DataHora, val: string) =>
        setDatasSelecao(p => p.map((d, idx) => idx === i ? { ...d, [field]: val } : d))

    async function handleSave() {
        setErro("")
        // S-EMP-GES-13 (AC9, AC12, AC13): obrigatórias na criação; na edição, a de tratamento só é
        // exigida se a seleção já tinha uma.
        const errosU = validarUnidadesVaga(
            { tratamento: unidadeTratamento, curriculos: unidadeDestino },
            { obrigatoria: { tratamento: !selecao || tratamentoOriginal !== null } },
        )
        if (temErros(errosU)) { errosUnidades.mostrar(errosU); return }
        const cargosValidos = cargos.filter(c => c.titulo.trim())
        if (!empresaId) { setErro("Selecione a empresa."); return }
        if (cargosValidos.length === 0) { setErro("Informe ao menos um cargo."); return }
        const datasValidas = datasSelecao.filter(d => d.data)
        if (datasValidas.length === 0) { setErro("Informe ao menos uma data de seleção."); return }
        // S-EMP-GES-05: hoje + 5 só na criação; a edição de seleção existente segue como antes.
        if (!selecao) {
            const validacaoDatas = validarDatasSelecaoEvento(datasValidas)
            if (!validacaoDatas.ok) { setErro(validacaoDatas.erro); return }
        }

        setLoading(true)
        try {
            if (selecao) {
                // Edição completa: empresa (o título automático acompanha) e contato do responsável,
                // só o que mudou. O e-mail também alimenta email_contato_empresa, como na criação.
                const extras: Record<string, string | number | boolean | null> = {}
                if (podeEditarCompleto) {
                    const alterados = camposAlterados(
                        { empresa_id: selecao.empresa_id, email_responsavel: selecao.email_responsavel, telefone_responsavel: (selecao.telefone_responsavel || "").replace(/\D/g, "") },
                        { empresa_id: empresaId, email_responsavel: emailResponsavel, telefone_responsavel: telefoneResponsavel.replace(/\D/g, "") },
                    )
                    Object.assign(extras, alterados)
                    if ("email_responsavel" in alterados) extras.email_contato_empresa = alterados.email_responsavel
                    if ("empresa_id" in alterados) {
                        const emp = empresas.find(e => e.id === empresaId)
                        if (emp) extras.titulo = tituloSelecao(emp.nome_fantasia || emp.nome)
                    }
                }
                // Edição: PATCH direto via supabase client (campos editáveis do selecao_evento)
                const { data: salvas, error } = await supabase.from("vagas").update({
                    ...extras,
                    // unidade_cuca recebe o nome da Unidade de Tratamento pelo gatilho do banco.
                    ...(unidadeTratamento ? { unidade_tratamento: unidadeTratamento } : {}),
                    unidade_destino: unidadeDestino,
                    cargos_lista: cargosValidos,
                    datas_selecao: datasValidas,
                    status,
                    faixa_etaria: cargosValidos[0]?.faixa_etaria || "A partir de 14 anos",
                    total_vagas: cargosValidos.reduce((acc, c) => acc + (parseInt(c.quantidade) || 1), 0),
                    descricao: cargosValidos.map(c => `${c.titulo}${c.quantidade ? ` (${c.quantidade})` : ""}`).join(", "),
                    observacoes_selecao: observacoesSelecao || null,
                    local_entrevista: localEntrevista || null,
                }).eq("id", selecao.id).select("id")
                if (error) throw error
                // RLS sem permissão não dá erro: só não altera nenhuma linha.
                if (!salvas || salvas.length === 0) throw new Error("A seleção não foi salva: seu perfil não tem permissão para editar vagas.")
                toast.success("Seleção atualizada.")
            } else {
                // Criação via endpoint dedicado
                const res = await fetch("/api/empregabilidade/selecao", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                        empresa_id: empresaId,
                        unidade_tratamento: unidadeTratamento,
                        unidade_destino: unidadeDestino,
                        cargos_lista: cargosValidos,
                        datas_selecao: datasValidas,
                        observacoes_selecao: observacoesSelecao || null,
                        local_entrevista: localEntrevista || null,
                    }),
                })
                const json = await res.json()
                if (!res.ok) throw new Error(json.error || "Erro ao criar seleção")
                toast.success(`Processo seletivo #${json.numero_vaga} criado.`)
            }
            onSuccess()
            onOpenChange(false)
        } catch (err: unknown) {
            setErro((err instanceof Error && err.message) || "Erro desconhecido")
        } finally {
            setLoading(false)
        }
    }

    const isEdit = !!selecao

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle className="flex items-center gap-2">
                        <CalendarDays className="h-5 w-5 text-cuca-blue" />
                        {isEdit ? "Editar Processo Seletivo" : "Novo Processo Seletivo"}
                        <Badge className="bg-cuca-blue/10 text-cuca-blue border-cuca-blue/30 text-xs ml-1">Evento</Badge>
                    </DialogTitle>
                    <DialogDescription>
                        {isEdit
                            ? "Altere os dados do processo seletivo por evento."
                            : "Preencha os dados do processo seletivo por evento para a empresa selecionada."}
                    </DialogDescription>
                </DialogHeader>

                {fetching ? (
                    <div className="flex items-center justify-center py-10 text-muted-foreground gap-2">
                        <Loader2 className="h-4 w-4 animate-spin" /> Carregando...
                    </div>
                ) : (
                    <div className="space-y-5 pt-2">
                        {/* Empresa */}
                        <div className="space-y-1">
                            <Label>Empresa <span className="text-destructive">*</span></Label>
                            {isEdit && !podeEditarCompleto ? (
                                <p className="text-sm font-medium text-muted-foreground px-3 py-2 border rounded-md bg-muted/30">
                                    {empresas.find(e => e.id === empresaId)?.nome_fantasia ||
                                        empresas.find(e => e.id === empresaId)?.nome ||
                                        empresaId}
                                </p>
                            ) : (
                                <Select value={empresaId} onValueChange={setEmpresaId}>
                                    <SelectTrigger><SelectValue placeholder="Selecione a empresa" /></SelectTrigger>
                                    <SelectContent>
                                        {/* Empresa inativa não vem na lista; a atual continua aparecendo. */}
                                        {empresaId && !empresas.some(e => e.id === empresaId) && (
                                            <SelectItem value={empresaId}>Empresa atual (inativa)</SelectItem>
                                        )}
                                        {empresas.map(e => (
                                            <SelectItem key={e.id} value={e.id}>
                                                {e.nome_fantasia || e.nome}
                                            </SelectItem>
                                        ))}
                                    </SelectContent>
                                </Select>
                            )}
                        </div>

                        {/* S-EMP-GES-13: Unidade de Tratamento + Unidade de Currículos */}
                        <CamposUnidadesVaga
                            unidades={unidades}
                            tratamento={unidadeTratamento}
                            curriculos={unidadeDestino}
                            onTratamentoChange={setUnidadeTratamento}
                            onCurriculosChange={setUnidadeDestino}
                            erros={errosUnidades.erros}
                            onLimparErro={errosUnidades.limpar}
                            refTratamento={errosUnidades.refTratamento}
                            refCurriculos={errosUnidades.refCurriculos}
                            tratamentoObrigatorio={!isEdit || tratamentoOriginal !== null}
                            avisoVagaAntiga={isEdit && tratamentoOriginal === null}
                            idPrefixo="selecao-modal"
                            ladoALado
                        />

                        {/* Status */}
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            {isEdit && (
                                <div className="space-y-1">
                                    <Label>Status</Label>
                                    <Select value={status} onValueChange={setStatus}>
                                        <SelectTrigger><SelectValue /></SelectTrigger>
                                        <SelectContent>
                                            <SelectItem value="pre_cadastro">Rascunho</SelectItem>
                                            <SelectItem value="aberta">Aberta / Pública</SelectItem>
                                            <SelectItem value="preenchida">Preenchida</SelectItem>
                                            <SelectItem value="cancelada">Cancelada</SelectItem>
                                        </SelectContent>
                                    </Select>
                                </div>
                            )}
                        </div>

                        {/* Cargos */}
                        <div className="space-y-2">
                            <div className="flex items-center justify-between">
                                <Label className="flex items-center gap-1">
                                    <Briefcase className="h-3.5 w-3.5" /> Cargos <span className="text-destructive">*</span>
                                </Label>
                                <Button type="button" variant="outline" size="sm" className="h-11 md:h-7 text-xs" onClick={addCargo}>
                                    <Plus className="h-3 w-3 mr-1" /> Adicionar cargo
                                </Button>
                            </div>
                            <div className="space-y-2">
                                {cargos.map((c, i) => (
                                    <div key={i} className="flex items-start gap-2 p-2 border rounded-md bg-muted/20">
                                        <div className="flex-1 min-w-0 grid grid-cols-2 sm:grid-cols-3 gap-2">
                                            <div className="col-span-2 sm:col-span-1">
                                                <Input
                                                    placeholder="Cargo (ex: Repositor)"
                                                    value={c.titulo}
                                                    onChange={e => updateCargo(i, "titulo", e.target.value)}
                                                    className="h-11 md:h-8 text-base md:text-sm"
                                                />
                                            </div>
                                            <div>
                                                <Input
                                                    placeholder="Qtd"
                                                    type="number"
                                                    min="1"
                                                    value={c.quantidade}
                                                    onChange={e => updateCargo(i, "quantidade", e.target.value)}
                                                    className="h-11 md:h-8 text-base md:text-sm"
                                                />
                                            </div>
                                            <div>
                                                <Select value={c.faixa_etaria} onValueChange={v => updateCargo(i, "faixa_etaria", v)}>
                                                    <SelectTrigger className="max-md:data-[size=default]:h-11 text-sm"><SelectValue /></SelectTrigger>
                                                    <SelectContent>
                                                        {FAIXAS_ETARIAS.map(f => (
                                                            <SelectItem key={f} value={f}>{f}</SelectItem>
                                                        ))}
                                                    </SelectContent>
                                                </Select>
                                            </div>
                                        </div>
                                        {cargos.length > 1 && (
                                            <Button type="button" variant="ghost" size="sm" className="h-11 w-11 md:h-8 md:w-8 p-0 text-destructive hover:bg-destructive/10" aria-label="Remover cargo" onClick={() => removeCargo(i)}>
                                                <Trash2 className="h-3.5 w-3.5" />
                                            </Button>
                                        )}
                                    </div>
                                ))}
                            </div>
                        </div>

                        {/* Datas */}
                        <div className="space-y-2">
                            <div className="flex items-center justify-between">
                                <Label className="flex items-center gap-1">
                                    <CalendarDays className="h-3.5 w-3.5" /> Datas de Seleção <span className="text-destructive">*</span>
                                </Label>
                                <Button type="button" variant="outline" size="sm" className="h-11 md:h-7 text-xs" onClick={addData}>
                                    <Plus className="h-3 w-3 mr-1" /> Adicionar data
                                </Button>
                            </div>
                            <div className="space-y-2">
                                {datasSelecao.map((d, i) => (
                                    <div key={i} className="flex flex-wrap sm:flex-nowrap items-center gap-2">
                                        <Input
                                            type="date"
                                            min={selecao ? undefined : dataMinimaSelecaoEvento()}
                                            value={d.data}
                                            onChange={e => updateData(i, "data", e.target.value)}
                                            className="h-11 md:h-8 text-base md:text-sm basis-full sm:basis-0 flex-1"
                                        />
                                        <Input
                                            type="time"
                                            value={d.hora}
                                            onChange={e => updateData(i, "hora", e.target.value)}
                                            className="h-11 md:h-8 text-base md:text-sm flex-1 sm:flex-none sm:w-28"
                                        />
                                        {datasSelecao.length > 1 && (
                                            <Button type="button" variant="ghost" size="sm" className="h-11 w-11 md:h-8 md:w-8 p-0 text-destructive hover:bg-destructive/10" aria-label="Remover data" onClick={() => removeData(i)}>
                                                <Trash2 className="h-3.5 w-3.5" />
                                            </Button>
                                        )}
                                    </div>
                                ))}
                            </div>
                        </div>

                        {/* Local — reaproveita vagas.local_entrevista (não é campo novo desta story) */}
                        <div className="space-y-1">
                            <Label className="flex items-center gap-1">
                                <MapPin className="h-3.5 w-3.5" /> Local da Seleção
                            </Label>
                            <Input
                                placeholder="Ex: CUCA Barra do Ceará — Sala 3"
                                value={localEntrevista}
                                onChange={e => setLocalEntrevista(e.target.value)}
                            />
                        </div>

                        {/* Contato do responsável — só na edição completa */}
                        {podeEditarCompleto && (
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                <div className="space-y-1">
                                    <Label>E-mail do responsável</Label>
                                    <Input type="email" placeholder="rh@empresa.com.br" value={emailResponsavel} onChange={e => setEmailResponsavel(e.target.value)} />
                                </div>
                                <div className="space-y-1">
                                    <Label>Telefone do responsável</Label>
                                    <Input type="tel" placeholder="(85) 99999-9999" value={telefoneResponsavel} onChange={e => setTelefoneResponsavel(e.target.value)} />
                                </div>
                            </div>
                        )}

                        {/* Observações (AC2) */}
                        <div className="space-y-1">
                            <Label>Observações</Label>
                            <Textarea
                                placeholder="Ex: levar caneta, RG, currículo impresso"
                                value={observacoesSelecao}
                                onChange={e => setObservacoesSelecao(e.target.value)}
                                rows={2}
                            />
                        </div>

                        {erro && <p className="text-sm text-destructive">{erro}</p>}

                        <DialogFooter className="pt-2 border-t max-md:[&_button]:h-11">
                            <Button variant="outline" onClick={() => onOpenChange(false)} disabled={loading}>
                                Cancelar
                            </Button>
                            <Button className="bg-cuca-blue text-white hover:bg-sky-800" onClick={handleSave} disabled={loading}>
                                {loading ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <Save className="h-4 w-4 mr-2" />}
                                {isEdit ? "Salvar alterações" : "Criar processo seletivo"}
                            </Button>
                        </DialogFooter>
                    </div>
                )}
            </DialogContent>
        </Dialog>
    )
}
