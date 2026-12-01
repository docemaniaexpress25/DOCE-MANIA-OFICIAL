import { getServiceClient } from '@/lib/serverSupabase';
import { hasBoletoColumns, hasSalesBoletosTable } from '@/lib/serverSchema';
// BLOCO 228 (regra do dono): listarCobrancas alimenta a VARREDURA de boletos
// órfãos de vendas EXCLUÍDAS (cobrança viva no Inter cuja venda já foi apagada
// daqui — cancela sozinho para o cliente nunca pagar venda que não existe).
// BLOCO 231: cederAEmissao/temEmissaoEmVoo — o sync CENDE a vez ao GERAR do
// dono entre chamadas (a emissão na tela nunca mais disputa a API do sync).
// BLOCO 243: recuperarEmissaoPorSeuNumero/extrairCodigoEmissao — o sync agora
// ADOITA sozinho a cobrança sombra da venda presa em EM_PROCESSAMENTO SEM
// código (fim do "Gerando no Inter..." eterno) e cancelarSombrasDuplicadas
// limpa as cobranças sobrando do mesmo boleto (anti pagamento em dobro).
import {
  isInterConfigured,
  recuperarCobranca,
  interpretarCobranca,
  cancelarCobranca,
  listarCobrancas,
  cederAEmissao,
  recuperarEmissaoPorSeuNumero,
  extrairCodigoEmissao,
  seloBaseDoSeuNumero,
  type CobrancaColecaoItem,
  type InterCobrancaResultado,
} from '@/lib/interBoleto';
import { espelharParcelaInter, baixarParcelaPaga, type ParcelaRow } from '@/lib/baixaBoleto';
// BLOCO 221: aviso aos admins a cada baixa ("toda baixa a gente seja comunicado")
// BLOCO 226: avisos do AUTO-DESTRAVAMENTO e da cobranca ORFA do Inter
import { avisarBaixaBoleto, nomeClienteDaVenda, avisarBoletoAutoDestravado, avisarBoletoOrfao } from '@/lib/notificacoes';

/**
 * BLOCO 221 — CORE DA SINCRONIZACAO DE BOLETOS (extraido da rota
 * /api/boletos-sync para o AUTO-SYNC horario poder reutilizar o MESMO
 * trabalho sem duplicar codigo).
 *
 * O webhook do Inter dá a baixa em tempo real, mas se a notificação não
 * chegar (callback mal configurado, timeout, evento perdido) o boleto PAGO
 * ficava "a receber" para sempre. Este sync é a REDE DE SEGURANÇA:
 * reconsulta o Inter e atualiza/baixa sozinho.
 *
 * VARRE: sales com inter_boleto_status IN (EM_PROCESSAMENTO, A_RECEBER,
 * ATRASADO) — max 15 por rodada (rate limit do Inter respeitado; endpoint
 * de token aceita 5 req/min) + parcelas do boleto duplo (sales_boletos).
 * Para cada uma:
 *   - reconsulta a cobranca na API do Inter (verdade na fonte);
 *   - espelha status/linha/pix/erro;
 *   - A_RECEBER com vencimento passado vira ATRASADO;
 *   - RECEBIDO + venda não PAGO = BAIXA (valor_pago = total, PAGO, log no
 *     detalhe, comissão A_RECEBER -> DISPONIVEL, aviso aos admins).
 * Degradacao graciosa total: colunas ausentes ou Inter nao configurado =
 * no-op ok. Idempotente (venda PAGO nunca rebaixa).
 */

// BLOCO 231 — TAMANHO DA FATIA por tipo de rodada.
// Antes era UM limite fixo de 15 boletos + 15 parcelas em TODA rodada (com os
// 50 boletos em aberto, a mesma fatia era reconsultada sempre e a rodada toda
// ficava presa no Inter). Agora:
//   - rodada LEVE (auto-sync horário): 8 boletos + 8 parcelas — termina em
//     segundos e nunca estoura a paciência do Inter;
//   - rodada PESADA (cron 3x/dia e botão do admin): 15 + 15 — rede de
//     segurança completa do dia;
// e a FILA ROTA (offset por rodada) — os 50 abertos são cobertos ao longo
// de algumas rodadas em vez de sempre os mesmos 15 primeiros.
const LIMITE_LEVE = 8;
const LIMITE_PESADO = 15;

// BLOCO 239 — SYNC EDUCADO: a rodada não pode mais VIVER da API do Inter em
// rajada. Cada consulta agora respeita (1) uma PAUSA entre chamadas e (2) um
// PRAZO TOTAL da rodada. Antes a rodada pesada (15+15+10 órfãos + coleção)
// disparava até 41 chamadas seguidas sem respiro — junto com o GERAR do dono,
// isso esbarrava nos limites da API (429 -> retry lento -> "boleto demora /
// time out"). Com a pausa, o sync ocupa no máximo ~1/3 da janela por minuto e
// o GERAR sempre tem espaço; o que não couber na rodada é coberto pela fila
// rotativa na rodada seguinte (nada fica sem sync).
const PAUSA_ENTRE_CHAMADAS_MS = 350;
const PRAZO_RODADA_LEVE_MS = 40_000;
const PRAZO_RODADA_PESADA_MS = 110_000;
const pausaMs = (ms: number) => new Promise(res => setTimeout(res, ms));

export interface ResumoSync {
  ok: boolean;
  processadas: number;
  baixadas: number;
  /** BLOCO 226: boletos/parcelas presas em EM_PROCESSAMENTO liberadas sozinhas. */
  destravadas?: number;
  /** BLOCO 226: cobrancas orfas do Inter resolvidas nesta rodada. */
  orfaos?: number;
  /** BLOCO 228: cobrancas de vendas EXCLUIDAS canceladas nesta varredura. */
  orfaosExcluidas?: number;
  /** BLOCO 231: true quando a rodada incluiu órfãos + varredura de excluídas
   *  (cron 3x/dia e botão do admin); false/nulo = rodada LEVE do auto-sync. */
  pesada?: boolean;
  /** BLOCO 250: true = rodada MINI do auto-sync de 8 min (só EM_PROCESSAMENTO). */
  mini?: boolean;
  /** BLOCO 231: por que a rodada não rodou (JA_EM_ANDAMENTO, NADA_ABERTO...). */
  motivo?: string;
  /** BLOCO 231: duração da rodada em ms (transparência da demora). */
  duracaoMs?: number;
  falhas?: Array<{ id: string; erro: string }>;
}

const carimboCurto = () =>
  new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(new Date());

/** BLOCO 226: minutos desde o ISO local (null quando ausente/invalido). */
function minutosDesde(iso: unknown): number | null {
  if (!iso) return null;
  const t = new Date(String(iso)).getTime();
  if (!Number.isFinite(t)) return null;
  return Math.max(0, Math.round((Date.now() - t) / 60000));
}

/**
 * BLOCO 226 — registra a COBRANCA ORFA em webhook_logs (best-effort).
 * Órfã = cobrança viva no Inter que o sistema local já liberou (destravou).
 * O sync vigia cada órfã: se ela sair de EM_PROCESSAMENTO ele CANCELA sozinho
 * (nada de cliente pagar boleto que o sistema nao conhece); se alguém PAGAR,
 * avisa os admins com urgência. Sem SQL novo: usa a webhook_logs (SQL 167).
 */
async function registrarOrfao(
  db: ReturnType<typeof getServiceClient>,
  o: { codigo: string; seuNumero: string; saleId?: string; fonte: string; detalhe: string }
): Promise<void> {
  try {
    const { error } = await db.from('webhook_logs').insert({
      origem: 'ORFAO_INTER',
      evento: { fonte: o.fonte } as any,
      codigo: (o.codigo || '').slice(0, 120) || null,
      seu_numero: (o.seuNumero || '').slice(0, 60) || null,
      sale_id: o.saleId ? String(o.saleId).slice(0, 64) : null,
      resultado: o.detalhe.slice(0, 300),
      processado: false,
    });
    if (error) console.warn('[boletos-sync] orfao nao registrado:', error.message);
  } catch (err: any) {
    console.warn('[boletos-sync] orfao nao registrado:', err?.message);
  }
}

/** Persiste o evento do SYNC em webhook_logs (origem 'CRON'). Best-effort. */
async function logCronEvento(
  db: ReturnType<typeof getServiceClient>,
  e: { codigo?: string; seuNumero?: string; saleId?: string; resultado: string; processado: boolean }
) {
  try {
    const { error } = await db.from('webhook_logs').insert({
      origem: 'CRON',
      evento: { fonte: 'boletos-sync' } as any,
      codigo: (e.codigo || '').slice(0, 120) || null,
      seu_numero: (e.seuNumero || '').slice(0, 60) || null,
      sale_id: e.saleId ? String(e.saleId).slice(0, 64) : null,
      resultado: (e.resultado || '').slice(0, 300),
      processado: e.processado,
    });
    if (error) console.warn('[boletos-sync] log nao persistido:', error.message);
  } catch (err: any) {
    console.warn('[boletos-sync] log nao persistido:', err?.message);
  }
}

/** Marca DE ONDE veio a baixa (origem estruturada). UPDATE separado best-effort. */
async function marcarBaixaOrigem(
  db: ReturnType<typeof getServiceClient>,
  saleId: string,
  origem: string
) {
  try {
    const { error } = await db
      .from('sales')
      .update({ baixa_origem: origem, baixa_em: new Date().toISOString() })
      .eq('id', saleId);
    if (error) console.warn('[boletos-sync] baixa_origem nao gravada:', error.message);
  } catch (err: any) {
    console.warn('[boletos-sync] baixa_origem nao gravada:', err?.message);
  }
}

/**
 * BLOCO 221 — EXECUTA uma rodada completa do sync (boletos unicos + parcelas).
 * Usada por: cron da Vercel (/api/boletos-sync), botão "Sincronizar agora"
 * do admin e AUTO-SYNC horário (lib/autoSync).
 *
 * BLOCO 250 — RODADA MINI (`soPresos: true`): o auto-sync horário (60 min)
 * ficou LONGO DEMAIS para o estado EM_PROCESSAMENTO desde que o Inter passou
 * a aceitar rápido e processar em MINUTOS/ HORAS (casos de +36 min e +3 h nos
 * dados de produção). O dono via "Gerando no Inter..." parado e achava que o
 * boleto não gerou. A rodada MINI consulta SOMENTE as cobranças presas em
 * EM_PROCESSAMENTO (boletos únicos + parcelas, teto 6+6): 1-6 chamadas ao
 * Inter espalhadas a cada 8 MINUTOS de uso real — egress/log mínimos, e a
 * linha digitável aparece sozinha em minutos MESMO SEM o card aberto
 * (complementa o auto-poll do card, que morre quando a aba fecha).
 *
 * BLOCO 231 — FIM DA DEMORA DO GERAR (a causa real do bug que começou com os
 * blocos 226/228):
 *   1. LOCK anti-sobreposição — cron + auto-sync + botão manual NUNCA mais
 *      rodam juntos: rodada em andamento devolve JA_EM_ANDAMENTO na hora
 *      (antes duas rodadas podiam disputar a API e dobrar a fila de chamadas);
 *   2. RODADA LEVE x PESADA — o auto-sync horário (sino de 60s) faz só a fila
 *      de boletos/parcelas (leve, segundos); a vigilância de órfãos e a
 *      varredura de vendas excluídas (a chamada MAIS PESADA da API do Inter:
 *      coleção de cobranças) ficam para o CRON 3x/dia e o botão do admin;
 *   3. CEDIMENTO À EMISSÃO — antes de cada consulta o sync checa o sinal de
 *      emissão em voo (GERAR do dono na tela) e ESPERA em ciclos de 2s; o
 *      GERAR volta a ser rápido como antes dos blocos 226/228;
 *   4. FILA ROTATIVA — cada rodada consulta uma fatia DIFERENTE dos abertos
 *      (EM_PROCESSAMENTO sempre entra: é o estado que trava/destrava); os 50
 *      em aberto são cobertos em poucas rodadas em vez de sempre os mesmos 15.
 *
 * @param opts.pesada true = inclui órfãos + varredura de excluídas (cron/manual)
 * @param opts.soPresos true = rodada MINI (BLOCO 250): só EM_PROCESSAMENTO
 */
export async function executarSyncBoletos(opts?: { pesada?: boolean; soPresos?: boolean }): Promise<ResumoSync> {
  const inicioRodada = Date.now();
  const pesada = opts?.pesada === true;
  const soPresos = opts?.soPresos === true;

  // ---- BLOCO 231: LOCK POR INSTÂNCIA — uma rodada de cada vez. ----------
  type LockSync = { __dmSyncEmVoo?: boolean; __dmSyncRodada?: number };
  const g = globalThis as unknown as LockSync;
  if (g.__dmSyncEmVoo) {
    return { ok: true, processadas: 0, baixadas: 0, motivo: 'JA_EM_ANDAMENTO', duracaoMs: 0 };
  }
  g.__dmSyncEmVoo = true;
  try {
    return await rodadaSyncBoletos(pesada, inicioRodada, soPresos);
  } finally {
    g.__dmSyncEmVoo = false;
  }
}

async function rodadaSyncBoletos(pesada: boolean, inicioRodada: number, soPresos = false): Promise<ResumoSync> {
  if (!(await hasBoletoColumns())) {
    return { ok: true, processadas: 0, baixadas: 0, motivo: 'SCHEMA_ANTIGO' };
  }
  if (!isInterConfigured()) {
    return { ok: true, processadas: 0, baixadas: 0, motivo: 'INTER_NAO_CONFIGURADO' };
  }

  // BLOCO 231: número da rodada (rotatividade da fila) por instância.
  type ContadorRodada = { __dmSyncRodada?: number };
  const gc = globalThis as unknown as ContadorRodada;
  gc.__dmSyncRodada = (gc.__dmSyncRodada || 0) + 1;
  const rodadaN = gc.__dmSyncRodada || 1;

  const db = getServiceClient();
  const limiteFatia = pesada ? LIMITE_PESADO : LIMITE_LEVE;
  // BLOCO 250: rodada MINI — a fila é SÓ quem está preso em processamento.
  const LIMITE_MINI = 6;
  const { data: abertos, error } = await db
    .from('sales')
    // BLOCO 255: le também o espelho atual (linha/barras/pix/erro) para SÓ
    // gravar quando algo mudar de verdade (fim do update inútil que disparava
    // o realtime e criava aviso fantasma de recebimento a cada rodada).
    .select('id, valor_total, valor_pago, status_pagamento, detalhe_pagamento, inter_boleto_status, inter_boleto_codigo, inter_boleto_seu_numero, inter_boleto_vencimento, inter_boleto_em, client_id, inter_boleto_linha, inter_boleto_barras, inter_boleto_pix, inter_boleto_erro')
    .in('inter_boleto_status', ['EM_PROCESSAMENTO', 'A_RECEBER', 'ATRASADO'])
    .order('inter_boleto_vencimento', { ascending: true, nullsFirst: false })
    .limit(300); // BLOCO 231: lê a fila inteira (barato) e fatia AQUI com rotação

  if (error) {
    return { ok: false, processadas: 0, baixadas: 0, motivo: error.message };
  }
  const filaCheia = (abertos || []) as Record<string, unknown>[];
  if (filaCheia.length === 0) {
    return { ok: true, processadas: 0, baixadas: 0, motivo: 'NADA_ABERTO' };
  }

  // ---- BLOCO 231: FATIA ROTATIVA -------------------------------
  // EM_PROCESSAMENTO entra SEMPRE (é o estado que trava o card e precisa da
  // auto-destrava). O resto (A_RECEBER/ATRASADO) entra em fatias girando por
  // rodada, ordenado pelo vencimento mais próximo primeiro.
  const presos = filaCheia.filter(s => String(s.inter_boleto_status) === 'EM_PROCESSAMENTO');
  const resto = filaCheia.filter(s => String(s.inter_boleto_status) !== 'EM_PROCESSAMENTO');
  const gruposRodada = Math.max(1, Math.ceil(resto.length / limiteFatia));
  const offset = ((rodadaN - 1) % gruposRodada) * limiteFatia;
  const fatia = resto.slice(offset, offset + limiteFatia);
  // BLOCO 250: MINI = só os presos (teto 6); LEVE/PESADA = presos + fatia rotativa.
  const fila = soPresos ? presos.slice(0, LIMITE_MINI) : [...presos, ...fatia];
  if (soPresos && fila.length === 0) {
    // Nenhum boleto único preso — ainda assim confere as PARCELAS presas abaixo.
    const prazoMini = inicioRodada + PRAZO_RODADA_LEVE_MS;
    if (await hasSalesBoletosTable()) {
      const sinc = await sincronizarParcelas(db, LIMITE_MINI, prazoMini, true);
      return { ok: true, processadas: sinc.processadas, baixadas: sinc.baixadas, destravadas: sinc.destravadas, mini: true, duracaoMs: Date.now() - inicioRodada, ...(sinc.falhas > 0 ? { falhas: [{ id: 'parcelas', erro: `${sinc.falhas} falha(s)` }] } : {}) };
    }
    return { ok: true, processadas: 0, baixadas: 0, motivo: 'NADA_PRESO', mini: true, duracaoMs: Date.now() - inicioRodada };
  }

  let processadas = 0;
  let baixadas = 0;
  let destravadas = 0; // BLOCO 226
  const falhas: Array<{ id: string; erro: string }> = [];
  const hojeSp = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  // BLOCO 239: prazo total da rodada + pausa entre chamadas (sync educado).
  // BLOCO 250: a rodada MINI usa o prazo da LEVE (40s é muito para 6 consultas,
  // mas o custo de segurança é zero — a fila já veio cortada).
  const prazoFim = inicioRodada + (pesada ? PRAZO_RODADA_PESADA_MS : PRAZO_RODADA_LEVE_MS);

  let primeiroBoleto = true;
  for (const sale of fila) {
    // BLOCO 239: o que não couber no prazo da rodada fica para a próxima
    // (fila rotativa — nada fica sem sync, o Inter não toma rajada).
    if (!primeiroBoleto && Date.now() >= prazoFim) break;
    if (!primeiroBoleto) await pausaMs(PAUSA_ENTRE_CHAMADAS_MS);
    primeiroBoleto = false;
    const saleId = String(sale.id);
    let codigo = String(sale.inter_boleto_codigo || '');
    const seuNumero = String((sale as any).inter_boleto_seu_numero || '');
    // ===================================================================
    // BLOCO 243 — AUTO-ADOÇÃO DA COBRANCA SOMBRA (fim do "Gerando no
    // Inter..." PARA SEMPRE na venda SEM código). Caso real (28/11): a
    // venda SÓ CUPOM "estava gerando e não deu certo" — o POST morreu
    // antes de gravar o codigoSolicitacao (rede/timeout/5xx) e o sync
    // PULAVA a venda no `if (!codigo) continue`: ninguém nunca olhava o
    // Inter por ela. O boleto com NF (Bagé) foi salvo pelo GERAR do dono
    // (adoção 239/242) — mas quem não clica GERAR de novo fica preso.
    // Agora o sync cuida sozinho de TODA venda EM_PROCESSAMENTO sem código
    // há 5+ minutos (nenhuma emissão viva passa de ~2 min):
    //   1. cobrança VIVA no Inter (busca alvo pelo seuNumero + vencimento
    //      exato) -> ADOITA: grava o código e segue o espelhamento normal
    //      (linha/pix/ATRASADO/BAIXA automática tudo funciona);
    //   2. listagem respondeu e NÃO há cobrança -> FALHA_EMISSAO clara,
    //      o card volta a oferecer GERAR na hora (emissão nunca aceita lá);
    //   3. listagem falhou (rede/token) -> reavalia na próxima rodada.
    // ===================================================================
    let preAdotada: InterCobrancaResultado | null = null;
    if (!codigo && String(sale.inter_boleto_status) === 'EM_PROCESSAMENTO' && seuNumero) {
      const minEm = minutosDesde(sale.inter_boleto_em);
      const podeMexer = minEm === null || minEm >= 5; // sem carimbo = linha legada presa (nunca em voo)
      if (podeMexer) {
        try {
          await cederAEmissao();
          const sombra = await recuperarEmissaoPorSeuNumero(seuNumero, String(sale.inter_boleto_vencimento || ''));
          const codSom = sombra.ok && sombra.resultado ? extrairCodigoEmissao(sombra.resultado.data as Record<string, unknown> | undefined) : '';
          if (codSom) {
            codigo = codSom;
            preAdotada = sombra.resultado || null;
            await db.from('sales').update({
              inter_boleto_codigo: codSom,
              ...(sale.inter_boleto_em ? {} : { inter_boleto_em: new Date().toISOString() }),
            }).eq('id', saleId);
            await logCronEvento(db, { codigo: codSom, seuNumero, saleId, resultado: 'AUTO-ADOÇÃO: cobrança sombra reencontrada pelo seuNumero (a emissão antiga tinha sido ACEITA pelo Inter) — sistema assumiu o boleto sem clique extra', processado: true });
          } else if (sombra.procurou) {
            await db.from('sales').update({
              inter_boleto_status: 'FALHA_EMISSAO',
              inter_boleto_erro: 'Emissão conferida pelo sistema: não existe cobrança no Inter — toque GERAR para emitir o boleto.',
            }).eq('id', saleId);
            destravadas++;
            await logCronEvento(db, { codigo: '', seuNumero, saleId, resultado: 'AUTO-DESTRava (sem código): o Inter NÃO tem essa cobrança — FALHA_EMISSAO e o card volta a oferecer GERAR', processado: true });
            continue;
          } else {
            await logCronEvento(db, { codigo: '', seuNumero, saleId, resultado: 'adoção da sombra não pôde ser conferida (listagem falhou) — reavalia na próxima rodada', processado: false });
            continue;
          }
        } catch (e: unknown) {
          console.warn('[boletos-sync] adoção da sombra falhou:', (e as Error).message);
          continue;
        }
      } else {
        continue; // emissão possivelmente EM VOO agora (menos de 5 min) — o sync não interfere
      }
    }
    if (!codigo) continue;
    try {
      // BLOCO 231: o GERAR do dono passa na frente — sync espera (sem chamar
      // o Inter) enquanto houver emissão em voo nesta instância.
      await cederAEmissao();
      const r = preAdotada ?? await recuperarCobranca(codigo);
      // BLOCO 222 (auto-reparo): 404 = o Inter NAO conhece essa cobranca — a
      // emissao nunca completou lá (rede caiu depois do POST, etc). Antes a
      // venda ficava EM_PROCESSAMENTO PARA SEMPRE ("boleto nao gera"); agora
      // marca FALHA_EMISSAO e o card volta a oferecer GERAR/REEMITIR.
      if (!r.ok && r.status === 404) {
        await db.from('sales').update({
          inter_boleto_status: 'FALHA_EMISSAO',
          inter_boleto_erro: 'Cobranca nao encontrada no Inter (404) — emita o boleto novamente.',
        }).eq('id', saleId);
        await logCronEvento(db, { codigo, seuNumero, saleId, resultado: 'CRON — cobranca nao existe no Inter (404): marcada FALHA_EMISSAO para reemitir', processado: true });
        continue;
      }
      if (!r.ok || !r.data || 'erro' in r.data) {
        falhas.push({ id: saleId, erro: 'consulta falhou' });
        await logCronEvento(db, { codigo, seuNumero, saleId, resultado: `CRON — falha re-consultando cobranca ${codigo.slice(0, 18)}`, processado: false });
        continue;
      }
      const cob = interpretarCobranca(r.data as Record<string, unknown>);
      processadas++;

      // ===================================================================
      // BLOCO 226 — AUTO-DESTRAVAR (boleto ÚNICO): cobrança ainda presa em
      // EM_PROCESSAMENTO no Inter APÓS 60 MINUTOS da emissão local. Caso
      // Paradouro do Campo: o Inter aceita o POST e NUNCA processa, e o
      // cancelamento é recusado nesse estado — o boleto travava o card para
      // sempre e o dono não conseguia gerar novo. Agora o sync libera SOZINHO:
      //   1. tenta cancelar no Inter (se saiu do processamento, cancela de
      //      verdade e elimina o risco de pagamento em duplicidade);
      //   2. marca FALHA_EMISSAO local com mensagem clara (o card volta a
      //      oferecer GERAR — mesmo efeito do botão DESTRAVAR, sem depender
      //      de admin);
      //   3. registra a cobrança ÓRFÃ para vigilância (processarOrfaos);
      //   4. notifica os admins.
      // ===================================================================
      if (cob.status === 'EM_PROCESSAMENTO') {
        const min = minutosDesde(sale.inter_boleto_em);
        if (min !== null && min >= 60) {
          const cliente = await nomeClienteDaVenda(db, sale.client_id);
          let cancelou = false;
          try {
            const c = await cancelarCobranca(codigo, 'Emissao presa - liberada pelo sistema');
            cancelou = c.ok || c.status === 202;
          } catch { /* Inter recusou (esperado) — segue como órfã vigiada */ }
          await db.from('sales').update({
            inter_boleto_status: 'FALHA_EMISSAO',
            inter_boleto_erro: cancelou
              ? `Emissão ficou ${min} min presa em EM_PROCESSAMENTO no Inter e foi CANCELADA lá pelo sistema em ${carimboCurto()}. Gere um boleto novo.`
              : `Emissão ficou ${min} min presa em EM_PROCESSAMENTO no Inter (cancelamento recusado lá) — boleto liberado pelo sistema em ${carimboCurto()}. Gere um boleto novo.`,
          }).eq('id', saleId);
          await registrarOrfao(db, {
            codigo,
            seuNumero,
            saleId,
            fonte: 'auto-destrava-boleto-unico',
            detalhe: `boleto único destravado automaticamente após ${min} min em EM_PROCESSAMENTO (cancelou no Inter: ${cancelou ? 'sim' : 'nao — Inter recusou'})`,
          });
          destravadas++;
          await logCronEvento(db, { codigo, seuNumero, saleId, resultado: `AUTO-DESTRAVA: emissão presa ${min} min — FALHA_EMISSAO local${cancelou ? ' + cancelada no Inter' : ''}`, processado: true });
          await avisarBoletoAutoDestravado(db, { saleId, codigo, cliente, cancelouNoInter: cancelou, minutosPreso: min });
          continue;
        }
      }

      const vencido = !!String(cob.vencimento || '') && String(cob.vencimento) < hojeSp;
      const statusFinal = cob.status === 'A_RECEBER' && vencido && sale.status_pagamento !== 'PAGO'
        ? 'ATRASADO'
        : cob.status;

      const pagoInter = cob.status === 'RECEBIDO' || cob.status === 'MARCADO_RECEBIDO' || (cob.valorRecebido !== null && cob.valorRecebido > 0);
      const baixarAgora = pagoInter && sale.status_pagamento !== 'PAGO';

      // ===================================================================
      // BLOCO 255 — FIM DO UPDATE INÚTIL: o espelho só grava quando ALGO
      // mudou de verdade. Antes cada consulta regravava a MESMA linha
      // (mesmo status, mesmo pix) e o UPDATE dispara o realtime do app:
      // com o aviso antigo (old sempre vazio) isso virava "Recebimento
      // de R$ X" fantasma a cada rodada — a baixa repetida 487.55. Agora:
      //   - nada mudou -> NEM grava (sem realtime, sem egress de update);
      //   - baixa real -> grava sempre (aí o aviso é legítimo).
      // ===================================================================
      const erroEspelho = statusFinal === 'FALHA_EMISSAO' ? 'Falha na emissao no Inter' : null;
      const espelhoMudou =
        String(sale.inter_boleto_status || '') !== String(statusFinal) ||
        String(sale.inter_boleto_linha || '') !== String(cob.linhaDigitavel || '') ||
        String(sale.inter_boleto_barras || '') !== String(cob.codigoBarras || '') ||
        String(sale.inter_boleto_pix || '') !== String(cob.pixCopiaECola || '') ||
        String(sale.inter_boleto_erro || '') !== String(erroEspelho || '');

      if (espelhoMudou || baixarAgora) {
        const patch: Record<string, unknown> = {
          inter_boleto_status: statusFinal,
          inter_boleto_linha: cob.linhaDigitavel || null,
          inter_boleto_barras: cob.codigoBarras || null,
          inter_boleto_pix: cob.pixCopiaECola || null,
          inter_boleto_erro: erroEspelho,
        };

        if (baixarAgora) {
          const valorTotal = Number(sale.valor_total) || 0;
          const carimbo = new Intl.DateTimeFormat('pt-BR', {
            timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
          }).format(new Date());
          const logAnterior = String(sale.detalhe_pagamento || '').trim();
          patch.valor_pago = valorTotal;
          patch.status_pagamento = 'PAGO';
          patch.inter_boleto_status = 'RECEBIDO';
          patch.detalhe_pagamento = `${logAnterior ? logAnterior + ' | ' : ''}BOLETO RECEBIDO (Inter) em ${carimbo} — baixa automatica (sync)`;
          baixadas++;
          // O cron também fica visível no log de eventos (origem CRON)
          // e marca a origem estruturada da baixa (CRON_INTER).
          await logCronEvento(db, { codigo, seuNumero, saleId, resultado: `BOLETO PAGO (via sync) — baixa automatica R$ ${valorTotal.toFixed(2)} (contas a receber + caixa)`, processado: true });
          // BLOCO 221: AVISO aos admins ("toda baixa a gente seja comunicado")
          const cliente = await nomeClienteDaVenda(db, sale.client_id);
          await avisarBaixaBoleto(db, { saleId, valor: valorTotal, origem: 'CRON_INTER', cliente });
        }
        await db.from('sales').update(patch).eq('id', saleId);
      }
      // BLOCO 243: adoção de sombra = já houve cliques anteriores que falharam
      // na tela. Na época pré-242 cada clique deixava UMA cobrança VIVA no
      // Inter (o anti-dobro adotava o resultado da CONSULTA e a checagem
      // antiga matava a emissão). Agora que UMA foi adotada, as OUTRAS
      // cobranças do MESMO boleto (mesmo selo DM... com -rN) são DUPLICADAS:
      // cancela na hora — o que o Inter recusar fica de vigia como órfã.
      if (preAdotada) {
        try {
          const limpas = await cancelarSombrasDuplicadas(db, {
            seloBase: seloBaseDoSeuNumero(seuNumero),
            codigoAdotado: codigo,
            saleId,
            contexto: 'boleto único (sombra adotada pelo sync)',
          });
          if (limpas > 0) await logCronEvento(db, { codigo, seuNumero, saleId, resultado: `LIMPEZA: ${limpas} cobrança(s) DUPLICADA(s) do mesmo boleto cancelada(s) no Inter — risco de pagamento em dobro eliminado`, processado: true });
        } catch { /* limpeza é best-effort — nunca trava o sync */ }
      }
      if (pagoInter) {
        if (sale.status_pagamento !== 'PAGO') await marcarBaixaOrigem(db, saleId, 'CRON_INTER');
        try {
          await db.from('commissions').update({ status: 'DISPONIVEL' }).eq('sale_id', saleId).eq('status', 'A_RECEBER');
        } catch { /* best-effort */ }
      }
    } catch (e: unknown) {
      falhas.push({ id: saleId, erro: e instanceof Error ? e.message : 'erro' });
    }
  }

  // Segunda varredura — PARCELAS do boleto duplo (rota 5).
  // Degradacao graciosa: tabela ausente (SQL 199 pendente) não afeta o sync
  // das vendas acima. BLOCO 231: mesma fatia LEVE/PESADA da rodada.
  // BLOCO 239: mesmo prazo total e pausa entre chamadas da rodada.
  if (await hasSalesBoletosTable()) {
    const sinc = await sincronizarParcelas(db, soPresos ? LIMITE_MINI : limiteFatia, prazoFim, soPresos);
    processadas += sinc.processadas;
    baixadas += sinc.baixadas;
    destravadas += sinc.destravadas;
    if (sinc.falhas > 0) falhas.push({ id: 'parcelas', erro: `${sinc.falhas} falha(s) no sync das parcelas` });
  }

  // BLOCO 226/228 + BLOCO 231: vigilância de órfãos e varredura de vendas
  // excluídas SÓ na rodada PESADA (cron 3x/dia e botão do admin). O auto-sync
  // horário do sino volta a ser LEVE (era isso que deixava o GERAR lento:
  // rodada de hora em hora com a coleção mais pesada da API do Inter).
  let orfaos = 0;
  let orfaosExcluidas = 0;
  if (pesada) {
    // BLOCO 226: vigia as COBRANÇAS ÓRFÃS (liberadas localmente enquanto
    // vivas no Inter) — cancela sozinho quando processarem, avisa se pagarem.
    // BLOCO 239: só quando a rodada ainda tem tempo (as consultas do dono
    // passam na frente).
    if (Date.now() < prazoFim) {
      try {
        orfaos = await processarOrfaos(db, prazoFim);
      } catch (e: unknown) {
        console.warn('[boletos-sync] vigilância de órfãos falhou:', (e as Error).message);
      }
    }

    // BLOCO 228: VARREDURA das cobrancas de VENDAS EXCLUIDAS — o caso real
    // do dono ("acabei de excluir uma venda com boleto gerado! o boleto ficou
    // vivo lá"). A exclusão já cancela na hora; a varredura é a rede extra.
    if (Date.now() < prazoFim) {
      try {
        orfaosExcluidas = await varrerVendasExcluidas(db, prazoFim);
      } catch (e: unknown) {
        console.warn('[boletos-sync] varredura de vendas excluidas falhou:', (e as Error).message);
      }
    }
  }

  return {
    ok: true,
    processadas,
    baixadas,
    destravadas,
    orfaos,
    orfaosExcluidas,
    pesada,
    mini: soPresos,
    duracaoMs: Date.now() - inicioRodada,
    falhas: falhas.length ? falhas : undefined,
  };
}

/**
 * SINCRONIZACAO DAS PARCELAS (boleto duplo do Deivid/R5).
 * Mesma rede de segurança do boleto único, aplicada às cobranças da tabela
 * sales_boletos: reconsulta o Inter, espelha status, marca ATRASADO por
 * vencimento e baixa a parcela paga (a venda fecha quando TODAS pagarem).
 * BLOCO 231: cede à emissão do dono entre chamadas e usa FATIA ROTATIVA
 * (mesma disciplina da fila dos boletos únicos).
 */
async function sincronizarParcelas(db: ReturnType<typeof getServiceClient>, limiteFatia: number, prazoFim: number, soPresos = false): Promise<{ processadas: number; baixadas: number; destravadas: number; falhas: number }> {
  const hojeSp = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  let processadas = 0;
  let baixadas = 0;
  let destravadas = 0; // BLOCO 226
  let falhas = 0;

  const { data: abertas, error } = await db
    .from('sales_boletos')
    .select('id, sale_id, seq, valor, vencimento, status, codigo, seu_numero, linha, barras, pix, erro, emitido_em')
    .in('status', ['EM_PROCESSAMENTO', 'A_RECEBER', 'ATRASADO'])
    .order('vencimento', { ascending: true })
    .limit(120); // BLOCO 231: lê a fila inteira (barato) e fatia AQUI
  if (error) {
    console.warn('[boletos-sync] leitura das parcelas falhou:', error.message);
    return { processadas: 0, baixadas: 0, destravadas: 0, falhas: 1 };
  }
  const cheia = (abertas || []) as unknown as ParcelaRow[];
  // BLOCO 231: fatia rotativa — EM_PROCESSAMENTO sempre entra (auto-destrava),
  // o resto gira por rodada (mesmo esquema da fila dos boletos únicos).
  type ContadorRodada2 = { __dmSyncRodada?: number };
  const rodadaN = (globalThis as unknown as ContadorRodada2).__dmSyncRodada || 1;
  const presas = cheia.filter(p => String(p.status) === 'EM_PROCESSAMENTO');
  const restantes = cheia.filter(p => String(p.status) !== 'EM_PROCESSAMENTO');
  // BLOCO 250: rodada MINI — só as parcelas presas (teto já cortado pelo limite).
  const grupos = Math.max(1, Math.ceil(restantes.length / limiteFatia));
  const offsetP = ((rodadaN - 1) % grupos) * limiteFatia;
  const abertasRot = soPresos ? presas.slice(0, limiteFatia) : [...presas, ...restantes.slice(offsetP, offsetP + limiteFatia)];

  let primeiroaParcela = true;
  for (const p of abertasRot) {
    // BLOCO 239: pausa entre chamadas + prazo total da rodada (sync educado).
    if (!primeiroaParcela && Date.now() >= prazoFim) break;
    if (!primeiroaParcela) await pausaMs(PAUSA_ENTRE_CHAMADAS_MS);
    primeiroaParcela = false;
    // ===================================================================
    // BLOCO 243 — AUTO-ADOÇÃO DA SOMBRA na PARCELA presa em EM_PROCESSAMENTO
    // sem código (mesma recuperação do boleto único, rota 5 inclusa):
    // sombra viva -> adota e espelha; nenhuma cobrança -> FALHA_EMISSAO;
    // listagem falhou -> reavalia na próxima rodada. Guarda de 5 min =
    // nunca interfere numa emissão que pode estar em voo agora.
    // ===================================================================
    let preAdotadaP: InterCobrancaResultado | null = null;
    if (!p.codigo && String(p.status) === 'EM_PROCESSAMENTO' && String(p.seu_numero || '')) {
      const minEm = minutosDesde(p.emitido_em);
      const podeMexerP = minEm === null || minEm >= 5;
      if (podeMexerP) {
        try {
          await cederAEmissao();
          const sombraP = await recuperarEmissaoPorSeuNumero(String(p.seu_numero), String(p.vencimento || ''));
          const codSomP = sombraP.ok && sombraP.resultado ? extrairCodigoEmissao(sombraP.resultado.data as Record<string, unknown> | undefined) : '';
          if (codSomP) {
            p.codigo = codSomP;
            preAdotadaP = sombraP.resultado || null;
            await db.from('sales_boletos').update({
              codigo: codSomP,
              ...(p.emitido_em ? {} : { emitido_em: new Date().toISOString() }),
            }).eq('id', String(p.id));
            await logCronEvento(db, { codigo: codSomP, seuNumero: p.seu_numero || '', saleId: p.sale_id, resultado: `AUTO-ADOÇÃO parcela ${p.seq}: sombra reencontrada pelo seuNumero — boleto da divisão assumido pelo sistema sem clique extra`, processado: true });
          } else if (sombraP.procurou) {
            await db.from('sales_boletos').update({
              status: 'FALHA_EMISSAO',
              erro: 'Emissão conferida pelo sistema: não existe cobrança no Inter — toque GERAR para emitir o boleto.',
            }).eq('id', String(p.id));
            destravadas++;
            await logCronEvento(db, { codigo: '', seuNumero: p.seu_numero || '', saleId: p.sale_id, resultado: `AUTO-DESTRava parcela ${p.seq} (sem código): o Inter NÃO tem essa cobrança — FALHA_EMISSAO, card volta a oferecer GERAR`, processado: true });
            continue;
          } else {
            await logCronEvento(db, { codigo: '', seuNumero: p.seu_numero || '', saleId: p.sale_id, resultado: `parcela ${p.seq}: adoção da sombra não pôde ser conferida (listagem falhou) — reavalia na próxima rodada`, processado: false });
            continue;
          }
        } catch (e: unknown) {
          console.warn('[boletos-sync] adoção da sombra (parcela) falhou:', (e as Error).message);
          continue;
        }
      } else {
        continue; // emissão possivelmente em voo — não interfere
      }
    }
    if (!p.codigo) continue;
    try {
      // BLOCO 231: cede a vez ao GERAR do dono antes de falar com o Inter.
      await cederAEmissao();
      const r = preAdotadaP ?? await recuperarCobranca(p.codigo);
      // BLOCO 222 (auto-reparo da PARCELA): mesmo 404 do boleto unico — sem
      // isso a parcela ficava "Gerando no Inter..." para sempre e travava a
      // venda do boleto duplo (rota 5).
      if (!r.ok && r.status === 404) {
        await db.from('sales_boletos').update({
          status: 'FALHA_EMISSAO',
          erro: 'Cobranca nao encontrada no Inter (404) — gere o boleto novamente.',
        }).eq('id', String(p.id));
        await logCronEvento(db, { codigo: p.codigo, seuNumero: p.seu_numero || '', saleId: p.sale_id, resultado: `CRON parcela ${p.seq} — nao existe no Inter (404): FALHA_EMISSAO para reemitir`, processado: true });
        continue;
      }
      if (!r.ok || !r.data || 'erro' in r.data) {
        falhas++;
        await logCronEvento(db, { codigo: p.codigo, seuNumero: p.seu_numero || '', saleId: p.sale_id, resultado: `CRON parcela ${p.seq} — falha re-consultando ${p.codigo.slice(0, 18)}`, processado: false });
        continue;
      }
      const cob = interpretarCobranca(r.data as Record<string, unknown>);
      processadas++;

      // ===================================================================
      // BLOCO 226 — AUTO-DESTRAVAR (PARCELA): mesma regra do boleto único —
      // parcela presa em EM_PROCESSAMENTO no Inter há 60+ min é liberada
      // sozinha (cancela no Inter quando possível, FALHA_EMISSAO local,
      // órfã registrada, admins avisados). O GERAR volta a aparecer no card
      // sem precisar de admin.
      // ===================================================================
      if (cob.status === 'EM_PROCESSAMENTO') {
        const min = minutosDesde((p as unknown as Record<string, unknown>).emitido_em);
        if (min !== null && min >= 60) {
          let cancelou = false;
          try {
            const c = await cancelarCobranca(p.codigo, 'Emissao presa - liberada pelo sistema');
            cancelou = c.ok || c.status === 202;
          } catch { /* Inter recusou (esperado) — segue como órfã vigiada */ }
          await db.from('sales_boletos').update({
            status: 'FALHA_EMISSAO',
            erro: cancelou
              ? `Emissão ficou ${min} min presa em EM_PROCESSAMENTO no Inter e foi CANCELADA lá pelo sistema em ${carimboCurto()}. Gere o boleto novamente.`
              : `Emissão ficou ${min} min presa em EM_PROCESSAMENTO no Inter (cancelamento recusado lá) — boleto liberado pelo sistema em ${carimboCurto()}. Gere o boleto novamente.`,
          }).eq('id', String(p.id));
          await registrarOrfao(db, {
            codigo: String(p.codigo),
            seuNumero: String(p.seu_numero || ''),
            saleId: String(p.sale_id),
            fonte: 'auto-destrava-parcela',
            detalhe: `parcela ${p.seq} destravada automaticamente após ${min} min em EM_PROCESSAMENTO (cancelou no Inter: ${cancelou ? 'sim' : 'nao — Inter recusou'})`,
          });
          destravadas++;
          await logCronEvento(db, { codigo: p.codigo, seuNumero: p.seu_numero || '', saleId: p.sale_id, resultado: `AUTO-DESTRAVA parcela ${p.seq}: presa ${min} min — FALHA_EMISSAO local${cancelou ? ' + cancelada no Inter' : ''}`, processado: true });
          try {
            const { data: s2 } = await db.from('sales').select('client_id').eq('id', String(p.sale_id)).maybeSingle();
            const cliente = await nomeClienteDaVenda(db, (s2 as Record<string, unknown> | null)?.client_id);
            await avisarBoletoAutoDestravado(db, { saleId: String(p.sale_id), parcelaSeq: p.seq, parcelaTotal: null, codigo: String(p.codigo), cliente, cancelouNoInter: cancelou, minutosPreso: min });
          } catch { /* aviso é best-effort */ }
          continue;
        }
      }

      await espelharParcelaInter(db, p, cob, hojeSp);
      // BLOCO 243: sombra adotada = cliques anteriores deixaram cobranças
      // vivas no Inter para o MESMO boleto da divisão (selo DM...-P<seq>).
      // Cancela as DUPLICADAS (a adotada fica; o que recusar vira órfã
      // vigiada) — anti pagamento em dobro na rota 5.
      if (preAdotadaP) {
        try {
          const limpasP = await cancelarSombrasDuplicadas(db, {
            seloBase: seloBaseDoSeuNumero(String(p.seu_numero || '')),
            codigoAdotado: String(p.codigo),
            saleId: String(p.sale_id),
            contexto: `parcela ${p.seq} (sombra adotada pelo sync)`,
          });
          if (limpasP > 0) await logCronEvento(db, { codigo: String(p.codigo), seuNumero: p.seu_numero || '', saleId: p.sale_id, resultado: `LIMPEZA parcela ${p.seq}: ${limpasP} cobrança(s) DUPLICADA(s) do mesmo boleto cancelada(s) no Inter`, processado: true });
        } catch { /* best-effort */ }
      }
      const pagoInter = cob.status === 'RECEBIDO' || cob.status === 'MARCADO_RECEBIDO' || (cob.valorRecebido !== null && cob.valorRecebido > 0);
      if (pagoInter) {
        const baixou = await baixarParcelaPaga(db, p, 'CRON_INTER');
        if (baixou) baixadas++;
        await logCronEvento(db, { codigo: p.codigo, seuNumero: p.seu_numero || '', saleId: p.sale_id, resultado: `PARCELA ${p.seq} PAGA (via sync) — baixa automatica R$ ${Number(p.valor).toFixed(2)}`, processado: true });
      } else {
        await logCronEvento(db, { codigo: p.codigo, seuNumero: p.seu_numero || '', saleId: p.sale_id, resultado: `CRON parcela ${p.seq} — STATUS ${cob.status}`, processado: true });
      }
    } catch (e: unknown) {
      falhas++;
      console.warn('[boletos-sync] parcela', p.seq, 'falhou:', (e as Error).message);
    }
  }
  return { processadas, baixadas, destravadas, falhas };
}

// ---------------------------------------------------------------------------
// BLOCO 243 — CANCELAMENTO DAS COBRANCAS DUPLICADAS do MESMO boleto.
// Na época pré-242 cada clique GERAR sobre uma emissão que morria deixava
// UMA cobrança viva no Inter (o anti-dobro adotava o resultado da consulta
// e a checagem antiga convertia o sucesso em FALHA "HTTP 200"). Vendas
// clicadas várias vezes podem ter 2-3+ cobranças do MESMO débito lá dentro:
// o cliente recebe/recebeu várias linhas digitáveis e pode PAGAR EM DOBRO.
// Depois de uma ADOÇÃO (sistema assumiu UMA cobrança), esta rotina lista a
// coleção e cancela toda cobrança VIVA com o MESMO selo (DM<9hex> para
// boleto único, DM<8hex>-P<seq> para parcela — originais e reemissões -rN),
// EXCETO a adotada. Cancelamento recusado (EM_PROCESSAMENTO) -> registra
// ÓRFÃ com saleId: o vigilante (226) cancela quando sair do processamento.
// Na venda ainda existente a varredura de excluídas (228) NÃO atinge — é
// esta limpeza que elimina o risco. Só roda quando houve adoção (raro):
// um listagem a mais por adoção, dentro da disciplina de prazo do sync.
// ---------------------------------------------------------------------------
export async function cancelarSombrasDuplicadas(
  db: ReturnType<typeof getServiceClient>,
  o: { seloBase: string; codigoAdotado: string; saleId: string; contexto: string }
): Promise<number> {
  const selo = String(o.seloBase || '').trim().toUpperCase();
  if (!selo || !o.codigoAdotado) return 0;
  const padrao = new RegExp(`^${selo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(R\\d+)?$`, 'i');
  const hoje = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const t = new Date(`${hoje}T12:00:00Z`).getTime();
  const ini = new Date(t - 2 * 86400000).toISOString().slice(0, 10);
  const fim = new Date(t + 120 * 86400000).toISOString().slice(0, 10);
  const r = await listarCobrancas({ dataInicial: ini, dataFinal: fim, size: 200, maxPaginas: 1 });
  if (!r.ok) return 0;
  let canceladas = 0;
  for (const item of r.itens as CobrancaColecaoItem[]) {
    if (!padrao.test(String(item.seuNumero || '').toUpperCase())) continue;
    if (String(item.codigo) === String(o.codigoAdotado)) continue; // a adotada fica
    const situacao = String(item.situacao || '').toUpperCase();
    if (!['EM_PROCESSAMENTO', 'A_RECEBER', 'ATRASADO'].includes(situacao)) continue; // morta — nada a fazer
    try {
      const c = await cancelarCobranca(item.codigo, 'Cobranca duplicada - cancelada pelo sistema');
      if (c.ok || c.status === 202 || c.status === 404) {
        canceladas++;
        await logCronEvento(db, { codigo: item.codigo, seuNumero: item.seuNumero, saleId: o.saleId, resultado: `cobrança DUPLICADA cancelada no Inter (estava ${situacao}; ${o.contexto}) — cliente nunca paga o mesmo boleto 2x`, processado: true });
        continue;
      }
    } catch { /* segue para órfã */ }
    await registrarOrfao(db, {
      codigo: item.codigo,
      seuNumero: String(item.seuNumero || ''),
      saleId: o.saleId,
      fonte: 'sombra-duplicada',
      detalhe: `cobrança DUPLICADA do mesmo boleto (${o.contexto}) segue viva no Inter (${situacao}; cancelamento recusado nesta rodada) — o vigilante cancela sozinho quando sair do processamento`,
    });
  }
  return canceladas;
}

// ---------------------------------------------------------------------------
// BLOCO 226 — VIGILÂNCIA DAS COBRANÇAS ÓRFÃS DO INTER.
// Órfã = cobrança viva lá dentro cujo boleto o sistema já liberou (DESTRAVAR
// manual ou auto-destrava). Enquanto EM_PROCESSAMENTO ninguém consegue pagá-la
// (sem linha digitável) — mas SE ela processar um dia, o cliente receberia um
// boleto que o sistema não conhece mais: aqui o sync CANCELA sozinho quando
// ela vira A_RECEBER (o Inter aceita cancelar nesse estado) e avisa URGENTE
// caso alguém já tenha PAGADO. Pendências ficam com processado=false e são
// reavaliadas na próxima rodada. Sem SQL novo (usa a webhook_logs do SQL 167).
// ---------------------------------------------------------------------------
const LIMITE_ORFAOS = 10;

async function processarOrfaos(db: ReturnType<typeof getServiceClient>, prazoFim: number): Promise<number> {
  let tratados = 0;
  let pendentes: Record<string, unknown>[] = [];
  try {
    const { data, error } = await db
      .from('webhook_logs')
      .select('id, codigo, seu_numero, sale_id, resultado')
      .eq('origem', 'ORFAO_INTER')
      .eq('processado', false)
      .order('criado_em', { ascending: true })
      .limit(LIMITE_ORFAOS);
    if (error) {
      console.warn('[boletos-sync] leitura de órfãos falhou:', error.message);
      return 0;
    }
    pendentes = (data || []) as Record<string, unknown>[];
  } catch {
    return 0; // tabela ausente (SQL 167 pendente) — vigilância degrada ok
  }

  const clienteDaSale = async (saleId: string): Promise<string | null> => {
    if (!saleId) return null;
    try {
      const { data: s } = await db.from('sales').select('client_id').eq('id', saleId).maybeSingle();
      return await nomeClienteDaVenda(db, (s as Record<string, unknown> | null)?.client_id);
    } catch {
      return null;
    }
  };

  let primeiroOrfao = true;
  for (const o of pendentes) {
    const logId = String(o.id || '');
    const codigo = String(o.codigo || '');
    const saleId = String(o.sale_id || '');
    const baseTxt = String(o.resultado || '').slice(0, 140);
    // BLOCO 239: pausa entre chamadas + prazo da rodada (sync educado).
    if (!primeiroOrfao && Date.now() >= prazoFim) break;
    if (!primeiroOrfao) await pausaMs(PAUSA_ENTRE_CHAMADAS_MS);
    primeiroOrfao = false;
    // BLOCO 231: consulta/cancelamento do vigilante também cedem ao GERAR.
    await cederAEmissao();
    if (!codigo || !logId) {
      // registro sem codigo não tem o que vigiar — fecha (update é no-op se logId vazio)
      if (logId) {
        await db.from('webhook_logs').update({ processado: true, resultado: `${baseTxt} | sem codigo — fechado` }).eq('id', logId);
      }
      continue;
    }
    const r = await recuperarCobranca(codigo);
    // Órfã deixou de existir no Inter — objetivo alcançado, fecha o registro.
    if (!r.ok && r.status === 404) {
      await db.from('webhook_logs').update({ processado: true, resultado: `${baseTxt} | órfã não existe mais no Inter (404) — fechado` }).eq('id', logId);
      tratados++;
      continue;
    }
    if (!r.ok || !r.data || 'erro' in r.data) continue; // falha de consulta — reavalia na próxima rodada
    const cob = interpretarCobranca(r.data as Record<string, unknown>);
    const situacao = cob.status;

    // PAGA: o caso grave — cliente pagou cobrança que o sistema não conhece.
    const pagaInter = situacao === 'RECEBIDO' || situacao === 'MARCADO_RECEBIDO' || (cob.valorRecebido !== null && cob.valorRecebido > 0);
    if (pagaInter) {
      const cliente = await clienteDaSale(saleId);
      await avisarBoletoOrfao(db, { codigo, situacao, saleId: saleId || null, cliente, valor: cob.valorRecebido, paga: true });
      await logCronEvento(db, { codigo, seuNumero: String(o.seu_numero || ''), saleId: saleId || undefined, resultado: `ORFÃ PAGA pelo cliente R$ ${Number(cob.valorRecebido || 0).toFixed(2)} — aviso urgente aos admins`, processado: true });
      await db.from('webhook_logs').update({ processado: true, resultado: `${baseTxt} | órfã PAGA — admin avisado` }).eq('id', logId);
      tratados++;
      continue;
    }

    // Já morta lá dentro (cancelada pelo humano do Inter, expirada...) — fecha.
    if (['CANCELADO', 'EXPIRADO', 'REJEITADO', 'FALHA_EMISSAO'].includes(situacao)) {
      await db.from('webhook_logs').update({ processado: true, resultado: `${baseTxt} | órfã morreu no Inter (${situacao}) — fechado` }).eq('id', logId);
      tratados++;
      continue;
    }

    // EM_PROCESSAMENTO / A_RECEBER / ATRASADO: cancelar no Inter (A_RECEBER
    // é o estado em que o Inter ACEITA o cancelamento — risco eliminado).
    const c = await cancelarCobranca(codigo, 'Cobranca sobrando - cancelada pelo sistema');
    const cancelou = c.ok || c.status === 202;
    if (cancelou) {
      const cliente = await clienteDaSale(saleId);
      await avisarBoletoOrfao(db, { codigo, situacao, saleId: saleId || null, cliente, valor: cob.valor, cancelada: true });
      await logCronEvento(db, { codigo, seuNumero: String(o.seu_numero || ''), saleId: saleId || undefined, resultado: `ORFÃ cancelada no Inter (estava ${situacao}) — risco de pagamento duplicado eliminado`, processado: true });
      await db.from('webhook_logs').update({ processado: true, resultado: `${baseTxt} | órfã CANCELADA no Inter (estava ${situacao})` }).eq('id', logId);
      tratados++;
    }
    // Recusado de novo (EM_PROCESSAMENTO): segue pendente — próxima rodada
    // tenta de novo até o Inter processar ou matar a cobrança.
  }
  return tratados;
}

// ---------------------------------------------------------------------------
// BLOCO 228 — VARREDURA DE COBRANCAS DE VENDAS EXCLUIDAS (regra do dono:
// "acabei de excluir uma venda com boleto gerado! o sistema deve cancelar
// esse boleto!"). O cancelamento NA HORA da exclusao agora existe (lib/
// cascataCancelamento -> cancelarBoletosAntesExclusao), mas exclusoes antigas
// e falhas deixaram cobrancas VIVAS no Inter sem venda de origem. Aqui o sync
// pergunta ao Inter (colecao de cobrancas, janela de vencimento larga) e
// cancela sozinho toda cobranca viva cuja venda nao existe mais no sistema:
//   - viva e cancelavel -> cancelada (202/ok) — risco eliminado;
//   - recusada (EM_PROCESSAMENTO) -> ORFA registrada — o vigilante cancela
//     quando sair do processamento (Bloco 226);
//   - PAGA pelo cliente -> aviso URGENTE aos admins (dinheiro de venda que
//     nao existe — ajuste manual/reembolso);
//   - 404/ja morta -> nada a fazer.
// Casamento por seuNumero: boleto unico = "DM" + 9 chars do sale_id sem
// hifens; parcela = "DM" + 8 chars + "-P<seq>" (seuNumeroParcela). O sistema
// so cancela cobrancas com o selo DM — cobranca emitida fora do app (outro
// canal, portal do Inter) fica FORA do alcance: nunca cancela coisa alheia.
// ---------------------------------------------------------------------------
const JANELA_VARREDURA_DIAS = 30; // BLOCO 231: era 120 (240 dias de janela = coleção gigante). A exclusão cancela na hora (228) — órfã nova é recente; 30 dias cobre com folga.
const LIMITE_VARREDURA_RODADA = 8;

async function varrerVendasExcluidas(db: ReturnType<typeof getServiceClient>, prazoFim: number): Promise<number> {
  const hoje = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const tHoje = new Date(`${hoje}T12:00:00Z`).getTime();
  const ini = new Date(tHoje - JANELA_VARREDURA_DIAS * 86400000).toISOString().slice(0, 10);
  const fim = new Date(tHoje + JANELA_VARREDURA_DIAS * 86400000).toISOString().slice(0, 10);
  // BLOCO 231: cede a vez ao GERAR do dono antes da coleção (a chamada mais
  // pesada da API do Inter) e pergunta LEVE: 1 página x 200 itens (antes eram
  // 2 x 500 = até 1 MB de JSON por rodada — a causa da demora do sync).
  await cederAEmissao();
  const r = await listarCobrancas({ dataInicial: ini, dataFinal: fim, size: 200, maxPaginas: 1 });
  if (!r.ok || r.itens.length === 0) {
    // BLOCO 228: transparente — se a pergunta ao Inter falhar (token/rate
    // limit), o sync REGISTRA a falha em vez de passar silencioso por "0".
    if (!r.ok) {
      await logCronEvento(db, { resultado: `varredura de vendas excluidas NAO completou: ${String(r.erro || 'falha').slice(0, 160)} — proxima rodada tenta de novo`, processado: false });
    }
    return 0;
  }

  // selos DM de TODAS as vendas vivas (os 2 formatos: boleto unico 9 chars,
  // parcela 8 chars) — cobranca cujo selo esta aqui tem venda de origem.
  const vivos = new Set<string>();
  const { data: ids, error: errIds } = await db.from('sales').select('id').limit(200000);
  if (errIds) return 0;
  for (const row of (ids || []) as Array<{ id: string }>) {
    const hex = String(row.id || '').replace(/-/g, '').toUpperCase();
    vivos.add(`DM${hex.slice(0, 9)}`);
    vivos.add(`DM${hex.slice(0, 8)}`);
  }

  const vivas = ['EM_PROCESSAMENTO', 'A_RECEBER', 'ATRASADO'];
  let canceladas = 0;
  let tratadas = 0;
  let primeiroItemVarredura = true;
  for (const item of r.itens as CobrancaColecaoItem[]) {
    if (tratadas >= LIMITE_VARREDURA_RODADA) break;
    // BLOCO 239: pausa entre chamadas + prazo da rodada (sync educado).
    if (!primeiroItemVarredura && Date.now() >= prazoFim) break;
    if (!primeiroItemVarredura) await pausaMs(PAUSA_ENTRE_CHAMADAS_MS);
    primeiroItemVarredura = false;
    // BLOCO 231: cancelamento é chamada ao Inter — o GERAR do dono na tela
    // passa na frente também aqui.
    await cederAEmissao();
    const m = String(item.seuNumero || '').toUpperCase().match(/^DM([0-9A-Z]{8,9})/);
    if (!m) continue; // sem selo DM — emitida fora do app, nao mexe
    if (vivos.has(`DM${m[1]}`)) continue; // venda existe — nao e orfa
    const situacao = String(item.situacao || '').toUpperCase();
    // DINHEIRO REAL: cliente pagou cobranca de venda que foi excluida
    if (['RECEBIDO', 'MARCADO_RECEBIDO'].includes(situacao)) {
      tratadas++;
      try {
        await avisarBoletoOrfao(db, { codigo: item.codigo, situacao, saleId: null, cliente: item.pagadorNome || null, valor: item.valor, paga: true });
        await logCronEvento(db, { codigo: item.codigo, seuNumero: item.seuNumero, resultado: `ORFA de venda EXCLUIDA foi PAGA pelo cliente R$ ${Number(item.valor || 0).toFixed(2)} (${item.pagadorNome || 'pagador'}) — AJUSTE MANUAL/reembolso necessario`, processado: true });
      } catch { /* best-effort */ }
      continue;
    }
    if (!vivas.includes(situacao)) continue; // ja morta (CANCELADO/EXPIRADO/...) — nada a fazer
    // ja registrada como orfa pendente? o vigilante (Bloco 226) cuida — nao duplica
    const { data: dup } = await db.from('webhook_logs')
      .select('id').eq('origem', 'ORFAO_INTER').eq('processado', false).eq('codigo', item.codigo.slice(0, 120)).limit(1);
    if (dup && dup.length > 0) continue;
    try {
      const c = await cancelarCobranca(item.codigo, 'Venda excluida - cancelamento automatico');
      if (c.ok || c.status === 202 || c.status === 404) {
        canceladas++;
        tratadas++;
        try {
          await avisarBoletoOrfao(db, { codigo: item.codigo, situacao, saleId: null, cliente: item.pagadorNome || null, valor: item.valor, cancelada: true });
        } catch { /* aviso best-effort */ }
        await logCronEvento(db, { codigo: item.codigo, seuNumero: item.seuNumero, resultado: `ORFA de venda EXCLUIDA cancelada no Inter (estava ${situacao}) — cliente nunca paga venda que nao existe mais`, processado: true });
        continue;
      }
      // recusada agora (EM_PROCESSAMENTO) — registra ORFA: o vigilante cancela
      // sozinho assim que sair do processamento
      await registrarOrfao(db, {
        codigo: item.codigo,
        seuNumero: String(item.seuNumero || ''),
        fonte: 'varredura-venda-excluida',
        detalhe: `cobranca de venda EXCLUIDA segue viva no Inter (${situacao}; cancelamento recusado nesta rodada) — cancela sozinho quando sair do processamento`,
      });
      tratadas++;
    } catch { /* falha de rede/token — proxima rodada tenta de novo */ }
  }
  return canceladas;
}
