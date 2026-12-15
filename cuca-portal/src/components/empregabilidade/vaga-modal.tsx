"use client"

import { useState, useEffect } from "react"
import { createClient } from "@/lib/supabase/client"
import { Vaga, Empresa } from "@/lib/types/database"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Input } from "@/components/ui/input"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { Checkbox } from "@/components/ui/checkbox"
import { Loader2, Save, AlertCircle, Trash2 } from "lucide-react"
import { useUser } from "@/lib/auth/user-provider"
import { validarDataSelecaoPrevista, hojeBrasilISO } from "@/lib/empregabilidade/data-selecao-prevista"
import { CamposUnidadesVaga, useErrosUnidades, type UnidadeOpcao } from "@/components/empregabilidade/campos-unidades-vaga"
import { LiberadoPorVaga } from "@/components/empregabilidade/quadro-unidades-vaga"
import { temErros, validarUnidadesVaga } from "@/lib/empregabilidade/unidades-vaga"
import { EPM_EDICAO_COMPLETA } from "@/lib/rbac/catalogo-empregabilidade-gestao"
import { camposAlterados, inteiroOuNull, opcoesComAtual } from "@/lib/empregabilidade/edicao-completa-vaga"

// Opções dos campos que só a empresa preenchia (mesmos valores do formulário /empregabilidade/vagas/nova).
const TIPOS_CONTRATO_MODAL: Array<{ value: string; label: string }> = [
    { value: "clt", label: "CLT" },
    { value: "estagio", label: "Estágio" },
    { value: "aprendiz", label: "Jovem Aprendiz" },
    { value: "pj", label: "PJ / Freelancer" },
    { value: "temporario", label: "Temporário" },
    { value: "autonomo", label: "Autônomo" },
]
const ESCOLARIDADES = ["Fundamental Incompleto", "Fundamental Completo", "Médio Incompleto", "Médio Completo", "Superior Incompleto", "Superior Completo"]
const TIPOS_SELECAO: Record<string, string> = {
    coleta_curriculo: "Coleta de Currículo",
    entrevista_unidade: "Entrevista na Unidade",
    triagem_cuca: "Triagem Inicial pelo CUCA",
}
const LOCAIS_ENTREVISTA: Record<string, string> = {
    na_empresa: "Na Empresa Contratante",
    no_cuca: "No CUCA",
    online: "Online",
}
const SEM_ESCOLARIDADE = "__nao_exigida__"

interface VagaModalProps {
    open: boolean
    onOpenChange: (open: boolean) => void
    onSuccess: () => void
    vaga?: Vaga | null
}

// Monta string de carga horária a partir dos campos estruturados
function buildCargaHoraria(tipo: string, horas: string, escalaT: string, escalaF: string, diasSemana: string, trabSabado: boolean, sabadoAte: string): string {
    if (tipo === "escala") {
        return escalaT && escalaF ? `${escalaT}x${escalaF}` : ""
    }
    if (tipo === "jornada_corrida") {
        return horas ? `Jornada Corrida ${horas}h/dia` : "Jornada Corrida"
    }
    // horario_comercial
    let str = horas ? `${horas}h/dia` : ""
    if (diasSemana) str += ` | ${diasSemana}`
    if (trabSabado) str += ` | Sábados até ${sabadoAte || "12:00"}`
    return str
}

// Tenta parsear string existente nos campos estruturados
function parseCargaHoraria(raw: string) {
    if (!raw) return { tipo: "horario_comercial", horas: "", escalaT: "", escalaF: "", diasSemana: "Seg à Sex", trabSabado: false, sabadoAte: "12:00" }
    if (/^\d+x\d+$/i.test(raw.trim())) {
        const [t, f] = raw.trim().split("x")
        return { tipo: "escala", horas: "", escalaT: t, escalaF: f, diasSemana: "Seg à Sex", trabSabado: false, sabadoAte: "12:00" }
    }
    if (raw.toLowerCase().includes("jornada corrida")) {
        const m = raw.match(/(\d+)h/)
        return { tipo: "jornada_corrida", horas: m ? m[1] : "", escalaT: "", escalaF: "", diasSemana: "Seg à Sex", trabSabado: false, sabadoAte: "12:00" }
    }
    const horasM = raw.match(/(\d+)h/)
    const sabM = raw.match(/Sábados até (\d{2}:\d{2})/)
    return {
        tipo: "horario_comercial",
        horas: horasM ? horasM[1] : "",
        escalaT: "", escalaF: "",
        diasSemana: "Seg à Sex",
        trabSabado: sabM !== null,
        sabadoAte: sabM ? sabM[1] : "12:00"
    }
}

export function VagaModal({ open, onOpenChange, onSuccess, vaga }: VagaModalProps) {
    const { hasPermission } = useUser()
    const [loading, setLoading] = useState(false)
    const [fetching, setFetching] = useState(false)
    const [erro, setErro] = useState("")
    const [empresas, setEmpresas] = useState<Empresa[]>([])
    // S-EMP-GES-13: só unidades ativas aparecem para escolha (o servidor e o banco recusam as demais).
    const [unidadesAtivas, setUnidadesAtivas] = useState<UnidadeOpcao[]>([])

    const [empresaId, setEmpresaId] = useState("")
    const [titulo, setTitulo] = useState("")
    const [descricao, setDescricao] = useState("")
    const [requisitos, setRequisitos] = useState("")
    const [salario, setSalario] = useState("")
    const [beneficios, setBeneficios] = useState("")
    const [tipoContrato, setTipoContrato] = useState("clt")
    const [local, setLocal] = useState("")
    const [totalVagas, setTotalVagas] = useState("1")
    const [status, setStatus] = useState("pre_cadastro")
    const [faixaEtaria, setFaixaEtaria] = useState("")
    const [localEntrevista, setLocalEntrevista] = useState("na_empresa")
    const [enderecoEntrevista, setEnderecoEntrevista] = useState("")
    const [tipoSelecao, setTipoSelecao] = useState("presencial")
    const [expansiva, setExpansiva] = useState(false)
    const [emailContatoEmpresa, setEmailContatoEmpresa] = useState("")
    const [telefoneResponsavel, setTelefoneResponsavel] = useState("")
    const [escolaridadeMinima, setEscolaridadeMinima] = useState("")
    // S-EMP-AUD-042: data prevista da seleção — bloqueante só na CRIAÇÃO (ver `handleSave`);
    // a edição de vaga já existente (`handleSaveStatus`) nunca lê nem exige este campo, de
    // propósito — vagas antigas nasceram com `data_selecao_prevista = NULL` e não podem travar
    // a equipe numa correção não relacionada (AC6).
    const [dataSelecaoPrevista, setDataSelecaoPrevista] = useState("")
    // Edição completa: campos que antes só a empresa preenchia.
    const [limiteCurriculos, setLimiteCurriculos] = useState("")
    const [cargaTexto, setCargaTexto] = useState("")

    // Carga horária estruturada
    const [cargaTipo, setCargaTipo] = useState("horario_comercial")
    const [cargaHoras, setCargaHoras] = useState("")
    const [cargaEscalaT, setCargaEscalaT] = useState("")
    const [cargaEscalaF, setCargaEscalaF] = useState("")
    const [cargaDias, setCargaDias] = useState("Seg à Sex")
    const [cargaTrabSabado, setCargaTrabSabado] = useState(false)
    const [cargaSabadoAte, setCargaSabadoAte] = useState("12:00")

    // S-EMP-GES-13: Unidade de Tratamento (sucessora da "Ancoragem", só unidade específica) e Unidade de
    // Currículos (unidade_destino, SQS-41: Toda a Rede ou unidade). Vaga antiga sem unidade de
    // tratamento continua salvando sem ela (D12): `tratamentoOriginal` diz se a vaga já tinha.
    const [unidadeTratamento, setUnidadeTratamento] = useState("")
    const [tratamentoOriginal, setTratamentoOriginal] = useState<string | null>(null)
    const [unidadeDestino, setUnidadeDestino] = useState("")
    const errosUnidades = useErrosUnidades()

    // Setor / Área da vaga
    const [setoresMarcados, setSetoresMarcados] = useState<string[]>([])

    // PCD
    const [pcdVaga, setPcdVaga] = useState(false)
    const [pcdTipo, setPcdTipo] = useState("")
    const [pcdHomologado, setPcdHomologado] = useState(false)

    const supabase = createClient()

    useEffect(() => {
        if (open) carregarDadosPreAbertura()
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open])

    const carregarDadosPreAbertura = async () => {
        setFetching(true)
        setErro("")
        try {
            const { data: empData } = await supabase.from('empresas').select('*').eq('ativa', true)
            if (empData) setEmpresas(empData)

            const { data: udData } = await supabase.from('unidades_cuca').select('id, nome').eq('ativo', true).order('nome')
            if (udData) setUnidadesAtivas(udData.map(u => ({ id: u.id, nome: u.nome })))

            if (vaga) {
                setEmpresaId(vaga.empresa_id)
                setTitulo(vaga.titulo)
                setDescricao(vaga.descricao)
                setRequisitos(vaga.requisitos || "")
                setSalario(vaga.salario || "")
                setBeneficios(vaga.beneficios || "")
                setTipoContrato(vaga.tipo_contrato || "")
                setLocal(vaga.local || "")
                setTotalVagas(vaga.total_vagas.toString())
                setStatus(vaga.status)
                setFaixaEtaria(vaga.faixa_etaria || "")
                setLocalEntrevista(vaga.local_entrevista || "na_empresa")
                setEnderecoEntrevista(vaga.endereco_entrevista || "")
                setTipoSelecao(vaga.tipo_selecao || "")
                setExpansiva(vaga.expansiva || false)
                setEmailContatoEmpresa(vaga.email_contato_empresa || "")
                setTelefoneResponsavel(vaga.telefone_responsavel || "")
                setEscolaridadeMinima(vaga.escolaridade_minima || "")
                setDataSelecaoPrevista(vaga.data_selecao_prevista || "")
                setUnidadeDestino(vaga.unidade_destino || "")
                setUnidadeTratamento(vaga.unidade_tratamento || "")
                setTratamentoOriginal(vaga.unidade_tratamento ?? null)
                setSetoresMarcados(vaga.setor || [])
                setPcdVaga(vaga.pcd_vaga || false)
                setPcdTipo(vaga.pcd_tipo || "")
                setPcdHomologado(vaga.pcd_homologado || false)
                setLimiteCurriculos(vaga.limite_curriculos ? String(vaga.limite_curriculos) : "")
                setCargaTexto(vaga.carga_horaria || "")
                const p = parseCargaHoraria(vaga.carga_horaria || "")
                setCargaTipo(p.tipo)
                setCargaHoras(p.horas)
                setCargaEscalaT(p.escalaT)
                setCargaEscalaF(p.escalaF)
                setCargaDias(p.diasSemana)
                setCargaTrabSabado(p.trabSabado)
                setCargaSabadoAte(p.sabadoAte)
            } else {
                resetForm()
            }
        } catch (error) {
            console.error("Erro ao carregar dados pro modal:", error)
        } finally {
            setFetching(false)
        }
    }

    const resetForm = () => {
        setEmpresaId(""); setTitulo(""); setDescricao(""); setRequisitos("")
        setSalario(""); setBeneficios(""); setTipoContrato("clt"); setLocal("")
        setTotalVagas("1"); setStatus("pre_cadastro")
        setFaixaEtaria(""); setLocalEntrevista("na_empresa"); setEnderecoEntrevista("")
        setTipoSelecao("presencial"); setExpansiva(false); setEmailContatoEmpresa("")
        setTelefoneResponsavel(""); setEscolaridadeMinima(""); setUnidadeDestino(""); setSetoresMarcados([])
        setUnidadeTratamento(""); setTratamentoOriginal(null); errosUnidades.zerar()
        setDataSelecaoPrevista("")
        setLimiteCurriculos(""); setCargaTexto("")
        setPcdVaga(false); setPcdTipo(""); setPcdHomologado(false)
        setCargaTipo("horario_comercial"); setCargaHoras(""); setCargaEscalaT("")
        setCargaEscalaF(""); setCargaDias("Seg à Sex"); setCargaTrabSabado(false); setCargaSabadoAte("12:00")
        setErro("")
    }

    const handleSave = async () => {
        // S-EMP-GES-13 (AC9, AC11): as duas unidades são obrigatórias na criação.
        if (errosUnidades.mostrar(validarUnidadesVaga({ tratamento: unidadeTratamento, curriculos: unidadeDestino }))) {
            setErro("")
            return
        }
        if (!empresaId || !titulo || !descricao) return
        if (setoresMarcados.length === 0) {
            setErro("Selecione pelo menos uma área da vaga. Este campo é obrigatório.")
            return
        }
        // S-EMP-AUD-042: bloqueante só na criação — este é o caminho de `!vaga` (o botão só
        // chama `handleSave` quando não há `vaga`; edição de vaga existente vai por
        // `handleSaveStatus`, que não toca este campo — ver AC6).
        const dataSelecaoValidada = validarDataSelecaoPrevista(dataSelecaoPrevista)
        if (!dataSelecaoValidada.ok) {
            setErro(dataSelecaoValidada.erro)
            return
        }
        setErro("")
        setLoading(true)
        try {
            const cargaHoraria = buildCargaHoraria(cargaTipo, cargaHoras, cargaEscalaT, cargaEscalaF, cargaDias, cargaTrabSabado, cargaSabadoAte)

            // Número sequencial atômico via RPC (evita race condition)
            let numero_vaga: number | undefined
            if (!vaga) {
                const { data: seqData, error: seqError } = await supabase.rpc("next_numero_vaga")
                if (seqError) throw new Error("Erro ao gerar número de vaga: " + seqError.message)
                numero_vaga = seqData as number
            }

            const payload = {
                empresa_id: empresaId,
                titulo,
                descricao,
                requisitos: requisitos || null,
                salario: salario || null,
                beneficios: beneficios || null,
                tipo_contrato: tipoContrato,
                carga_horaria: cargaHoraria || null,
                local: local || null,
                data_selecao_prevista: dataSelecaoValidada.valor,
                // unidade_cuca recebe o nome da Unidade de Tratamento pelo gatilho do banco.
                unidade_tratamento: unidadeTratamento,
                unidade_destino: unidadeDestino,
                setor: setoresMarcados,
                total_vagas: parseInt(totalVagas) || 1,
                status,
                faixa_etaria: faixaEtaria,
                local_entrevista: localEntrevista,
                endereco_entrevista: enderecoEntrevista || null,
                tipo_selecao: tipoSelecao,
                expansiva,
                email_contato_empresa: emailContatoEmpresa || null,
                telefone_responsavel: telefoneResponsavel || null,
                escolaridade_minima: escolaridadeMinima || null,
                data_abertura: status === 'aberta' ? new Date().toISOString() : null,
                pcd_vaga: pcdVaga,
                pcd_tipo: pcdVaga ? (pcdTipo || null) : null,
                pcd_homologado: pcdVaga ? pcdHomologado : false,
                ...(numero_vaga !== undefined && { numero_vaga }),
            }

            if (vaga) {
                const { error } = await supabase.from('vagas').update(payload).eq('id', vaga.id)
                if (error) throw error
            } else {
                const { error } = await supabase.from('vagas').insert(payload)
                if (error) throw error
            }

            onSuccess()
            onOpenChange(false)
            resetForm()
        } catch (error: unknown) {
            console.error("Erro ao salvar vaga:", error)
            const msg = error instanceof Error ? error.message : String(error)
            setErro(msg || "Erro ao salvar vaga. Verifique suas permissões.")
        } finally {
            setLoading(false)
        }
    }

    const canEdit = hasPermission("empreg_vagas", "update") || hasPermission("empreg_vagas", "create")
    // Edição completa: quem tem a permissão própria (e o "editar" de vagas, que é o que o banco exige)
    // altera também os campos preenchidos pela empresa. Developer passa direto pelo hasPermission.
    const podeEditarCompleto = !!vaga && hasPermission("empreg_vagas", "update") && hasPermission(EPM_EDICAO_COMPLETA.vaga, "read")
    // Campos preenchidos pela empresa — sem a edição completa, CUCA não edita
    const camposEmpresaReadOnly = !!vaga && !podeEditarCompleto

    const handleSaveStatus = async () => {
        if (!vaga) return
        // S-EMP-GES-13 (AC13): vaga que já tem unidade de tratamento não pode ficar sem; vaga antiga
        // sem unidade salva normalmente sem ela.
        const errosU = validarUnidadesVaga(
            { tratamento: unidadeTratamento, curriculos: unidadeDestino },
            { obrigatoria: { tratamento: tratamentoOriginal !== null } },
        )
        if (temErros(errosU)) {
            errosUnidades.mostrar(errosU)
            setErro("")
            return
        }
        if (setoresMarcados.length === 0) {
            setErro("Selecione pelo menos uma área da vaga. Este campo é obrigatório.")
            return
        }
        if (podeEditarCompleto && (!empresaId || !titulo.trim() || !descricao.trim())) {
            setErro("Empresa, título e descrição da vaga não podem ficar vazios.")
            return
        }
        setErro("")
        setLoading(true)
        try {
            // Endereço da entrevista e PCD ficam nos controles da Rede CUCA; vão só se mudaram.
            const original: Record<string, string | number | boolean | null> = {
                endereco_entrevista: localEntrevista === "na_empresa" ? (vaga.endereco_entrevista ?? null) : null,
                pcd_vaga: vaga.pcd_vaga ?? false,
                pcd_tipo: vaga.pcd_tipo ?? null,
                pcd_homologado: vaga.pcd_homologado ?? false,
            }
            const atual: Record<string, string | number | boolean | null> = {
                // O campo só aparece com entrevista "na empresa"; fora disso não mexe no endereço.
                endereco_entrevista: localEntrevista === "na_empresa" ? enderecoEntrevista : null,
                pcd_vaga: pcdVaga,
                pcd_tipo: pcdVaga ? pcdTipo : null,
                pcd_homologado: pcdVaga ? pcdHomologado : false,
            }
            if (podeEditarCompleto) {
                Object.assign(original, {
                    empresa_id: vaga.empresa_id,
                    titulo: vaga.titulo,
                    descricao: vaga.descricao,
                    requisitos: vaga.requisitos,
                    tipo_contrato: vaga.tipo_contrato,
                    salario: vaga.salario,
                    total_vagas: vaga.total_vagas,
                    faixa_etaria: vaga.faixa_etaria,
                    carga_horaria: vaga.carga_horaria,
                    local: vaga.local,
                    data_selecao_prevista: vaga.data_selecao_prevista,
                    escolaridade_minima: vaga.escolaridade_minima,
                    beneficios: vaga.beneficios,
                    limite_curriculos: vaga.limite_curriculos,
                    tipo_selecao: vaga.tipo_selecao,
                    // O formulário abre com "na_empresa" quando o banco está vazio: mesmo ponto de partida.
                    local_entrevista: vaga.local_entrevista || "na_empresa",
                })
                Object.assign(atual, {
                    empresa_id: empresaId,
                    titulo,
                    descricao,
                    requisitos,
                    tipo_contrato: tipoContrato,
                    salario,
                    total_vagas: inteiroOuNull(totalVagas) ?? 1,
                    faixa_etaria: faixaEtaria,
                    carga_horaria: cargaTexto,
                    local,
                    data_selecao_prevista: dataSelecaoPrevista,
                    escolaridade_minima: escolaridadeMinima,
                    beneficios,
                    limite_curriculos: inteiroOuNull(limiteCurriculos),
                    tipo_selecao: tipoSelecao,
                    local_entrevista: localEntrevista,
                })
            }
            const alterados = camposAlterados(original, atual)

            // S-EMP-GES-13: não grava mais unidade_cuca daqui; o banco copia o nome da Unidade de
            // Tratamento quando ela é escolhida ou trocada. Vaga antiga sem unidade não envia o campo.
            const { data: salvas, error } = await supabase.from('vagas').update({
                ...alterados,
                status,
                ...(unidadeTratamento ? { unidade_tratamento: unidadeTratamento } : {}),
                unidade_destino: unidadeDestino,
                setor: setoresMarcados,
                expansiva,
                email_contato_empresa: emailContatoEmpresa || null,
                telefone_responsavel: telefoneResponsavel || null,
                data_abertura: status === 'aberta' ? new Date().toISOString() : undefined,
            }).eq('id', vaga.id).select('id')
            if (error) throw error
            // RLS sem permissão não dá erro: só não altera nenhuma linha.
            if (!salvas || salvas.length === 0) throw new Error("A vaga não foi salva: seu perfil não tem permissão para editar vagas.")
            onSuccess()
            onOpenChange(false)
        } catch (error: unknown) {
            const msg = error instanceof Error ? error.message : String(error)
            setErro(msg || "Erro ao salvar.")
        } finally {
            setLoading(false)
        }
    }

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>{vaga ? `Vaga: ${titulo || "—"}` : "Cadastrar Nova Vaga"}</DialogTitle>
                    <DialogDescription>
                        {vaga
                            ? podeEditarCompleto
                                ? "Você tem a edição completa: pode alterar todos os campos da vaga, inclusive os preenchidos pela empresa."
                                : "As informações da vaga foram preenchidas pela empresa. O CUCA pode alterar status, unidade e divulgação."
                            : "Preencha os detalhes da oportunidade de emprego ou estágio."}
                    </DialogDescription>
                </DialogHeader>

                {fetching ? (
                    <div className="py-10 text-center"><Loader2 className="h-6 w-6 animate-spin mx-auto text-muted-foreground" /></div>
                ) : (
                    <div className="grid gap-6 py-4">

                        {/* Aviso quando visualizando vaga existente */}
                        {camposEmpresaReadOnly && (
                            <div className="flex items-start gap-2 text-sm text-amber-600 bg-amber-500/10 border border-amber-500/30 rounded-lg p-3">
                                <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" />
                                <span>Os dados abaixo foram preenchidos pela empresa e são de responsabilidade dela. O CUCA não pode alterá-los.</span>
                            </div>
                        )}

                        {podeEditarCompleto && (
                            <div className="flex items-start gap-2 text-sm text-sky-700 dark:text-sky-300 bg-sky-500/10 border border-sky-500/30 rounded-lg p-3">
                                <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" />
                                <span>Os dados abaixo foram preenchidos pela empresa. Ao salvar, só os campos que você alterar são gravados.</span>
                            </div>
                        )}

                        {/* Empresa */}
                        <div className="grid gap-4">
                            <div className="space-y-2">
                                <Label>Empresa Parceira {!camposEmpresaReadOnly && "*"}</Label>
                                {camposEmpresaReadOnly ? (
                                    <p className="text-sm font-medium px-3 py-2 bg-muted rounded-md">{empresas.find(e => e.id === empresaId)?.nome || empresaId}</p>
                                ) : (
                                    <Select value={empresaId} onValueChange={setEmpresaId}>
                                        <SelectTrigger className="w-full max-md:h-11"><SelectValue placeholder="Selecione a empresa" /></SelectTrigger>
                                        <SelectContent>
                                            {/* Empresa inativa não vem na lista; a atual continua aparecendo. */}
                                            {empresaId && !empresas.some(e => e.id === empresaId) && (
                                                <SelectItem value={empresaId}>Empresa atual (inativa)</SelectItem>
                                            )}
                                            {empresas.map(e => <SelectItem key={e.id} value={e.id}>{e.nome} - {e.cnpj}</SelectItem>)}
                                        </SelectContent>
                                    </Select>
                                )}
                            </div>
                        </div>

                        {/* S-EMP-GES-13: Unidade de Tratamento + Unidade de Currículos (editáveis pelo CUCA) */}
                        <CamposUnidadesVaga
                            unidades={unidadesAtivas}
                            tratamento={unidadeTratamento}
                            curriculos={unidadeDestino}
                            onTratamentoChange={setUnidadeTratamento}
                            onCurriculosChange={setUnidadeDestino}
                            erros={errosUnidades.erros}
                            onLimparErro={errosUnidades.limpar}
                            refTratamento={errosUnidades.refTratamento}
                            refCurriculos={errosUnidades.refCurriculos}
                            tratamentoObrigatorio={!vaga || tratamentoOriginal !== null}
                            avisoVagaAntiga={!!vaga && tratamentoOriginal === null}
                            idPrefixo="vaga-modal"
                            ladoALado
                        />

                        {/* S-EMP-GES-13 (AC14): quem liberou a vaga, com data e hora (só na edição). */}
                        {vaga && <LiberadoPorVaga vaga={vaga} />}

                        {/* Dados da vaga — somente leitura quando editando */}
                        <div className={`grid gap-4 ${camposEmpresaReadOnly ? "opacity-70 pointer-events-none" : ""}`}>
                            <div className="space-y-2">
                                <Label>Título da Vaga *</Label>
                                <Input value={titulo} onChange={e => setTitulo(e.target.value)} placeholder="Ex: Jovem Aprendiz Administrativo" readOnly={camposEmpresaReadOnly} />
                            </div>
                            <div className="space-y-2">
                                <Label>Descrição da Vaga *</Label>
                                <Textarea value={descricao} onChange={e => setDescricao(e.target.value)} placeholder="Descreva as atividades..." className="h-24" readOnly={camposEmpresaReadOnly} />
                            </div>
                            <div className="space-y-2">
                                <Label>Requisitos e Perfil Desejado</Label>
                                <Textarea value={requisitos} onChange={e => setRequisitos(e.target.value)} placeholder="Conhecimento em informática, boa comunicação..." readOnly={camposEmpresaReadOnly} />
                            </div>
                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                                <div className="space-y-2">
                                    <Label>Tipo de Contrato</Label>
                                    {camposEmpresaReadOnly ? (
                                        <p className="text-sm font-medium px-3 py-2 bg-muted rounded-md">{tipoContrato || "—"}</p>
                                    ) : (
                                        <Select value={tipoContrato} onValueChange={setTipoContrato}>
                                            <SelectTrigger><SelectValue placeholder="Tipo de contrato" /></SelectTrigger>
                                            <SelectContent>
                                                {/* Valor gravado por outro formulário (ex.: "CLT") continua aparecendo. */}
                                                {opcoesComAtual(TIPOS_CONTRATO_MODAL.map(t => t.value), tipoContrato).map(v => (
                                                    <SelectItem key={v} value={v}>{TIPOS_CONTRATO_MODAL.find(t => t.value === v)?.label ?? v}</SelectItem>
                                                ))}
                                            </SelectContent>
                                        </Select>
                                    )}
                                </div>
                                <div className="space-y-2">
                                    <Label>Salário / Bolsa</Label>
                                    <Input value={salario} readOnly={camposEmpresaReadOnly} onChange={e => setSalario(e.target.value)} placeholder="R$ 0,00" className={camposEmpresaReadOnly ? "bg-muted" : ""} />
                                </div>
                                <div className="space-y-2">
                                    <Label>Total de Vagas</Label>
                                    <Input type="number" value={totalVagas} readOnly={camposEmpresaReadOnly} onChange={e => setTotalVagas(e.target.value)} className={camposEmpresaReadOnly ? "bg-muted" : ""} />
                                </div>
                            </div>
                            <div className="space-y-2">
                                <Label>Faixa Etária *</Label>
                                <Select value={faixaEtaria} onValueChange={setFaixaEtaria} disabled={camposEmpresaReadOnly}>
                                    <SelectTrigger className={!faixaEtaria ? "border-amber-500/60" : ""}><SelectValue placeholder="Selecione a faixa etária..." /></SelectTrigger>
                                    <SelectContent>
                                        <SelectItem value="A partir de 14 anos">A partir de 14 anos</SelectItem>
                                        <SelectItem value="Maior de 18 anos">Maior de 18 anos</SelectItem>
                                    </SelectContent>
                                </Select>
                            </div>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                <div className="space-y-2">
                                    <Label>Carga Horária</Label>
                                    {camposEmpresaReadOnly ? (
                                        <p className="text-sm font-medium px-3 py-2 bg-muted rounded-md">{vaga?.carga_horaria || "—"}</p>
                                    ) : vaga ? (
                                        // Edição: texto livre, para não reescrever o que a empresa digitou.
                                        <Input value={cargaTexto} onChange={e => setCargaTexto(e.target.value)} placeholder="Ex: 8h/dia | Seg à Sex" />
                                    ) : (
                                        <div className="space-y-2">
                                            <div className="flex gap-2">
                                                {(["horario_comercial", "escala", "jornada_corrida"] as const).map(t => (
                                                    <button key={t} type="button" onClick={() => setCargaTipo(t)}
                                                        className={`text-xs px-2 py-1.5 max-md:min-h-11 rounded-lg border transition-colors ${cargaTipo === t ? "bg-cuca-blue text-white border-cuca-blue" : "border-border text-muted-foreground hover:border-cuca-blue/50"}`}>
                                                        {t === "horario_comercial" ? "Comercial" : t === "escala" ? "Escala" : "Corrida"}
                                                    </button>
                                                ))}
                                            </div>
                                            {cargaTipo === "escala" && (
                                                <div className="flex items-center gap-2">
                                                    <Input className="w-16 text-center text-base md:text-sm" value={cargaEscalaT} onChange={e => setCargaEscalaT(e.target.value)} placeholder="6" />
                                                    <span className="text-muted-foreground">x</span>
                                                    <Input className="w-16 text-center text-base md:text-sm" value={cargaEscalaF} onChange={e => setCargaEscalaF(e.target.value)} placeholder="2" />
                                                </div>
                                            )}
                                            {(cargaTipo === "horario_comercial" || cargaTipo === "jornada_corrida") && (
                                                <div className="flex items-center gap-2">
                                                    <Input className="w-16 text-center text-base md:text-sm" value={cargaHoras} onChange={e => setCargaHoras(e.target.value)} placeholder="8" />
                                                    <span className="text-xs text-muted-foreground">h/dia</span>
                                                </div>
                                            )}
                                            {buildCargaHoraria(cargaTipo, cargaHoras, cargaEscalaT, cargaEscalaF, cargaDias, cargaTrabSabado, cargaSabadoAte) && (
                                                <p className="text-xs text-muted-foreground">{buildCargaHoraria(cargaTipo, cargaHoras, cargaEscalaT, cargaEscalaF, cargaDias, cargaTrabSabado, cargaSabadoAte)}</p>
                                            )}
                                        </div>
                                    )}
                                </div>
                                <div className="space-y-2">
                                    <Label>Localização da Vaga</Label>
                                    <Input value={local} readOnly={camposEmpresaReadOnly} onChange={e => setLocal(e.target.value)} className={camposEmpresaReadOnly ? "bg-muted" : ""} />
                                </div>
                            </div>
                            {/* Data prevista da seleção — S-EMP-AUD-042: bloqueante só na
                                criação (`!vaga`); vaga já existente é só leitura aqui, igual aos
                                demais campos preenchidos pela empresa. */}
                            <div className="space-y-2">
                                <Label>Data prevista da seleção {!vaga && "*"}</Label>
                                <Input
                                    type="date"
                                    min={!vaga ? hojeBrasilISO() : undefined}
                                    value={dataSelecaoPrevista}
                                    readOnly={camposEmpresaReadOnly}
                                    onChange={e => setDataSelecaoPrevista(e.target.value)}
                                    className={camposEmpresaReadOnly ? "bg-muted" : ""}
                                />
                            </div>

                            {/* Demais campos do formulário da empresa — aparecem na vaga já cadastrada;
                                editáveis só com a edição completa. */}
                            {vaga && (
                                <>
                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                        <div className="space-y-2">
                                            <Label>Escolaridade Mínima</Label>
                                            <Select value={escolaridadeMinima || SEM_ESCOLARIDADE} onValueChange={v => setEscolaridadeMinima(v === SEM_ESCOLARIDADE ? "" : v)} disabled={camposEmpresaReadOnly}>
                                                <SelectTrigger><SelectValue /></SelectTrigger>
                                                <SelectContent>
                                                    <SelectItem value={SEM_ESCOLARIDADE}>Não exigida</SelectItem>
                                                    {opcoesComAtual(ESCOLARIDADES, escolaridadeMinima).map(e => <SelectItem key={e} value={e}>{e}</SelectItem>)}
                                                </SelectContent>
                                            </Select>
                                        </div>
                                        <div className="space-y-2">
                                            <Label>Quantos currículos a empresa quer analisar</Label>
                                            <Input type="number" min="1" value={limiteCurriculos} readOnly={camposEmpresaReadOnly} onChange={e => setLimiteCurriculos(e.target.value)} placeholder="Em branco = sem limite" className={camposEmpresaReadOnly ? "bg-muted" : ""} />
                                        </div>
                                    </div>
                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                        <div className="space-y-2">
                                            <Label>Tipo de Processo Seletivo</Label>
                                            <Select value={tipoSelecao} onValueChange={setTipoSelecao} disabled={camposEmpresaReadOnly}>
                                                <SelectTrigger><SelectValue placeholder="Não informado" /></SelectTrigger>
                                                <SelectContent>
                                                    {opcoesComAtual(Object.keys(TIPOS_SELECAO), tipoSelecao).map(v => <SelectItem key={v} value={v}>{TIPOS_SELECAO[v] ?? v}</SelectItem>)}
                                                </SelectContent>
                                            </Select>
                                        </div>
                                        <div className="space-y-2">
                                            <Label>Local da Entrevista</Label>
                                            <Select value={localEntrevista} onValueChange={setLocalEntrevista} disabled={camposEmpresaReadOnly}>
                                                <SelectTrigger><SelectValue placeholder="Não informado" /></SelectTrigger>
                                                <SelectContent>
                                                    {opcoesComAtual(Object.keys(LOCAIS_ENTREVISTA), localEntrevista).map(v => <SelectItem key={v} value={v}>{LOCAIS_ENTREVISTA[v] ?? v}</SelectItem>)}
                                                </SelectContent>
                                            </Select>
                                        </div>
                                    </div>
                                    <div className="space-y-2">
                                        <Label>Benefícios</Label>
                                        <Textarea value={beneficios} readOnly={camposEmpresaReadOnly} onChange={e => setBeneficios(e.target.value)} placeholder="Ex: Vale Transporte, Vale Refeição" />
                                    </div>
                                </>
                            )}
                        </div>

                        {/* Status + Área + Expansiva — editável pela CUCA (as unidades ficam no topo, S-EMP-GES-13) */}
                        <div className="space-y-4 bg-muted/40 p-4 rounded-xl border">
                            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Controles da Rede CUCA</p>

                            {/* Área / Setor — obrigatório */}
                            <div className="space-y-2">
                                <Label className="font-medium">Área da Vaga *</Label>
                                <div className="grid grid-cols-1 gap-1.5 max-h-48 overflow-y-auto pr-1">
                                    {[
                                        "Serviços Gerais (limpeza, portaria, zeladoria)",
                                        "Construção Civil (pedreiro, ajudante, eletricista, encanador)",
                                        "Logística e Entregas (estoque, separação, entregador, motorista)",
                                        "Comércio e Vendas (vendedor, caixa, atendimento)",
                                        "Alimentação (cozinha, garçom, lanchonete)",
                                        "Tecnologia (suporte técnico, programação, dados)",
                                        "Criativo / Digital (design, vídeo, redes sociais)",
                                        "Beleza e Estética (barbeiro, manicure, cabeleireiro)",
                                        "Cuidados Pessoais (babá, cuidador de idosos)",
                                        "Administrativo / Escritório (recepção, auxiliar administrativo)",
                                        "Produção (auxiliar, analista e tecnico)",
                                    ].map(s => (
                                        <label key={s} className={`flex items-center gap-2 rounded-lg border px-3 py-1.5 cursor-pointer text-sm transition-colors ${setoresMarcados.includes(s) ? "border-cuca-blue bg-cuca-blue/10 text-cuca-blue font-medium" : "border-border hover:border-cuca-blue/40"}`}>
                                            <input
                                                type="checkbox"
                                                className="accent-blue-600"
                                                checked={setoresMarcados.includes(s)}
                                                onChange={() => setSetoresMarcados(prev => prev.includes(s) ? prev.filter(x => x !== s) : [...prev, s])}
                                            />
                                            {s}
                                        </label>
                                    ))}
                                </div>
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-center">
                                <div className="space-y-2">
                                    <Label>Status da Vaga</Label>
                                    <Select value={status} onValueChange={setStatus}>
                                        <SelectTrigger><SelectValue /></SelectTrigger>
                                        <SelectContent>
                                            <SelectItem value="pre_cadastro">Pré-Cadastro (Rascunho)</SelectItem>
                                            {/* S-EMP-GES-04: nenhuma vaga nasce publicada — passa pela análise do setor e é
                                                liberada depois (o banco também recusa criar vaga já aberta). */}
                                            {vaga && <SelectItem value="aberta">Pública / Aberta</SelectItem>}
                                            <SelectItem value="preenchida">Preenchida</SelectItem>
                                            <SelectItem value="cancelada">Cancelada</SelectItem>
                                        </SelectContent>
                                    </Select>
                                </div>
                                <div className="flex flex-row items-start space-x-3 space-y-0 sm:mt-6">
                                    <Checkbox id="expansiva" checked={expansiva} onCheckedChange={c => setExpansiva(c as boolean)} />
                                    <div className="space-y-1 leading-none">
                                        <Label htmlFor="expansiva">Vaga Expansiva</Label>
                                        <p className="text-sm text-muted-foreground">Divulgada para todas as unidades do CUCA.</p>
                                    </div>
                                </div>
                            </div>
                            {/* Endereço da entrevista (condicional: na_empresa) */}
                            {localEntrevista === "na_empresa" && (
                                <div className="space-y-2">
                                    <Label>Endereço da Entrevista</Label>
                                    <Input
                                        value={enderecoEntrevista}
                                        onChange={e => setEnderecoEntrevista(e.target.value)}
                                        placeholder="Rua, número, bairro — endereço da empresa contratante"
                                    />
                                </div>
                            )}

                            {/* Contato da empresa — editável pelo CUCA para correções */}
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                <div className="space-y-2">
                                    <Label>E-mail para envio de CVs</Label>
                                    <Input
                                        value={emailContatoEmpresa}
                                        onChange={e => setEmailContatoEmpresa(e.target.value)}
                                        placeholder="rh@empresa.com.br"
                                        type="email"
                                    />
                                    <p className="text-xs text-muted-foreground">Usado para enviar currículos por e-mail.</p>
                                </div>
                                <div className="space-y-2">
                                    <Label>Telefone do Responsável (RH)</Label>
                                    <Input
                                        value={telefoneResponsavel}
                                        onChange={e => setTelefoneResponsavel(e.target.value)}
                                        placeholder="(85) 99999-9999"
                                        type="tel"
                                    />
                                    <p className="text-xs text-muted-foreground">Usado para envio de feedback via WhatsApp.</p>
                                </div>
                            </div>

                            {/* PCD */}
                            <div className="space-y-2">
                                <div className="flex items-center gap-3">
                                    <Checkbox id="pcdVaga" checked={pcdVaga} onCheckedChange={c => { setPcdVaga(c as boolean); if (!c) { setPcdTipo(""); setPcdHomologado(false) } }} />
                                    <Label htmlFor="pcdVaga" className="cursor-pointer">Vaga para PCD</Label>
                                </div>
                                {pcdVaga && (
                                    <div className="pl-7 space-y-2">
                                        <Input value={pcdTipo} onChange={e => setPcdTipo(e.target.value)} placeholder="Tipo de deficiência (opcional)" className="text-base md:text-sm" />
                                        <div className="flex items-center gap-2">
                                            <Checkbox id="pcdHomologado" checked={pcdHomologado} onCheckedChange={c => setPcdHomologado(c as boolean)} />
                                            <Label htmlFor="pcdHomologado" className="text-sm cursor-pointer">Homologado para PCD</Label>
                                        </div>
                                    </div>
                                )}
                            </div>
                        </div>


                        {/* Erro */}
                        {erro && (
                            <div className="flex items-start gap-2 text-sm text-destructive bg-destructive/10 border border-destructive/30 rounded-lg p-3">
                                <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" />
                                <span>{erro}</span>
                            </div>
                        )}

                        {/* Ações: DialogFooter gruda embaixo quando o modal rola (S-RESP-02) */}
                        <DialogFooter className="mt-2 max-md:[&_button]:h-11">
                            <Button variant="outline" onClick={() => onOpenChange(false)} disabled={loading}>
                                {canEdit ? "Cancelar" : "Fechar"}
                            </Button>
                            {canEdit && (
                                <Button
                                    className="bg-cuca-blue hover:bg-sky-800 text-white"
                                    onClick={vaga ? handleSaveStatus : handleSave}
                                    disabled={loading || (!vaga && (!empresaId || !titulo || !descricao || !dataSelecaoPrevista)) || setoresMarcados.length === 0}
                                >
                                    {loading ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <Save className="h-4 w-4 mr-2" />}
                                    {vaga ? "Salvar Alterações" : "Salvar Vaga"}
                                </Button>
                            )}
                        </DialogFooter>
                    </div>
                )}
            </DialogContent>
        </Dialog>
    )
}
