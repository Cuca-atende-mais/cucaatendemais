// S-EMP-FLY-02 (AC9): ícones do flyer como SVG em data URI (o Satori desenha <img> com SVG de forma estável).
//
// Desenhos de pino, maleta, moedas, calendário, relógio, check e telefone copiados do lucide-react v0.564.0
// (licença ISC, https://lucide.dev/license): os componentes do pacote usam forwardRef, que o Satori não
// renderiza, e o pacote não expõe os desenhos para import. O ícone do WhatsApp e a faísca são próprios.

const DESENHOS = {
    maleta: `<path d="M12 12h.01"/><path d="M16 6V4a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v2"/><path d="M22 13a18.15 18.15 0 0 1-20 0"/><rect width="20" height="14" x="2" y="6" rx="2"/>`,
    moedas: `<circle cx="8" cy="8" r="6"/><path d="M18.09 10.37A6 6 0 1 1 10.34 18"/><path d="M7 6h1v4"/><path d="m16.71 13.88.7.71-2.82 2.82"/>`,
    calendario: `<path d="M8 2v4"/><path d="M16 2v4"/><rect width="18" height="18" x="3" y="4" rx="2"/><path d="M3 10h18"/>`,
    relogio: `<path d="M12 6v6l4 2"/><circle cx="12" cy="12" r="10"/>`,
} as const

export type NomeIconeContorno = keyof typeof DESENHOS

function dataUri(svg: string): string {
    return `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`
}

/** Ícone de contorno (selos). */
export function iconeContorno(nome: NomeIconeContorno, cor: string): string {
    return dataUri(
        `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="${cor}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${DESENHOS[nome]}</svg>`,
    )
}

/** Pino da linha do local: preenchido, com o miolo branco, como na referência. */
export function iconePino(cor: string): string {
    return dataUri(
        `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path fill="${cor}" d="M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0"/><circle cx="12" cy="10" r="3" fill="#ffffff"/></svg>`,
    )
}

/** Check dos itens: círculo cheio na cor do bloco, com o traço branco. */
export function iconeCheck(cor: string): string {
    return dataUri(
        `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><circle cx="12" cy="12" r="11" fill="${cor}"/><path d="m7.5 12.2 3 3 6-6" fill="none" stroke="#ffffff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
    )
}

/** WhatsApp: balão verde com o telefone (lucide) em branco. */
export function iconeWhatsApp(cor: string): string {
    return dataUri(
        `<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 48 48"><path fill="${cor}" d="M24 2C11.85 2 2 11.85 2 24c0 3.9 1.02 7.57 2.8 10.75L2 46l11.6-2.73A21.9 21.9 0 0 0 24 46c12.15 0 22-9.85 22-22S36.15 2 24 2z"/><g transform="translate(12.5 12.5) scale(0.96)"><path fill="#ffffff" d="M13.832 16.568a1 1 0 0 0 1.213-.303l.355-.465A2 2 0 0 1 17 15h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2A18 18 0 0 1 2 4a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v3a2 2 0 0 1-.8 1.6l-.468.351a1 1 0 0 0-.292 1.233 14 14 0 0 0 6.392 6.384"/></g></svg>`,
    )
}

/** Faísca amarela ao lado do cabeçalho, do título e da chamada. */
export function iconeFaisca(cor: string): string {
    return dataUri(
        `<svg xmlns="http://www.w3.org/2000/svg" width="30" height="44" viewBox="0 0 30 44" fill="none" stroke="${cor}" stroke-width="5" stroke-linecap="round"><path d="M4 4 15 13"/><path d="M9 22h17"/><path d="M5 40 13 30"/></svg>`,
    )
}
