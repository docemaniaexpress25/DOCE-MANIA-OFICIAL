import { after } from 'next/server';
import { executarSyncBoletos, type ResumoSync } from '@/lib/boletosSyncCore';

/**
 * BLOCO 221 — AUTO-SYNC HORARIO (o dono pediu: "tem como dar o sync no cron
 * mais vezes por dia!").
 *
 * O cron da Vercel roda 1x por dia (plano Hobby so permite 1 invocacao diaria
 * por cron job). Este modulo MULTIPLICA a frequencia SEM depender do plano:
 *
 *   - Todo endpoint de admin que o dono usa no dia a dia (Log de Baixas,
 *     Baixa Automatica/conciliacao, painel do webhook, sino de avisos)
 *     chama `agendarAutoSyncBoletos()`.
 *   - Se a ultima rodada foi ha MAIS de 60 minutos, dispara o MESMO sync do
 *     cron via `after()` (roda depois que a resposta ja saiu — o endpoint
 *     nao fica mais lento).
 *   - Fila vazia = a rodada nao consulta o Inter (nao queima rate limit).
 *
 * BLOCO 231 — POR QUE ESTE AUTO-SYNC FICOU PESADO (e o GERAR do dono ficou
 * lento): os blocos 226/228 acrescentaram órfãos e a varredura de vendas
 * excluídas (coleção de cobranças — a chamada mais pesada da API do Inter)
 * a TODA rodada. De hora em hora o sync virava uma maratona de chamadas que
 * disputava o GERAR na tela (caso real 27/11 13:07: cron das 13:00 + GERAR
 * das 13:07 = 3 minutos de "Gerando no Inter..."). Agora o auto-sync roda a
 * rodada LEVE (só boletos/parcelas, fatias pequenas e rotativas, cedendo a
 * vez à emissão) e a varredura pesada ficou no cron 3x/dia + botão do admin.
 *
 * Resultado pratico: o sync roda periodicamente enquanto o sistema esta em uso,
 * mais o cron diario da Vercel de madrugada e o webhook em tempo real. Com
 * o app aberto, o admin ve o aviso de baixa em minutos; se o callback do
 * Inter se perder, o auto-sync recupera (janela abaixo).
 *
 * BLOCO 248 (plano free do Supabase no limite — egress 3.56/5 GB, log
 * ingestion 0.90/1 GB): 60 → 120 MINUTOS. Cada rodada consulta o Inter e
 * grava/lê boletos no Supabase (requests = logs); o webhook em tempo real
 * e o cron 3x/dia continuam cobrindo a baixa, então dobrar a janela não
 * atrasa nada que o dono perceba — só poupa metade das rodadas.
 *
 * BLOCO 249: VOLTOU PARA 60 MINUTOS. O gargalo real do Supabase era o
 * POLLING das telas (corrigido no 249 com cache de instância + max-age no
 * navegador: a maioria dos polls nem sai do browser). Uma rodada de sync
 * por hora custa uma fração insignificante disso e ela é a REDE DE SEGURANÇA
 * da baixa/linha digitável quando o webhook do Inter não responde — com o
 * dono relatando emissões lentas desde 27/11, reconciliar em 1h (e não em 2h)
 * é o que faz o card atualizar sozinho mais cedo.
 *
 * BLOCO 250 — JANELA MINI DE 8 MINUTOS PARA EM_PROCESSAMENTO. O dono continua
 * reportando "fica em processamento": o Inter aceita rápido mas desde 27/11
 * processa em MINUTOS/HORAS (+36 min e +3 h nos dados), e a única rede entre
 * o auto-poll do card (~8,4 min) e a rodada LEVE de 60 min era... nada. Entre
 * dois cliques do dono o boleto podia ficar 1 HORA sem ninguém perguntar ao
 * Inter. Agora: em uso real (sino/log/conciliação/painel do webhook são
 * chamados pela própria navegação), a cada 8 MINUTOS roda uma rodada MINI
 * que consulta SÓ as cobranças presas em EM_PROCESSAMENTO (teto 6+6) via
 * executarSyncBoletos({ soPresos: true }) — 1-6 chamadas ao Inter, egress/
 * log mínimos, e a linha digitável aparece sozinha em minutos. A rodada
 * LEVE completa continua a cada 60 min e a PESADA no cron 3x/dia.
 *
 * O throttle fica em globalThis (por instancia serverless). O sync e
 * IDEMPOTENTE (venda PAGO nunca rebaixa), portanto instancias em paralelo
 * nao causam baixa duplicada — no pior caso consultam o Inter duas vezes.
 */

const JANELA_MS = 60 * 60 * 1000; // BLOCO 249: de volta a 60 minutos (248 tinha ido a 120)
// BLOCO 250: rodada MINI a cada 8 minutos — só EM_PROCESSAMENTO (teto 6+6).
const JANELA_MINI_MS = 8 * 60 * 1000;

export function agendarAutoSyncBoletos(): void {
  try {
    const g = globalThis as unknown as { __dmAutoSyncUltimo?: number; __dmAutoSyncMiniUltimo?: number };
    const agora = Date.now();
    const decorridoLeve = agora - Number(g.__dmAutoSyncUltimo || 0);
    const decorridoMini = agora - Number(g.__dmAutoSyncMiniUltimo || 0);
    // LEVE (60 min) tem prioridade: quando ela vence, a MINI nem agenda.
    const modo: 'leve' | 'mini' | null =
      decorridoLeve >= JANELA_MS ? 'leve' : decorridoMini >= JANELA_MINI_MS ? 'mini' : null;
    if (!modo) return; // dentro de ambas as janelas
    if (modo === 'leve') g.__dmAutoSyncUltimo = agora;
    else g.__dmAutoSyncMiniUltimo = agora;

    // after() = roda APOS a resposta ter saido (Next 16, estavel). O endpoint
    // que chamou continua rapido; o sync acontece em segundo plano.
    after(async () => {
      try {
        // BLOCO 231/250: LEVE = fila curta/rotativa (sem órfãos/varredura de
        // excluídas); MINI = só EM_PROCESSAMENTO (teto 6+6). Ambas cedem ao
        // GERAR do dono e respeitam o lock anti-sobreposição do sync.
        const r: ResumoSync = await executarSyncBoletos(modo === 'mini' ? { soPresos: true } : undefined);
        const rotulo = modo === 'mini' ? 'rodada mini (só processando)' : 'rodada horaria';
        console.log('[auto-sync]', rotulo + ':', r.motivo || `${r.processadas} consultada(s), ${r.baixadas} baixada(s) em ${r.duracaoMs ?? 0}ms`);
      } catch (e: unknown) {
        console.warn('[auto-sync] falhou:', (e as Error)?.message);
      }
    });
  } catch (e: unknown) {
    console.warn('[auto-sync] agendamento falhou:', (e as Error)?.message);
  }
}
