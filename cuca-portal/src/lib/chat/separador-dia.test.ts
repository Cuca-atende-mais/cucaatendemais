// S-ATD-01 (AC11): agrupamento por dia no fuso de Fortaleza, com relógio fixo.
import { describe, expect, it } from "vitest"
import { agruparPorDia, chaveDiaFortaleza, rotuloDia } from "./separador-dia"

// 02/12/2026 às 15:00 em Fortaleza (18:00 UTC).
const AGORA = new Date("2026-12-02T18:00:00Z")

const msg = (id: string, created_at: string) => ({ id, created_at })

describe("chaveDiaFortaleza — dia no calendário de Fortaleza", () => {
    it("01:00 UTC de 01/12 ainda é 30/11 em Fortaleza (22:00)", () => {
        expect(chaveDiaFortaleza("2026-12-01T01:00:00Z")).toBe("2026-11-30")
    })

    it("03:00 UTC de 01/12 já é 01/12 em Fortaleza (00:00)", () => {
        expect(chaveDiaFortaleza("2026-12-01T03:00:00Z")).toBe("2026-12-01")
    })

    it("02:59:59 UTC ainda é o dia anterior", () => {
        expect(chaveDiaFortaleza("2026-12-01T02:59:59Z")).toBe("2026-11-30")
    })

    it("instante inválido devolve vazio, sem lançar erro", () => {
        expect(chaveDiaFortaleza("não é data")).toBe("")
    })
})

describe("rotuloDia — Hoje, Ontem ou DD/MM/AAAA", () => {
    it("hoje em Fortaleza vira 'Hoje'", () => {
        expect(rotuloDia("2026-12-02", AGORA)).toBe("Hoje")
    })

    it("o dia anterior vira 'Ontem'", () => {
        expect(rotuloDia("2026-12-01", AGORA)).toBe("Ontem")
    })

    it("dois dias atrás vira a data completa", () => {
        expect(rotuloDia("2026-11-30", AGORA)).toBe("30/11/2026")
    })

    it("'Ontem' na virada de ano (hoje 01/01/2027, ontem 31/12/2026)", () => {
        const virada = new Date("2027-01-01T12:00:00Z")
        expect(rotuloDia("2026-12-31", virada)).toBe("Ontem")
        expect(rotuloDia("2026-12-30", virada)).toBe("30/12/2026")
    })

    it("'Ontem' na virada de mês com fevereiro (hoje 01/03/2027, ontem 28/02/2027)", () => {
        expect(rotuloDia("2027-02-28", new Date("2027-03-01T12:00:00Z"))).toBe("Ontem")
    })

    it("'Hoje' segue Fortaleza, não UTC: às 23h de 02/12 (02:00 UTC de 03/12) ainda é 02/12", () => {
        const noite = new Date("2026-12-03T02:00:00Z")
        expect(rotuloDia("2026-12-02", noite)).toBe("Hoje")
        expect(rotuloDia("2026-12-03", noite)).toBe("03/12/2026")
    })

    it("chave vazia (instante inválido) vira 'Sem data'", () => {
        expect(rotuloDia("", AGORA)).toBe("Sem data")
    })
})

describe("agruparPorDia — blocos de dias consecutivos", () => {
    it("lista vazia devolve vazio", () => {
        expect(agruparPorDia([], AGORA)).toEqual([])
    })

    it("mensagens de 3 dias geram 3 blocos, na ordem, com o rótulo de cada um", () => {
        const blocos = agruparPorDia([
            msg("a", "2026-11-28T13:00:00Z"),
            msg("b", "2026-11-28T14:00:00Z"),
            msg("c", "2026-12-01T12:00:00Z"),
            msg("d", "2026-12-02T12:00:00Z"),
            msg("e", "2026-12-02T17:00:00Z"),
        ], AGORA)
        expect(blocos.map(b => b.rotulo)).toEqual(["28/11/2026", "Ontem", "Hoje"])
        expect(blocos.map(b => b.mensagens.map(m => m.id))).toEqual([["a", "b"], ["c"], ["d", "e"]])
    })

    it("a mensagem das 22h de 30/11 em Fortaleza fica no bloco de 30/11, não no de 01/12", () => {
        const blocos = agruparPorDia([
            msg("noite", "2026-12-01T01:00:00Z"),
            msg("madrugada", "2026-12-01T03:00:00Z"),
        ], AGORA)
        expect(blocos.map(b => [b.rotulo, b.mensagens.map(m => m.id)])).toEqual([
            ["30/11/2026", ["noite"]],
            ["Ontem", ["madrugada"]],
        ])
    })

    it("mensagem nova do mesmo dia entra no bloco sem separador repetido", () => {
        const antes = [msg("a", "2026-12-02T12:00:00Z")]
        const depois = agruparPorDia([...antes, msg("b", "2026-12-02T12:05:00Z")], AGORA)
        expect(depois).toHaveLength(1)
        expect(depois[0].mensagens.map(m => m.id)).toEqual(["a", "b"])
    })

    it("mensagem nova depois da meia-noite abre um bloco novo (conversa aberta na virada)", () => {
        const depoisDaMeiaNoite = new Date("2026-12-03T03:05:00Z") // 00:05 de 03/12 em Fortaleza
        const blocos = agruparPorDia([
            msg("a", "2026-12-03T02:50:00Z"), // 23:50 de 02/12
            msg("b", "2026-12-03T03:05:00Z"), // 00:05 de 03/12
        ], depoisDaMeiaNoite)
        expect(blocos.map(b => b.rotulo)).toEqual(["Ontem", "Hoje"])
    })

    it("o id de cada bloco é único mesmo se o mesmo dia reaparecer fora de ordem", () => {
        const blocos = agruparPorDia([
            msg("a", "2026-12-02T12:00:00Z"),
            msg("b", "2026-12-01T12:00:00Z"),
            msg("c", "2026-12-02T13:00:00Z"),
        ], AGORA)
        const ids = blocos.map(b => b.id)
        expect(new Set(ids).size).toBe(ids.length)
    })
})
