// Ferramentas do agente. Cada gravacao e uma transacao registrada em agent_log, e pode ser desfeita.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import { buildMonth, hhmm, isoDay, money, parseTime } from '../src/calc.ts'
import { escrever, ler, mesPadrao, rpc, usoReceita } from './dados.mjs'

const mcp = new McpServer({ name: 'financas', version: '1.0.0' })
const id = z.uuid(), ym = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).describe('Mês no formato AAAA-MM'), dia = z.iso.date().describe('AAAA-MM-DD'), valor = z.number().min(0).max(9999999)
const tool = (nome, description, inputSchema, fn) => mcp.registerTool(nome, { description, inputSchema }, async (a) => {
  try { const r = await fn(a); return { content: [{ type: 'text', text: typeof r === 'string' ? r : JSON.stringify(r) }] } } catch (e) { return { isError: true, content: [{ type: 'text', text: e.message }] } }
})
const gravar = async (nome, ops, texto) => `${texto} [acao:${await escrever(nome, ops)}]`
const limpo = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined))
const achar = (lista, i, oque) => { const x = lista.find((y) => y.id === i); if (!x) throw Error(`${oque} não encontrada. Consulte de novo para pegar o id certo.`); return x }
const contaDe = (d, i) => achar(buildMonth(d, achar(d.bills, i, 'Conta').ym).bills, i, 'Conta')
const receitaDe = (d, i) => achar(buildMonth(d, achar(d.incomes, i, 'Receita').ym).incomes, i, 'Receita')
const baixas = (d, l) => l.map((s) => limpo({ id: s.id, valor: s.amount, juros: s.interest || undefined, desconto: s.discount || undefined, data: s.paid_on, forma: s.method || undefined, obs: s.note || undefined, com_receita: d.incomes.find((i) => i.id === s.source_income_id)?.name }))
const ESTADO = { paid: 'paga', partial: 'parcial', late: 'atrasada', open: 'pendente' }
const verConta = (d) => (b) => limpo({ id: b.id, mes: b.ym, nome: b.name, situacao: ESTADO[b.state], valor: b.total, falta: b.left, vence: b.due, categoria: b.category, responsavel: b.owner, porcentagem: b.percent || undefined, repete: b.repeat === 'installments' ? `parcela ${b.inst_no}/${b.inst_total}` : b.repeat === 'monthly' ? 'todo mês' : undefined, obs: b.description || undefined, baixas: b.pays.length ? baixas(d, b.pays) : undefined })
const verReceita = (d) => (i) => limpo({ id: i.id, mes: i.ym, nome: i.name, de: i.owner, tipo: i.type === 'hourly' ? 'por hora' : 'fixa', valor_hora: i.rate || undefined, horas: i.type === 'hourly' ? hhmm(i.minutes) : undefined, previsto: i.total, falta_receber: i.left, meta: i.goal || undefined, data_prevista: i.expected_on, obs: i.note || undefined, ...usoReceita(d, i), recebimentos: i.pays.length ? baixas(d, i.pays) : undefined })

tool('consultar_mes', 'Resumo, contas e receitas de um mês, com os ids usados pelas outras ferramentas. Padrão: o mês que vem, que é o mês de trabalho do usuário.', { mes: ym.optional() }, async ({ mes }) => {
  const d = await ler(), m = buildMonth(d, mes ?? mesPadrao())
  return { mes: m.ym, saldo_inicial: m.opening, entradas_previstas: m.expected, recebido: m.received, falta_receber: m.toReceive, total_contas: m.total, falta_pagar: m.left, caixa_agora: m.cash, saldo_final_previsto: m.final, margem_sobre_pendencias: m.margin, contas: m.bills.map(verConta(d)), receitas: m.incomes.map(verReceita(d)) }
})
tool('buscar', 'Procura contas e receitas por parte do nome, da categoria ou da observação, em todos os meses.', { texto: z.string().min(1), so_em_aberto: z.boolean().optional() }, async ({ texto, so_em_aberto }) => {
  const d = await ler(), n = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase(), q = n(texto), bate = (...t) => t.some((x) => n(x ?? '').includes(q))
  const ms = [...new Set([...d.bills, ...d.incomes].map((x) => x.ym))].sort().map((y) => buildMonth(d, y))
  const c = ms.flatMap((m) => m.bills).filter((b) => bate(b.name, b.category, b.description) && (!so_em_aberto || b.left > 0)), r = ms.flatMap((m) => m.incomes).filter((i) => bate(i.name, i.note) && (!so_em_aberto || i.left > 0))
  return { total_contas: c.length, contas: c.slice(0, 60).map(verConta(d)), total_receitas: r.length, receitas: r.slice(0, 40).map(verReceita(d)) }
})
tool('comparar_meses', 'Totais mês a mês e por categoria, para relatórios e análises.', { de: ym, ate: ym }, async ({ de, ate }) => {
  const d = await ler()
  return [...new Set([...d.bills, ...d.incomes].map((x) => x.ym))].filter((y) => y >= de && y <= ate).sort().map((y) => { const m = buildMonth(d, y), cat = {}; for (const b of m.bills) cat[b.category] = Math.round(((cat[b.category] ?? 0) + b.total) * 100) / 100; return { mes: y, entradas: m.expected, recebido: m.received, contas: m.total, falta_pagar: m.left, saldo_final_previsto: m.final, por_categoria: cat, por_receita: m.incomes.map((i) => ({ nome: i.name, de: i.owner, valor: i.total })) } })
})
tool('dar_baixa', 'Registra o pagamento de uma ou mais contas. Sem valor, quita o que falta. Use com_receita_id quando o usuário disser com qual dinheiro pagou: essa receita precisa ter saldo recebido (veja "disponivel").', {
  contas: z.array(z.object({ conta_id: id, valor: valor.optional(), juros: valor.optional(), desconto: valor.optional() })).min(1).max(60), data: dia.optional(), forma: z.enum(['Pix', 'Débito', 'Crédito', 'Dinheiro', 'Boleto', 'Transferência']).optional(), com_receita_id: id.optional(), obs: z.string().max(200).optional(),
}, async (a) => {
  const d = await ler(), nomes = []
  const ops = a.contas.map((c) => {
    const b = contaDe(d, c.conta_id), v = c.valor ?? Math.max(0, Math.round((b.left - (c.desconto ?? 0)) * 100) / 100)
    if (b.left <= 0) throw Error(`"${b.name}" já está paga.`)
    if (v + (c.desconto ?? 0) > b.left + 0.004) throw Error(`Em "${b.name}" faltam só ${money(b.left)}. Juros ou multa vão no campo juros.`)
    nomes.push({ n: b.name, v: v + (c.juros ?? 0), resta: b.left - v - (c.desconto ?? 0) })
    return { op: 'insert', table: 'settlements', row: { id: crypto.randomUUID(), bill_id: b.id, amount: v, interest: c.juros ?? 0, discount: c.desconto ?? 0, paid_on: a.data ?? isoDay(), method: a.forma ?? 'Pix', note: a.obs ?? '', source_income_id: a.com_receita_id ?? null, created_at: new Date().toISOString() } }
  })
  const soma = nomes.reduce((x, n) => x + n.v, 0); let com = ''
  if (a.com_receita_id) { const i = receitaDe(d, a.com_receita_id), u = usoReceita(d, i); if (soma > u.disponivel + 0.004) throw Error(`De "${i.name}" (${i.ym}) há ${money(u.disponivel)} disponível: recebido ${money(u.recebido)}, já usado ${money(u.usado)}. Se o usuário já recebeu, registre antes com receber.`); com = ` com o dinheiro de ${i.name}, que fica com ${money(u.disponivel - soma)}` }
  return gravar('dar_baixa', ops, `Baixa feita${com}: ${nomes.map((n) => `${n.n} ${money(n.v)}${n.resta > 0.004 ? ` (parcial, falta ${money(n.resta)})` : ''}`).join('; ')}.`)
})
tool('receber', 'Registra que uma receita entrou. Sem valor, recebe o que falta.', { receita_id: id, valor: valor.optional(), data: dia.optional(), forma: z.string().max(40).optional(), obs: z.string().max(200).optional() }, async (a) => {
  const i = receitaDe(await ler(), a.receita_id), v = a.valor ?? i.left
  if (v <= 0) throw Error(`"${i.name}" já foi recebida por completo.`)
  return gravar('receber', [{ op: 'insert', table: 'settlements', row: { id: crypto.randomUUID(), income_id: i.id, amount: v, interest: 0, discount: 0, paid_on: a.data ?? isoDay(), method: a.forma ?? 'Pix', note: a.obs ?? '', created_at: new Date().toISOString() } }], `Recebido ${money(v)} de ${i.name} (${i.ym})${v > i.left + 0.004 ? `, acima do que faltava (${money(i.left)})` : ''}.`)
})
tool('estornar', 'Remove uma baixa ou um recebimento pelo id da baixa.', { baixa_id: id }, async (a) => { const s = achar((await ler()).settlements, a.baixa_id, 'Baixa'); return gravar('estornar', [{ op: 'delete', table: 'settlements', id: s.id }], `Estornado: ${money(s.amount + s.interest)}.`) })
tool('salvar_conta', 'Cria uma conta (sem conta_id) ou altera uma existente (com conta_id; só os campos enviados mudam). Use valor OU porcentagem das entradas.', {
  conta_id: id.optional(), mes: ym.optional(), nome: z.string().min(1).max(120).optional(), valor: valor.optional(), porcentagem: z.number().min(0).max(100).optional(), vencimento: dia.nullable().optional(), categoria: z.string().max(60).optional(), responsavel: z.string().max(60).optional(), obs: z.string().max(1000).optional(),
  repeticao: z.enum(['nenhuma', 'todo_mes', 'parcelada']).optional(), parcela_atual: z.number().int().min(1).max(480).optional(), total_parcelas: z.number().int().min(1).max(480).optional(), aplicar_proximas: z.boolean().optional().describe('Leva a mudança às próximas da série que ainda não têm baixa'),
}, async (a) => {
  const d = await ler(), o = a.conta_id ? contaDe(d, a.conta_id) : null
  if (!o && (!a.nome || (a.valor === undefined && !a.porcentagem))) throw Error('Para criar, informe nome e valor (ou porcentagem).')
  if (a.valor && a.porcentagem) throw Error('Use valor ou porcentagem, não os dois.')
  const row = { id: o?.id ?? null, ym: o?.ym ?? a.mes ?? mesPadrao(), name: a.nome ?? o.name, description: a.obs ?? o?.description ?? '', category: a.categoria ?? o?.category ?? 'Outros', owner: a.responsavel ?? o?.owner ?? 'Eu', amount: a.porcentagem ? 0 : a.valor ?? o?.amount ?? 0, percent: a.porcentagem || (a.valor !== undefined ? 0 : a.porcentagem ?? o?.percent ?? 0), due: a.vencimento === undefined ? o?.due ?? null : a.vencimento, repeat: a.repeticao ? { nenhuma: 'none', todo_mes: 'monthly', parcelada: 'installments' }[a.repeticao] : o?.repeat ?? 'none', inst_no: a.parcela_atual ?? o?.inst_no ?? 1, inst_total: a.total_parcelas ?? o?.inst_total ?? 1 }
  const ops = [{ op: 'save_bill', row, forward: !!a.aplicar_proximas }]
  if (!d.labels.some((l) => l.kind === 'category' && l.name === row.category)) ops.push({ op: 'insert', table: 'labels', row: { id: crypto.randomUUID(), kind: 'category', name: row.category, sort: 99 } })
  return gravar('salvar_conta', ops, `Conta ${o ? 'alterada' : 'criada'}: ${row.name}, ${row.percent ? `${row.percent}% das entradas` : money(row.amount)}, ${row.ym}.`)
})
tool('salvar_receita', 'Cria uma fonte de receita (sem receita_id) ou altera uma existente. Metas ficam no campo meta.', { receita_id: id.optional(), mes: ym.optional(), nome: z.string().min(1).max(120).optional(), tipo: z.enum(['por_hora', 'fixa']).optional(), valor_hora: valor.optional(), valor: valor.optional(), meta: valor.optional(), data_prevista: dia.nullable().optional(), de_quem: z.string().max(60).optional(), obs: z.string().max(300).optional() }, async (a) => {
  const o = a.receita_id ? receitaDe(await ler(), a.receita_id) : null, tipo = a.tipo ? (a.tipo === 'fixa' ? 'fixed' : 'hourly') : a.valor_hora !== undefined ? 'hourly' : a.valor !== undefined ? 'fixed' : o?.type ?? 'fixed'
  if (tipo === 'fixed' ? a.valor_hora !== undefined : a.valor !== undefined) throw Error('Receita fixa usa valor; receita por hora usa valor_hora. Envie só o campo do tipo certo.')
  if (o && o.type !== tipo && (tipo === 'fixed' ? a.valor : a.valor_hora) === undefined) throw Error('Para trocar o tipo, informe também o novo valor.')
  if (!o && (!a.nome || (tipo === 'fixed' ? a.valor : a.valor_hora) === undefined)) throw Error('Para criar, informe nome e valor (fixa) ou valor da hora (por hora).')
  const row = { name: a.nome ?? o.name, owner: a.de_quem ?? o?.owner ?? 'Eu', type: tipo, rate: tipo === 'hourly' ? a.valor_hora ?? o?.rate ?? 0 : 0, amount: tipo === 'fixed' ? a.valor ?? o?.amount ?? 0 : 0, goal: a.meta ?? o?.goal ?? 0, expected_on: a.data_prevista === undefined ? o?.expected_on ?? null : a.data_prevista, note: a.obs ?? o?.note ?? '' }
  return gravar('salvar_receita', [o ? { op: 'update', table: 'incomes', id: o.id, row } : { op: 'insert', table: 'incomes', row: { ...row, id: crypto.randomUUID(), ym: a.mes ?? mesPadrao(), sort: 999, created_at: new Date().toISOString() } }], `Receita ${o ? 'alterada' : 'criada'}: ${row.name}, ${tipo === 'fixed' ? `fixa de ${money(row.amount)}` : `${money(row.rate)} por hora`}, ${o?.ym ?? a.mes ?? mesPadrao()}.`)
})
tool('registrar_horas', 'Lança horas trabalhadas numa receita por hora. O trabalho de um mês entra na receita do mês seguinte.', { receita_id: id, tempo: z.string().describe('2:30, 2h ou 45m'), data: dia.optional(), descricao: z.string().max(300).optional() }, async (a) => {
  const i = receitaDe(await ler(), a.receita_id), m = parseTime(a.tempo); if (!m) throw Error('Tempo inválido. Use 2:30, 2h ou 45m.'); if (i.type !== 'hourly') throw Error(`"${i.name}" tem valor fixo, não por hora.`)
  return gravar('registrar_horas', [{ op: 'insert', table: 'time_entries', row: { id: crypto.randomUUID(), income_id: i.id, minutes: m, worked_on: a.data ?? isoDay(), description: a.descricao ?? '', created_at: new Date().toISOString() } }], `${hhmm(m)} h em ${i.name} (${i.ym}). Total do mês: ${hhmm(i.minutes + m)} h, ${money((i.rate * (i.minutes + m)) / 60)}.`)
})
tool('ver_horas', 'Lista os registros de horas de uma receita, com ids.', { receita_id: id }, async (a) => receitaDe(await ler(), a.receita_id).entries.sort((x, y) => (y.worked_on ?? '').localeCompare(x.worked_on ?? '')).map((e) => ({ id: e.id, tempo: hhmm(e.minutes), data: e.worked_on, descricao: e.description })))
tool('preparar_mes', 'Copia as fontes de receita (horas zeradas) e estende as contas de todo mês de um mês para outro, e pode definir o saldo inicial (sem ele, o saldo atual do mês fica como está).', { de: ym, para: ym, copiar_receitas: z.boolean().default(true), saldo_inicial: z.number().optional() }, (a) => gravar('preparar_mes', [{ op: 'create_month', from: a.de, to: a.para, copy: a.copiar_receitas, opening: a.saldo_inicial }], `${a.para} preparado a partir de ${a.de}.`))
tool('definir_saldo_inicial', 'Define quanto havia em conta no começo do mês.', { mes: ym, valor: z.number() }, (a) => gravar('definir_saldo_inicial', [{ op: 'set_opening', ym: a.mes, opening: a.valor }], `Saldo inicial de ${a.mes}: ${money(a.valor)}.`))
tool('ver_organizacao', 'Lista tarefas abertas, lembretes pendentes e anotações, com ids.', {}, async () => { const d = await ler(); return { tarefas: d.tasks.filter((t) => t.status !== 'done').map((t) => ({ id: t.id, titulo: t.title, situacao: t.status, prioridade: t.priority, empresa: t.company, prazo: t.due, descricao: t.description || undefined })), lembretes: d.reminders.filter((r) => !r.done).map((r) => ({ id: r.id, titulo: r.title, quando: r.remind_at })), anotacoes: d.notes.map((n) => ({ id: n.id, titulo: n.title, texto: n.body.slice(0, 1500), cortado: n.body.length > 1500 || undefined })) } })
tool('ler_anotacao', 'Texto completo de uma anotação. Use quando ela vier com cortado, e sempre antes de reescrever.', { anotacao_id: id }, async (a) => { const n = achar((await ler()).notes, a.anotacao_id, 'Anotação'); return { titulo: n.title, texto: n.body } })
tool('salvar_tarefa', 'Cria ou altera uma tarefa.', { tarefa_id: id.optional(), titulo: z.string().min(1).max(200).optional(), descricao: z.string().max(5000).optional(), situacao: z.enum(['todo', 'doing', 'review', 'done']).optional(), prioridade: z.enum(['low', 'normal', 'high', 'urgent']).optional(), prazo: dia.nullable().optional(), empresa: z.string().max(60).optional() }, (a) => {
  if (!a.tarefa_id && !a.titulo) throw Error('Informe o título.')
  const row = limpo({ title: a.titulo, description: a.descricao, status: a.situacao, priority: a.prioridade, due: a.prazo, company: a.empresa })
  if (!Object.keys(row).length) throw Error('Nada para mudar.')
  return gravar('salvar_tarefa', [a.tarefa_id ? { op: 'update', table: 'tasks', id: a.tarefa_id, row } : { op: 'insert', table: 'tasks', row }], `Tarefa ${a.tarefa_id ? 'alterada' : 'criada'}.`)
})
tool('criar_lembrete', 'Cria um lembrete, opcionalmente ligado a uma conta.', { titulo: z.string().min(1).max(200), quando: z.string().regex(/^\d{4}-\d\d-\d\dT\d\d:\d\d$/).describe('Horário local, AAAA-MM-DDTHH:MM'), conta_id: id.optional() }, (a) => gravar('criar_lembrete', [{ op: 'insert', table: 'reminders', row: limpo({ title: a.titulo, remind_at: new Date(a.quando).toISOString(), bill_id: a.conta_id }) }], `Lembrete "${a.titulo}" criado para ${a.quando.replace('T', ' ')}.`))
tool('salvar_anotacao', 'Cria ou altera uma anotação em Markdown. Para somar texto a uma existente, use acrescentar; sem isso, o texto substitui o anterior inteiro.', { anotacao_id: id.optional(), titulo: z.string().max(200).optional(), texto: z.string().max(20000).optional(), acrescentar: z.boolean().optional() }, async (a) => {
  if (!a.anotacao_id) return gravar('salvar_anotacao', [{ op: 'insert', table: 'notes', row: { title: a.titulo ?? '', body: a.texto ?? '' } }], 'Anotação criada.')
  const n = achar((await ler()).notes, a.anotacao_id, 'Anotação'), body = a.texto === undefined ? n.body : a.acrescentar ? `${n.body.trimEnd()}\n${a.texto}` : a.texto
  return gravar('salvar_anotacao', [{ op: 'update', table: 'notes', id: n.id, row: { title: a.titulo ?? n.title, body, updated_at: new Date().toISOString() } }], 'Anotação salva.')
})
tool('excluir', 'Apaga um item. Só use depois de o usuário confirmar, na conversa, exatamente o que será apagado.', { tipo: z.enum(['conta', 'receita', 'horas', 'tarefa', 'lembrete', 'anotacao']), id, incluir_proximas: z.boolean().optional().describe('Só para conta: apaga também as próximas da série sem baixa') }, (a) => gravar('excluir', [a.tipo === 'conta' ? { op: 'delete_bill', id: a.id, forward: !!a.incluir_proximas } : { op: 'delete', table: { receita: 'incomes', horas: 'time_entries', tarefa: 'tasks', lembrete: 'reminders', anotacao: 'notes' }[a.tipo], id: a.id }], 'Excluído.'))
tool('desfazer', 'Desfaz uma ação do agente pelo número que veio em [acao:N].', { acao: z.number().int() }, async (a) => { await rpc('agent_undo', { p_id: a.acao }); return `Ação ${a.acao} desfeita.` })

await mcp.connect(new StdioServerTransport())
