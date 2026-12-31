// Regras de dinheiro, tempo e datas. Sem dependencia de tela, para poder testar.
export type Income = { id: string; space_id: string; ym: string; name: string; owner: string; type: 'hourly' | 'fixed'; rate: number; amount: number; goal: number; expected_on: string | null; note: string; sort: number }
export type TimeEntry = { id: string; space_id: string; income_id: string; minutes: number; worked_on: string | null; description: string; created_at: string }
export type Bill = { id: string; space_id: string; ym: string; name: string; description: string; category: string; owner: string; amount: number; percent: number; due: string | null; repeat: 'none' | 'monthly' | 'installments'; series_id: string | null; inst_no: number | null; inst_total: number | null; sort: number }
export type Settlement = { id: string; space_id: string; bill_id: string | null; income_id: string | null; amount: number; interest: number; discount: number; paid_on: string | null; method: string; note: string; created_by: string | null; created_at: string; source_income_id?: string | null }
export type Month = { space_id: string; ym: string; opening: number }

export const cents = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100
const brl = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' })
export const money = (n: number) => brl.format(cents(n) || 0)
/** Aceita "1.234,56", "1234.56", "R$ 90". Retorna null se nao for valor. */
export function parseMoney(s: string): number | null {
  let t = s.replace(/[R$\s]/g, '')
  if (!t) return null
  if (t.includes(',')) t = t.replace(/\./g, '').replace(',', '.')
  else if (/^\d{1,3}(\.\d{3})+$/.test(t)) t = t.replace(/\./g, '')
  return /^-?\d+(\.\d+)?$/.test(t) ? cents(Number(t)) : null
}
export const moneyInput = (n: number) => (n ? n.toFixed(2).replace('.', ',') : '')
export const hhmm = (m: number) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`
/** "2:30" = 150, "2" = 120, "45m" = 45. */
export function parseTime(s: string): number | null {
  const t = s.trim().toLowerCase()
  let m = /^(\d{1,4}):([0-5]?\d)$/.exec(t) ?? /^(\d{1,4})h([0-5]?\d)m?$/.exec(t)
  if (m) return Number(m[1]) * 60 + Number(m[2]) || null
  m = /^(\d{1,4})h?$/.exec(t)
  if (m) return Number(m[1]) * 60 || null
  m = /^(\d{1,5})m(in)?$/.exec(t)
  return m ? Number(m[1]) || null : null
}

const pad = (n: number) => String(n).padStart(2, '0')
export const isoDay = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
export const addYm = (ym: string, n: number) => { const [y, m] = ym.split('-').map(Number); const d = new Date(y, m - 1 + n, 1); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}` }
export const lastDay = (ym: string) => { const [y, m] = ym.split('-').map(Number); return new Date(y, m, 0).getDate() }
const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro']
export const ymLabel = (ym: string) => `${MONTHS[Number(ym.slice(5)) - 1]} de ${ym.slice(0, 4)}`
export const ymShort = (ym: string) => `${MONTHS[Number(ym.slice(5)) - 1].slice(0, 3)}/${ym.slice(2, 4)}`
export const dayLabel = (d: string | null) => (d ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : 'Sem data')

export type Ctx = { incomes: Income[]; entries: TimeEntry[]; bills: Bill[]; settlements: Settlement[]; months: Month[] }
export type BillView = Bill & { total: number; settled: number; cash: number; left: number; state: 'paid' | 'partial' | 'late' | 'open'; late: boolean; pays: Settlement[] }
export type IncomeView = Income & { minutes: number; total: number; received: number; left: number; entries: TimeEntry[]; pays: Settlement[] }

const cashOf = (s: Settlement) => s.amount + s.interest
/** Mes em que o dinheiro saiu. Baixa importada sem data ja estava paga no dia em que foi registrada. */
const paidYm = (s: Settlement) => (s.paid_on ?? isoDay(new Date(s.created_at))).slice(0, 7)
const group = <T,>(a: T[], k: (t: T) => string | null) => { const m = new Map<string, T[]>(); for (const x of a) { const y = k(x); if (y) m.set(y, [...(m.get(y) ?? []), x]) } return m }

export function buildMonth(c: Ctx, ym: string, today = isoDay()) {
  // se a baixa diz com qual receita foi paga, o dinheiro sai do mes dessa receita, seja qual for o dia do pagamento
  const src = new Map(c.incomes.map((i) => [i.id, i.ym])), from = (s: Settlement) => (s.source_income_id && src.get(s.source_income_id)) || null
  /** Baixa que nao sai do dinheiro deste mes: paga com receita de outro mes ou antes de o mes comecar. */
  const isEarly = (s: Settlement) => { const f = from(s); return f ? f !== ym : paidYm(s) < ym }
  const te = group(c.entries, (e) => e.income_id), pb = group(c.settlements, (s) => s.bill_id), pi = group(c.settlements, (s) => s.income_id)
  const sort = <T extends { sort: number; name: string }>(a: T[]) => a.sort((x, y) => x.sort - y.sort || x.name.localeCompare(y.name))
  const incomes: IncomeView[] = sort(c.incomes.filter((i) => i.ym === ym)).map((i) => {
    const entries = te.get(i.id) ?? [], pays = pi.get(i.id) ?? []
    const minutes = entries.reduce((a, e) => a + e.minutes, 0)
    const total = i.type === 'fixed' ? i.amount : cents((i.rate * minutes) / 60)
    return { ...i, entries, pays, minutes, total, received: cents(pays.reduce((a, s) => a + cashOf(s), 0)), left: Math.max(0, cents(total - pays.reduce((a, s) => a + s.amount + s.discount, 0))) }
  })
  const expected = cents(incomes.reduce((a, i) => a + i.total, 0))
  const bills: BillView[] = sort(c.bills.filter((b) => b.ym === ym)).map((b) => {
    const pays = pb.get(b.id) ?? []
    const total = b.percent > 0 ? cents((expected * b.percent) / 100) : b.amount
    const settled = cents(pays.reduce((a, s) => a + s.amount + s.discount, 0))
    const left = Math.max(0, cents(total - settled))
    const late = left > 0 && !!b.due && b.due < today
    // conta de valor zero sem baixa ainda esta em aberto (ex.: valor a definir)
    const state = left === 0 && (settled > 0 || total > 0) ? 'paid' : late ? 'late' : settled > 0 ? 'partial' : 'open'
    return { ...b, pays, total, settled, left, late, state, cash: cents(pays.reduce((a, s) => a + cashOf(s), 0)) }
  })
  const sum = (f: (b: BillView) => number) => cents(bills.reduce((a, b) => a + f(b), 0))
  const opening = c.months.find((m) => m.ym === ym)?.opening ?? 0
  const received = cents(incomes.reduce((a, i) => a + i.received, 0)), toReceive = cents(incomes.reduce((a, i) => a + i.left, 0))
  const total = sum((b) => b.total), paid = sum((b) => b.cash), left = sum((b) => b.left)
  const early = cents(bills.reduce((a, b) => a + b.pays.filter(isEarly).reduce((x, s) => x + cashOf(s), 0), 0))
  // contas de outros meses que sairam do caixa daqui: pagas com receita deste mes, ou adiantadas dentro dele
  const ahead = c.bills.filter((b) => b.ym !== ym).flatMap((b) => (pb.get(b.id) ?? []).filter((s) => { const f = from(s); return f ? f === ym : b.ym > ym && s.paid_on?.slice(0, 7) === ym }).map((s) => ({ name: b.name, day: s.paid_on, value: cashOf(s) })))
  const aheadSum = cents(ahead.reduce((a, x) => a + x.value, 0)), out = cents(paid - early + aheadSum)
  // margin: entradas contra o que falta pagar, sem descontar nada do que ja foi pago
  return { ym, incomes, bills, isEarly, early, ahead, aheadSum, margin: cents(opening + expected - left), opening, expected, received, toReceive, total, paid, left, cash: cents(opening + received - out), final: cents(opening + received + toReceive - out - left), goal: cents(incomes.reduce((a, i) => a + i.goal, 0)), goalDone: cents(incomes.filter((i) => i.goal > 0).reduce((a, i) => a + i.total, 0)) }
}
export type MonthView = ReturnType<typeof buildMonth>

/** Saldo projetado ao fim de cada dia. Receita sem data conta no dia 1; conta sem data, no ultimo dia. */
export function projection(m: MonthView) {
  const n = lastDay(m.ym), delta = new Array<number>(n + 1).fill(0), items: { day: number; name: string; value: number }[] = []
  const day = (d: string | null, other: number) => (!d ? other : d.slice(0, 7) < m.ym ? 1 : d.slice(0, 7) > m.ym ? n : Number(d.slice(8)))
  const add = (d: number, name: string, v: number) => { if (v) { delta[d] += v; items.push({ day: d, name, value: v }) } }
  for (const i of m.incomes) { for (const s of i.pays) add(day(s.paid_on, 1), i.name, cashOf(s)); add(day(i.expected_on, 1), i.name, i.left) }
  for (const b of m.bills) { for (const s of b.pays) if (!m.isEarly(s)) add(day(s.paid_on ?? b.due, n), b.name, -cashOf(s)); add(day(b.due, n), b.name, -b.left) }
  for (const a of m.ahead) add(day(a.day, n), a.name, -a.value)
  let acc = m.opening
  const days = Array.from({ length: n }, (_, i) => { acc = cents(acc + delta[i + 1]); return { day: i + 1, balance: acc, items: items.filter((x) => x.day === i + 1) } })
  return { days, firstNegative: days.find((d) => d.balance < 0)?.day ?? null }
}
export const undatedCount = (m: MonthView) => ({ incomes: m.incomes.filter((i) => i.left > 0 && !i.expected_on).length, bills: m.bills.filter((b) => b.left > 0 && !b.due).length })
export const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 100) : 0)
