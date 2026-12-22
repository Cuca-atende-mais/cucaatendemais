import { Badge } from "@/components/ui/badge"
import { ROTULO_STATUS_FLYER, type StatusFlyer } from "@/lib/empregabilidade/flyer/tela"

const CLASSE: Record<StatusFlyer, string> = {
    rascunho: "bg-amber-500/15 text-amber-700 dark:text-amber-400 border-amber-500/30",
    final: "bg-green-500/15 text-green-700 dark:text-green-400 border-green-500/30",
}

export function SeloStatusFlyer({ status }: { status: StatusFlyer }) {
    return <Badge variant="outline" className={CLASSE[status]}>{ROTULO_STATUS_FLYER[status]}</Badge>
}
