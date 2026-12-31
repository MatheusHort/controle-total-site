// Conversa com o banco pelo acesso do agente (token proprio, limitado a um espaco) e monta os textos.
import { readFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { addYm, buildMonth, dayLabel, isoDay, money, ymLabel } from '../src/calc.ts'

const raiz = fileURLToPath(new URL('..', import.meta.url)), envFile = (f) => (existsSync(raiz + f) ? Object.fromEntries(readFileSync(raiz + f, 'utf8').split(/\r?\n/).filter((l) => /^\w+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()])) : {})
export const RAIZ = raiz
export const conf = { ...envFile('.env.production'), ...envFile('.dados/agente.env'), ...process.env }

export async function rpc(name, body = {}) {
  const r = await fetch(`${conf.VITE_SUPABASE_URL}/rest/v1/rpc/${name}`, { method: 'POST', headers: { apikey: conf.VITE_SUPABASE_KEY, 'content-type': 'application/json' }, body: JSON.stringify({ p_token: conf.AGENTE_TOKEN, ...body }), signal: AbortSignal.timeout(20000) })
  const d = await r.json().catch(() => null)
  if (!r.ok) throw Error(d?.message ?? `O banco respondeu ${r.status}`)
  return d
}
/** Grava uma vez so: se a resposta se perder, repete com a mesma chave e o banco devolve a acao ja feita. */
export async function escrever(tool, ops) {
  const corpo = { p_tool: tool, p_ops: ops, p_key: crypto.randomUUID() }, rede = (e) => e.name === 'TimeoutError' || e.name === 'AbortError' || e instanceof TypeError
  for (let i = 0; ; i++) try { return await rpc('agent_write', corpo) } catch (e) { if (!rede(e)) throw e; if (i === 2) throw Error('A conexão caiu e não sei se gravou. Consulte o sistema antes de repetir.') }
}
export const ler = async () => { const d = await rpc('agent_read'); return { ...d, entries: d.time_entries } }
export const mesPadrao = (hoje = isoDay()) => addYm(hoje.slice(0, 7), 1)

/** Quanto entrou de cada receita e quanto ja foi usado para pagar contas. */
export function usoReceita(d, i) {
  const recebido = d.settlements.filter((s) => s.income_id === i.id).reduce((a, s) => a + s.amount + s.interest, 0)
  const usado = d.settlements.filter((s) => s.source_income_id === i.id).reduce((a, s) => a + s.amount + s.interest, 0)
  return { recebido: Math.round(recebido * 100) / 100, usado: Math.round(usado * 100) / 100, disponivel: Math.round((recebido - usado) * 100) / 100 }
}

export function relatorio(d, hoje = isoDay()) {
  const ym = mesPadrao(hoje), atual = buildMonth(d, hoje.slice(0, 7), hoje), prox = buildMonth(d, ym, hoje)
  const lim = new Date(`${hoje}T12:00`); lim.setDate(lim.getDate() + 7); const ate = isoDay(lim)
  const abertas = [...new Set(d.bills.map((b) => b.ym))].filter((m) => m <= ym).sort().flatMap((m) => buildMonth(d, m, hoje).bills).filter((b) => b.left > 0 && b.due).sort((a, b) => a.due.localeCompare(b.due))
  const linha = (b) => `- ${dayLabel(b.due).slice(0, 5)} · ${b.name} · **${money(b.left)}**`
  const bloco = (t, l) => (l.length ? `\n**${t}** (${money(l.reduce((a, b) => a + b.left, 0))})\n${l.slice(0, 12).map(linha).join('\n')}${l.length > 12 ? `\n- e mais ${l.length - 12}` : ''}\n` : '')
  const mes = (m) => `- ${ymLabel(m.ym)}: entradas ${money(m.expected)} (recebido ${money(m.received)}), falta pagar ${money(m.left)}, saldo previsto **${money(m.final)}**`
  return `## Resumo de ${dayLabel(hoje)}\n${bloco('Atrasadas', abertas.filter((b) => b.due < hoje))}${bloco('Vencem hoje', abertas.filter((b) => b.due === hoje))}${bloco('Próximos 7 dias', abertas.filter((b) => b.due > hoje && b.due <= ate))}${abertas.some((b) => b.due <= ate) ? '' : '\nNenhuma conta atrasada nem vencendo nos próximos 7 dias.\n'}\n**Meses**\n${[atual, prox].filter((m) => m.bills.length || m.incomes.length).map(mes).join('\n')}`
}
