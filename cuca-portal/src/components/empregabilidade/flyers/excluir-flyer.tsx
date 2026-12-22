"use client"

import { useState } from "react"
import { Loader2 } from "lucide-react"
import toast from "react-hot-toast"
import {
    AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
    AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { chamarFlyer } from "@/lib/empregabilidade/flyer/tela"

// S-EMP-FLY-03 (AC6): confirmação de exclusão, usada na lista e na página do flyer.
export function ExcluirFlyerDialog({ flyer, onFechar, onExcluido }: {
    flyer: { id: string; nome: string } | null
    onFechar: () => void
    onExcluido: () => void
}) {
    const [excluindo, setExcluindo] = useState(false)

    const excluir = async () => {
        if (!flyer) return
        setExcluindo(true)
        try {
            await chamarFlyer(`/api/empregabilidade/flyers/${flyer.id}`, { method: "DELETE" }, "Não foi possível excluir o flyer.")
            toast.success("Flyer excluído.")
            onExcluido()
        } catch (e) {
            toast.error((e as Error).message)
        } finally {
            setExcluindo(false)
        }
    }

    return (
        <AlertDialog open={flyer !== null} onOpenChange={aberto => { if (!aberto && !excluindo) onFechar() }}>
            <AlertDialogContent>
                <AlertDialogHeader>
                    <AlertDialogTitle>Excluir este flyer?</AlertDialogTitle>
                    <AlertDialogDescription>
                        O flyer de {flyer?.nome} sai da lista e as imagens dele são apagadas. Não dá para desfazer.
                    </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                    <AlertDialogCancel disabled={excluindo}>Cancelar</AlertDialogCancel>
                    <Button variant="destructive" onClick={excluir} disabled={excluindo}>
                        {excluindo && <Loader2 className="h-4 w-4 mr-2 animate-spin" aria-hidden />} Excluir
                    </Button>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    )
}
