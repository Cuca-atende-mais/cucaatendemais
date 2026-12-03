"use client";

import { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";
import ChatSidebar from "@/components/chat/chat-sidebar";
import ChatWindow from "@/components/chat/chat-window";
import { ChatMasterDetail } from "@/components/chat/chat-master-detail";
import { Badge } from "@/components/ui/badge";

// Constante estável fora do componente — evita recriar canal Realtime a cada render
const CANAL_EMPREGABILIDADE = "Empregabilidade";

function EmpregabilidadeMensagensConteudo() {
    // S-EMP-GES-02: "Abrir no Atendimento" da tela Feedback chega com ?conversa=<id>.
    const searchParams = useSearchParams();
    const [activeConversationId, setActiveConversationId] = useState<string | null>(searchParams.get("conversa"));

    return (
        <div className="flex flex-col h-full overflow-hidden bg-background">
            <div className="px-4 sm:px-6 py-4 border-b bg-card">
                <h1 className="text-xl sm:text-2xl font-bold tracking-tight flex flex-wrap items-center gap-2 sm:gap-3">
                    Atendimento — Empregabilidade
                    <Badge variant="secondary" className="bg-cuca-blue/10 text-cuca-blue hover:bg-cuca-blue/20">empregoredecuca</Badge>
                </h1>
                <p className="text-muted-foreground text-sm mt-1">
                    Conversas e transbordos da instância de empregabilidade da Rede CUCA.
                </p>
            </div>
            <ChatMasterDetail
                activeConversationId={activeConversationId}
                sidebar={
                    <ChatSidebar
                        title="Empregabilidade"
                        activeConversationId={activeConversationId}
                        onSelectConversation={setActiveConversationId}
                        filterCanalTipo={CANAL_EMPREGABILIDADE}
                    />
                }
                chat={
                    <ChatWindow
                        conversationId={activeConversationId}
                        moduloAtendimento="atendimentos_empregabilidade"
                        separadorPorDia
                        onBack={() => setActiveConversationId(null)}
                    />
                }
            />
        </div>
    );
}

// useSearchParams exige boundary de Suspense no build estático.
export default function EmpregabilidadeMensagensPage() {
    return (
        <Suspense fallback={null}>
            <EmpregabilidadeMensagensConteudo />
        </Suspense>
    );
}
