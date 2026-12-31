// Chama o Claude Code desta maquina so com as ferramentas de mcp.mjs: sem terminal, arquivos, internet ou configuracoes pessoais.
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { conf, RAIZ } from './dados.mjs'

/** Uma rodada de conversa. Devolve texto e as acoes gravadas (para o botao Desfazer). */
export function perguntar(texto, sessao) {
  const env = { ...process.env, ...(conf.CLAUDE_CONFIG_DIR ? { CLAUDE_CONFIG_DIR: conf.CLAUDE_CONFIG_DIR } : {}) }
  for (const k of Object.keys(env)) if (/^(CLAUDECODE|CLAUDE_CODE_(?!OAUTH_TOKEN$)|DISCORD_|ANTHROPIC_)/.test(k)) delete env[k]
  env.DISABLE_AUTOUPDATER = '1'
  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--tools', '', '--strict-mcp-config', '--mcp-config', JSON.stringify({ mcpServers: { financas: { command: process.execPath, args: [`${RAIZ}agente/mcp.mjs`] } } }), '--allowedTools', 'mcp__financas', '--setting-sources', '', '--permission-mode', 'dontAsk', '--system-prompt', readFileSync(`${RAIZ}agente/instrucoes.md`, 'utf8'), ...(sessao ? ['--resume', sessao] : [])]
  return new Promise((ok, no) => {
    const p = spawn(conf.CLAUDE_EXE ?? `${RAIZ}agente/node_modules/.bin/claude`, args, { cwd: `${RAIZ}.dados/agente`, env, windowsHide: true }), acoes = []; p.stdout.setEncoding('utf8'); p.stderr.setEncoding('utf8'); let buf = '', err = '', fim = null
    const t = setTimeout(() => { p.kill(); no(Object.assign(Error('demorou demais'), { acoes })) }, 240000)
    p.stdout.on('data', (c) => { buf += c; const ls = buf.split('\n'); buf = ls.pop(); for (const l of ls) { let j; try { j = JSON.parse(l) } catch { continue }
      if (j.type === 'user') for (const b of Array.isArray(j.message?.content) ? j.message.content : []) if (b.type === 'tool_result' && !b.is_error) for (const c of [b.content].flat()) { const m = /\[acao:(\d+)\]$/.exec(c?.text ?? c ?? ''); if (m) acoes.push(Number(m[1])) }
      if (j.type === 'result') fim = j } })
    p.stderr.on('data', (c) => { err += c })
    p.on('error', (e) => { clearTimeout(t); no(Object.assign(e, { acoes })) })
    p.on('close', () => { clearTimeout(t); fim && !fim.is_error ? ok({ texto: fim.result, sessao: fim.session_id, acoes }) : no(Object.assign(Error((fim?.result ?? err).slice(0, 400) || 'sem resposta'), { acoes })) })
    p.stdin.end(texto)
  })
}
