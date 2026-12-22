"use client"

import Link from "next/link"
import { ImageIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { useUser } from "@/lib/auth/user-provider"
import { podeGerarFlyer } from "@/lib/empregabilidade/flyer/tela"
import { EPM_FLYER } from "@/lib/rbac/catalogo-empregabilidade-gestao"

// S-EMP-FLY-03 (AC3): atalho nas telas da vaga e da seleção. Abre o "Novo flyer" com a vaga já escolhida.
export function BotaoGerarFlyer({ vaga, className }: {
    vaga: { id: string; status?: string | null; liberada_por_usuario?: string | null }
    className?: string
}) {
    const { user, isDeveloper, hasPermission } = useUser()
    if (!podeGerarFlyer(vaga, { id: user?.id, developer: isDeveloper, temPermissao: hasPermission(EPM_FLYER.criar, "read") })) return null
    return (
        <Button asChild variant="outline" size="sm" className={className}>
            <Link href={`/empregabilidade/flyers/novo?vaga=${vaga.id}`}>
                <ImageIcon className="h-3.5 w-3.5 mr-1.5" aria-hidden /> Gerar flyer
            </Link>
        </Button>
    )
}
