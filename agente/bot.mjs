// Bot do Discord: so atende o dono, so no canal configurado. O Claude recebe apenas as ferramentas de mcp.mjs.
import { appendFileSync, mkdirSync } from 'node:fs'
import { createServer } from 'node:http'
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, Client, Events, GatewayIntentBits } from 'discord.js'
import { isoDay, ymLabel } from '../src/calc.ts'
import { perguntar } from './claude.mjs'
import { conf, ler, mesPadrao, RAIZ, relatorio, rpc } from './dados.mjs'

const DADOS = `${RAIZ}.dados/agente`, HORA = Number(conf.RELATORIO_HORA ?? 8), OCIOSO = 6 * 3600e3
mkdirSync(DADOS, { recursive: true })
// a sessao do Claude fica no disco desta maquina; o resto do estado fica no banco
let st = {}, sessao = null, em = 0
const salvar = async (p_set, p_claim) => { const r = await rpc('agent_state', { p_set, ...(p_claim ? { p_claim } : {}) }); if (r) st = r; return !!r }
const log = (...a) => { const l = `${new Date().toISOString()} ${a.join(' ')}`; console.log(l); appendFileSync(`${DADOS}/bot.log`, `${l}\n`) }
for (const k of ['DISCORD_TOKEN', 'DISCORD_DONO', 'DISCORD_CANAL', 'AGENTE_TOKEN']) if (!conf[k]) { log('falta', k); process.exit(1) }
const partes = (t) => { const r = []; while (t.length > 1900) { let i = t.lastIndexOf('\n', 1900); if (i < 800) i = 1900; r.push(t.slice(0, i)); t = t.slice(i).trimStart() } return [...r, t || 'Pronto.'] }
// o Discord aceita 100 caracteres no botao: ficam as acoes mais recentes, com o numero inteiro
const cabem = (ids) => { let r = ids; while (`desfazer:${r.join(',')}`.length > 100) r = r.slice(1); return r }
const botoes = (todas, ids = cabem(todas)) => (ids.length ? [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`desfazer:${ids.join(',')}`).setLabel(ids.length > 1 ? `Desfazer (${ids.length} ações)` : 'Desfazer').setStyle(ButtonStyle.Secondary))] : [])

const bot = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent], allowedMentions: { parse: [] } })
// na nuvem, a porta do servico (o acesso periodico o mantem acordado); neste computador, uma instancia por vez
await new Promise((ok) => createServer((_, r) => r.writeHead(bot.isReady() ? 200 : 503).end()).once('error', () => { log('ja esta rodando'); process.exit(0) }).listen(...(process.env.PORT ? [Number(process.env.PORT), '0.0.0.0'] : [47831, '127.0.0.1']), ok))
let canal, fila = Promise.resolve(), avisos = []
const enviar = async (texto, ids = []) => { const ps = partes(texto); for (const [i, content] of ps.entries()) await canal.send({ content, components: i === ps.length - 1 ? botoes(ids) : [] }) }

async function atender(m) {
  // sem banco para marcar o recado, ele volta para a fila na proxima rotina
  const minha = await salvar({ ultima: m.id, fazendo: m.id }, 'ultima').catch((e) => { vistos.delete(m.id); throw e })
  if (!minha) return
  try { await responder(m) } finally { await salvar({ fazendo: null }) }
}
/** Sem sessao aberta (ex.: servidor reiniciou), as ultimas mensagens do canal servem de memoria. */
async function historico(m) {
  const ms = [...(await canal.messages.fetch({ before: m.id, limit: 10 })).values()].reverse().filter((x) => x.id > (st.corte ?? '') && Date.now() - x.createdTimestamp < OCIOSO && (meu(x) || x.author.id === bot.user.id))
  return ms.length ? `[Mensagens anteriores deste canal, só para contexto; já foram atendidas:\n${ms.map((x) => `${meu(x) ? 'Usuário' : 'Você'}: ${x.content.slice(0, 600)}`).join('\n')}]` : ''
}
async function responder(m) {
  const texto = m.content.trim()
  if (!texto) return enviar('Por enquanto só leio texto. Me conta em palavras?')
  if (/^(nova conversa|\/nova)$/i.test(texto)) { sessao = null; await salvar({ corte: m.id }); return enviar('Conversa nova. O que você precisa?') }
  if (/^\/?(resumo|relat[oó]rio)$/i.test(texto)) return enviar(relatorio(await ler()))
  void canal.sendTyping(); const t = setInterval(() => void canal.sendTyping().catch(() => {}), 8000)
  const continua = Date.now() - em < OCIOSO ? sessao : null, agora = new Date()
  const pre = [`[Agora: ${agora.toLocaleDateString('pt-BR', { weekday: 'long' })}, ${isoDay(agora)} ${agora.toTimeString().slice(0, 5)}. Mês padrão: ${mesPadrao()} (${ymLabel(mesPadrao())}).]`, ...avisos.splice(0), continua ? '' : await historico(m).catch(() => '')].filter(Boolean).join('\n')
  let r
  try {
    r = await perguntar(`${pre}\n\n${texto}`, continua)
    sessao = r.sessao; em = Date.now(); log('respondido', `acoes=${r.acoes.join(',') || '-'}`)
    await enviar(r.texto.replace(/\s*\[acao:\d+\]/g, ''), r.acoes)
  } catch (e) {
    log('erro', e.message); const acoes = r?.acoes ?? e.acoes ?? []; if (!r) sessao = null
    if (r) return await enviar(`O pedido foi processado, mas a resposta não chegou inteira.${acoes.length ? ' As alterações foram gravadas; não precisa repetir.' : ' Pode perguntar de novo.'}`, acoes)
    await enviar(`Não consegui terminar (${e.message}).${acoes.length ? ' Atenção: parte do pedido já foi gravada; confira ou desfaça abaixo.' : ' Não vi nenhuma alteração gravada.'} ${acoes.length ? '' : 'Pode mandar de novo.'}`.trim(), acoes)
  } finally { clearInterval(t) }
}
const vistos = new Set()
const enfileirar = (m) => { if (vistos.has(m.id)) return; vistos.add(m.id); fila = fila.then(() => atender(m)).catch((e) => log('erro', e.message)) }
const meu = (m) => m.author.id === conf.DISCORD_DONO && m.channelId === conf.DISCORD_CANAL

let enviando = false
async function rotina() {
  void atrasadas().catch((e) => log('erro', e.message))
  const n = new Date(), hoje = isoDay(n)
  if (n.getHours() < HORA || st.relatorio === hoje || enviando) return
  enviando = true
  try {
    const t = relatorio(await ler()), antes = st.relatorio ?? ''
    if (await salvar({ relatorio: hoje }, 'relatorio')) try { await enviar(t); log('relatorio enviado') } catch (e) { await salvar({ relatorio: antes }); throw e }
    else st.relatorio = hoje
  } catch (e) { log('relatorio falhou', e.message) } finally { enviando = false }
}
// recados que chegaram enquanto o bot estava fora do ar
async function atrasadas() {
  if (canal && st.ultima) for (const m of [...(await canal.messages.fetch({ after: st.ultima, limit: 20 })).values()].reverse()) if (meu(m)) enfileirar(m)
}
bot.on(Events.ShardReady, () => atrasadas().catch((e) => log('erro', e.message)))
bot.once(Events.ClientReady, async () => {
  // sem canal o bot nao serve para nada: sai, e a tarefa agendada sobe de novo
  try { await salvar({}); canal = await bot.channels.fetch(conf.DISCORD_CANAL) } catch (e) { log('canal ou banco indisponivel', e.message); process.exit(1) }
  log('conectado como', bot.user.username, 'em', canal.name)
  await atrasadas().catch((e) => log('erro', e.message))
  // pedido interrompido por um reinicio: avisa em vez de repetir, porque pode ter gravado
  const preso = st.fazendo
  if (preso) setTimeout(async () => { await salvar({}); if (st.fazendo === preso) { await salvar({ fazendo: null }); await enviar('Reiniciei no meio do seu último pedido. Confira no app se ele foi gravado antes de repetir.') } }, 300000)
  void rotina(); setInterval(() => void rotina(), 60000)
})
bot.on(Events.MessageCreate, (m) => { if (canal && meu(m) && BigInt(m.id) > BigInt(st.ultima ?? 0)) enfileirar(m) })
bot.on(Events.InteractionCreate, async (i) => {
  if (!i.isButton() || !i.customId.startsWith('desfazer:')) return
  if (i.user.id !== conf.DISCORD_DONO || i.channelId !== conf.DISCORD_CANAL) return i.reply({ content: 'Só o dono das contas pode fazer isso.', flags: 64 })
  await i.deferUpdate()
  const feitas = [], restam = i.customId.slice(9).split(',').map(Number); let falha = ''
  while (restam.length) try { feitas.push(await rpc('agent_undo', { p_id: restam.at(-1) })); restam.pop() } catch (e) { if (/já foi desfeita/.test(e.message)) { restam.pop(); continue } falha = e.message; break }
  if (feitas.length) avisos.push(`[O usuário apertou Desfazer: ${feitas.join(', ')} foi revertido.]`)
  await i.editReply({ components: botoes(restam) })
  await enviar(falha ? `Não deu para desfazer${feitas.length ? ' tudo' : ''}: ${falha}.` : 'Desfeito.')
})
bot.on(Events.Error, (e) => log('erro', e.message))
process.on('unhandledRejection', (e) => log('erro', e?.message))
bot.login(conf.DISCORD_TOKEN).catch((e) => { log('login falhou', e.message); process.exit(1) })
