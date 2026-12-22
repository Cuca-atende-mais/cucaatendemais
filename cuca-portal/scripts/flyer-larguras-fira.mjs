// Gera src/lib/empregabilidade/flyer/larguras-fira.ts: avanço (em milésimos do tamanho da fonte) de cada
// caractere da Fira Sans nos 3 pesos do flyer. O encaixe dos textos mede com essa tabela, porque o Satori
// não avisa quando um texto transborda. Rodar de novo só se trocar a fonte:
//   node scripts/flyer-larguras-fira.mjs
import { createRequire } from "node:module"
import { writeFileSync } from "node:fs"
const fontkit = createRequire(import.meta.url)("fontkit")
const pesos = { 500: "Medium", 600: "SemiBold", 700: "Bold" }
const extras = "—–•‘’“”…ºª€"
const cps = []
for (let c = 32; c <= 255; c++) if (c < 127 || c >= 160) cps.push(c)
for (const ch of extras) cps.push(ch.codePointAt(0))
const chars = cps.map(c => String.fromCodePoint(c)).join("")
const linhas = []
for (const [peso, nome] of Object.entries(pesos)) {
    const f = fontkit.openSync(`src/assets/flyer/fonts/FiraSans-${nome}.ttf`)
    const escala = 1000 / f.unitsPerEm
    linhas.push(`    ${peso}: [${cps.map(c => Math.round(f.glyphForCodePoint(c).advanceWidth * escala)).join(",")}],`)
}
writeFileSync("src/lib/empregabilidade/flyer/larguras-fira.ts", `// Gerado por scripts/flyer-larguras-fira.mjs a partir dos TTF em src/assets/flyer/fonts. Não editar à mão.
export const CARACTERES_MEDIDOS = ${JSON.stringify(chars)}

export const AVANCOS_POR_PESO: Record<500 | 600 | 700, number[]> = {
${linhas.join("\n")}
}
`)
console.log(cps.length, "caracteres")
