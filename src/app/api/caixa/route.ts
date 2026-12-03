import { NextRequest, NextResponse } from 'next/server';
import { getServiceClient, isServerSupabaseConfigured, devBridge } from '@/lib/serverSupabase';
import { sessionFromRequest, isAdminSession } from '@/lib/session';
import { registrarPagamentoCaixa, type CaixaMetodo, type CaixaOrigem } from '@/lib/caixaLedger';
// BLOCO 118.3: caixa exclusivo do David (Rota 5) — casamento por nome server-side
import { isDavidNome } from '@/lib/equipe';
// BLOCO 248 (plano free do Supabase no limite): cache leve 45 s + Cache-Control max-age (BLOCO 249)
// — o polling do caixa para de refazer as mesmas queries e de rebaixar o
// mesmo JSON a cada 20 s (log ingestion e egress do Supabase).
import { chaveCache, lerCacheLeve, respostaDoCacheLeve, respostaLeve, invalidarCacheLeve } from '@/lib/httpLeve';

/**
 * BLOCO 118 — CAIXA: FECHAMENTO PERSISTIDO + LEDGER DE PAGAMENTOS
 * BLOCO 118.3 (regra do dono): o CAIXA é EXCLUSIVO do DAVID (Rota 5).
 * BLOCO 165 (mudança de regra do dono, 16/11/2026): "o caixa do david esta
 * zerado! mas deve aparecer todos os recebidos em dinheiro, pix e boletos!
 * desde sexta dia 13" — o caixa passa a mostrar DINHEIRO/PIX À VISTA + os
 * BOLETOS gerados nas vendas a prazo dele (o recebimento real segue no Contas
 * a Receber). Recebimento MANUAL do admin e pix do PORTAL continuam fora;
 * vendas de OUTROS vendedores não entram (compensação deles é comissão).
 * Fonte principal do ledger: TRIGGER SQL trg_caixa_david_sales (bloco 165)
 * — à prova de sessão expirada (causa do caixa zerado). O POST é redundância
 * idempotente. Ajuste manual do admin entra via AJUSTE.
 *
 * GET  /api/caixa                      [ADMIN | SECRETARIO | VENDEDOR]
 *   Caixa corrente (aberto) + histórico de fechamentos:
 *   { ok, aberto: { desde, pagamentos[], totais{dinheiro,pix,deposito,boleto,total} },
 *          historico: [{id, fechadoEm, fechadoPorNome, totais, qtde, observacao}] }
 *   BLOCO 165: BOLETO (venda a prazo do David) entrou no caixa — o dono quer
 *   "todos os recebidos em dinheiro, pix e boletos". total = soma de TUDO.
 *   Pagamentos NÃO trazem a foto inline — o <img> busca por GET /api/caixa/foto?id=.
 *
 *   BLOCO 167 (regra do dono): "quando fechar caixa zera e começa tudo denovo.
 *   As vendas a prazo só zera quando o pagamento a prazo ocorrer."
 *   - O FECHAR trava SOMENTE o À VISTA (dinheiro/pix/depósito). Os BOLETOS
 *     PENDENTES continuam no caixa aberto e só "zeram" (pago_em) quando o
 *     pagamento a prazo ocorrer de verdade (webhook do Inter / boletos-sync /
 *     recebimento manual — trigger trg_baixa_boleto_caixa do SQL 167).
 *   - FECHAR continua EXCLUSIVO do ADMIN (isAdminSession) a qualquer momento.
 *   - O caixa "sempre atualiza": polling de 20s no front (CaixaFechamento).
 *
 * POST /api/caixa                      body { acao: 'REGISTRAR' | 'FECHAR' | 'EXCLUIR' }
 *   REGISTRAR [ADMIN | SECRETARIO | VENDEDOR]:
 *     { origem VENDA|ENTREGA|AJUSTE, metodo, valor, saleId?, cliente?, vendedor?, comprovante?, detalhe? }
 *     Grava 1 linha no ledger (dataURL de comprovante vai ao Storage). Idempotente
 *     por venda+método+valor ainda abertos. VENDA/ENTREGA só para vendedor David.
 *     BLOCO 165: a fonte PRINCIPAL é a trigger SQL trg_caixa_david_sales (grava
 *     direto no banco, à prova de sessão expirada) — este POST é redundância
 *     (a idempotência impede duplicar).
 *     RECEBIMENTO/PORTAL recusados (recebimento manual/portal não entra).
 *   EXCLUIR [ADMIN | SECRETARIO] (BLOCO 124):
 *     { id } — apaga UMA linha do LEDGER do caixa ABERTO (fechamento_id null).
 *     Correção do dono: entrada errada no caixa (ex. recebimento a prazo que
 *     poluiu o caixa à vista do David) sai da tela, mas NADA da venda é
 *     tocado (sales/sale_items/comissão/comprovante ficam intactos). Linha já
 *     presa em fechamento é imutável (histórico) -> 409.
 *   FECHAR [ADMIN]:
 *     { observacao? } — cria o snapshot em caixa_fechamentos_geral (totais + jsonb dos
 *     pagamentos) e prende os pagamentos abertos (fechamento_id = id). O caixa
 *     volta a zerar (novo período).
 *
 * BLOCO 232 (regra do dono — contas do David + pagamento com recibo):
 *   GET devolve também:
 *     resumo: {
 *       vista { dinheiro, pix, deposito, total, qtde } — o que ele TROUXE à vista
 *         no período (dinheiro que trava no fechamento);
 *       prazo { geradoNoPeriodo, qtdeGerados, recebidoNoPeriodo, qtdeRecebidos,
 *         recebidosLista[{pagoEm,valor,cliente}], pendentes, qtdePendentes } —
 *         a prazo gerado no período e QUANDO cada boleto foi PAGO/BAIXADO
 *         (pago_em — trigger SQL 167);
 *       totalGerado — à vista + a prazo gerado no período.
 *     }
 *     repasses[] — pagamentos que o admin JÁ fez ao David (caixa_repasses_david,
 *       SQL 232) com recibo_numero para reimprimir.
 *   POST { acao: 'REPASSE', valor, forma?, observacao? }  [ADMIN]
 *     Registra o pagamento que o dono faz ao David (valor DIGITADO na tela) e
 *     devolve o recibo numerado. NÃO entra em caixa_pagamentos e NÃO interfere
 *     no fechamento — é o registro do dinheiro que o dono PAGA a ele.
 *
 * SQL: sql/bloco118_caixa_fechamento.sql + sql/bloco167 (pago_em) +
 *      sql/bloco232_caixa_repasses_david.sql (repasses/recibos).
 *
 * BLOCO 233 (regra do dono — A LINHA DO CAIXA, números fáceis sem poluição):
 *   "total de vendas geradas isso em azul, em Verde tudo o que foi recebido
 *   a vista Dinheiro + Pix e tbm prazo já pago na mesma linha tudo que ainda
 *   está a prazo... meus cálculos serão encima do que já entrou no caixa...
 *   quando o caixa for fechado vc deve perguntar se realmente deseja fechar,
 *   então ali zeramos os contadores do que foi recebido e continuamos tendo
 *   visão do que vai entrar, conforme vai entrando vai caindo em recebidos."
 *   GET devolve resumo.recebidoNoCaixa = VERDE (à vista dinheiro+pix+depósito
 *   do caixa aberto + boletos com baixa no período) — calculado AQUI no
 *   servidor (fonte única da verdade). No FECHAR os recebidos zeram (à vista
 *   prende no fechamento; desde avança) e o A PRAZO pendente segue visível
 *   até o pagamento cair — quando cai, entra no VERDE do novo período.
 *
 * BLOCO 234 (regra do dono — TELA DO DAVID + RECIBO DE ENTREGA):
 *   "tela caixa que aparece para o David deve mostrar tudo que entrou a vista
 *   dinheiro e Pix, no período de um fechamento de caixa até outro. Quem
 *   fecha o caixa é login admin. Conforme o caixa é fechado vai zerando.
 *   Somente isso e nada mais. Quando zerado o caixa o recibo gera para
 *   comprovar que foi entregue o dinheiro."
 *   - A visão VENDEDOR (David) já é servida por este GET (aberto.pagamentos
 *     filtrado a DINHEIRO+PIX no front — tela simplificada, nada mais).
 *   - No FECHAR, a resposta passa a carregar os dados do RECIBO DE ENTREGA
 *     (recibo_numero da coluna nova SQL 234, janela_inicio, dinheiro, pix,
 *     depósito, total, qtde, quem fechou) — o front gera o recibo imprimível
 *     que comprova que o David ENTREGOU o dinheiro ao caixa da empresa.
 *   - GET histórico devolve janela_inicio + recibo_numero para REIMPRIMIR o
 *     recibo do fechamento — a via é sempre a mesma (número sequencial).
 *   - Coluna recibo_numero ausente (SQL 234 pendente): fechamento funciona
 *     igual e o recibo sai com número derivado do id (fallback determinístico).
 */

const round2 = (v: number) => Math.round(v * 100) / 100;

// ---------------------------------------------------------------------------
// BLOCO 167: coluna pago_em (SQL 167) pode ainda não existir no banco — o
// filtro "boleto pendente" só entra quando a coluna existe (cache por instância
// com fallback automático no primeiro erro 42703).
// ---------------------------------------------------------------------------
let pagoEmOkCache: boolean | null = null;

// BLOCO 234: coluna recibo_numero (SQL 234) pode ainda não existir — mesmo
// padrão do pago_em: cache por instância + fallback automático no 42703.
// O recibo de entrega é gerado PELO FRONT a partir dos dados do fechamento;
// a coluna só dá o número sequencial estável do recibo.
let reciboNumOkCache: boolean | null = null;

// ---------------------------------------------------------------------------
// BLOCO 267 — EXCLUSÃO LÓGICA: o EXCLUIR NÃO apaga mais a linha do ledger;
// marca excluido=true (+ quem/quando). A linha continua no ledger, então a
// chave sale_id+metodo+valor segue existindo e as TRIGGERS (165/252) e o
// backfill NÃO recriam o pagamento — antes, apagava e o valor VOLtava (o dono
// via "foi excluído" mas o caixa não descontava). Totais e listas filtram
// excluido=false. Fallback: SQL 267 pendente -> segue sem o filtro.
// ---------------------------------------------------------------------------
let excluidoOkCache: boolean | null = null;
function ehErroExcluido(e: any): boolean {
  return /excluido/i.test(String(e?.message || '') + String(e?.details || ''));
}

function erroColunaFaltando(e: any): boolean {
  const code = String(e?.code || e?.details?.code || '');
  return code === '42703' || /pago_em|does not exist|schema cache/i.test(String(e?.message || ''));
}

/** Query do LEDGER ABERTO do caixa: à vista aberto + boletos PENDENTES (167).
 *  BLOCO 217: limite paramétrico — GET usa 600 (UI), FECHAR usa 5000: o
 *  snapshot do fechamento precisa enxergar TODOS os pagamentos que o update
 *  vai prender (antes, com 600, um caixa com mais de 600 pagamentos à vista
 *  gravaria totais MENORES que o real — números não reais). */
function openLedgerQuery(supabase: any, campos: string, limite = 600) {
  let q = supabase
    .from('caixa_pagamentos')
    .select(campos)
    .is('fechamento_id', null);
  // BLOCO 267: excluído (excluido=true) NÃO conta no caixa — descontou.
  if (excluidoOkCache !== false) q = q.eq('excluido', false);
  q = q.order('criado_em', { ascending: true }).limit(limite);
  // pago_em IS NULL = boleto pendente (não pago). Com a coluna:
  // "metodo != BOLETO OU pago_em IS NULL" = à vista aberto + boletos pendentes.
  return pagoEmOkCache === false ? q : q.or('metodo.neq.BOLETO,pago_em.is.null');
}

/** 503 amigável quando o SQL do bloco 118 ainda não rodou. */
function sqlFaltando(e: any) {
  const msg = String(e?.message || '');
  const code = String(e?.code || '');
  return code === '42P01' || code === 'PGRST205' || /caixa_pagamentos|caixa_fechamentos_geral|does not exist|schema cache/i.test(msg);
}

export async function GET(req: NextRequest) {
  if (!isServerSupabaseConfigured()) {
    const bridged = await devBridge(req);
    if (bridged) return bridged;
    return NextResponse.json({ ok: false, error: 'Servidor nao configurado.' }, { status: 503 });
  }
  const session = sessionFromRequest(req);
  if (!session) return NextResponse.json({ ok: false, error: 'Sessao expirada. Entre novamente.' }, { status: 401 });
  if (!['ADMIN', 'SECRETARIO', 'VENDEDOR'].includes(session.perfil)) {
    return NextResponse.json({ ok: false, error: 'Acesso restrito.' }, { status: 403 });
  }

  const supabase = getServiceClient();
  try {
    // BLOCO 248: dentro da janela TTL responde da memória (0 queries no
    // Supabase = 0 log ingestion); fora dela responde 200 SEMPRE com
    // Cache-Control: private, max-age (BLOCO 249 — fim do 304, que quebrava
    // o fetch das telas) — dentro do max-age o browser nem envia a request
    // (0 payload na rede = egress). Mutação (POST) invalida na hora.
    const ck = chaveCache('cx', session.sub);
    const hit = lerCacheLeve(ck);
    if (hit) return respostaDoCacheLeve(req, hit);

    // Ledger do caixa ABERTO (fechamento_id null): à vista aberto + boletos
    // pendentes — boleto JÁ PAGO (pago_em preenchido) some da conferência (167).
    let { data: rows, error: rowsErr } = await openLedgerQuery(
      supabase,
      'id, criado_em, origem, sale_id, cliente, vendedor, metodo, valor, comprovante, detalhe, usuario_nome'
    );
    // BLOCO 267: coluna excluido ainda não existe (SQL 267 pendente) — retry
    // SEM o filtro (tem que vir ANTES do fallback do pago_em, senão o cache
    // dele é marcado falso por engano).
    if (rowsErr && ehErroExcluido(rowsErr) && excluidoOkCache !== false) {
      excluidoOkCache = false;
      ({ data: rows, error: rowsErr } = await openLedgerQuery(
        supabase,
        'id, criado_em, origem, sale_id, cliente, vendedor, metodo, valor, comprovante, detalhe, usuario_nome'
      ));
    }
    // SQL 167 ainda não rodou (coluna pago_em não existe): cai no filtro antigo.
    if (rowsErr && erroColunaFaltando(rowsErr) && pagoEmOkCache !== false) {
      pagoEmOkCache = false;
      ({ data: rows, error: rowsErr } = await openLedgerQuery(
        supabase,
        'id, criado_em, origem, sale_id, cliente, vendedor, metodo, valor, comprovante, detalhe, usuario_nome'
      ));
    } else if (!rowsErr && pagoEmOkCache === null) {
      pagoEmOkCache = true;
    }
    if (rowsErr && sqlFaltando(rowsErr)) {
      return NextResponse.json({ ok: false, error: 'Banco desatualizado: rode o SQL do Bloco 118 (fechamento de caixa).' }, { status: 503 });
    }
    if (rowsErr) throw rowsErr;

    const pags = (rows || []) as any[];
    const totais = { dinheiro: 0, pix: 0, deposito: 0, boleto: 0, total: 0 };
    for (const p of pags) {
      const v = Number(p.valor || 0);
      const m = String(p.metodo || '').toUpperCase();
      if (m === 'DINHEIRO') totais.dinheiro += v;
      else if (m === 'PIX') totais.pix += v;
      else if (m === 'DEPOSITO') totais.deposito += v;
      else if (m === 'BOLETO') totais.boleto += v;
      totais.total += v;
    }
    totais.dinheiro = round2(totais.dinheiro);
    totais.pix = round2(totais.pix);
    totais.deposito = round2(totais.deposito);
    totais.boleto = round2(totais.boleto);
    totais.total = round2(totais.total);

    // Último fechamento = início da janela do caixa corrente
    const { data: ultimo } = await supabase
      .from('caixa_fechamentos_geral')
      .select('fechado_em')
      .order('fechado_em', { ascending: false })
      .limit(1);
    const desdeISO: string | null = ultimo?.[0]?.fechado_em || null;

    // ------------------------------------------------------------------
    // BLOCO 232 — CONTAS DO DAVID no período (o que realmente importa):
    //   1) todas as linhas BOLETO ainda ABERTAS no ledger (fechamento_id
    //      null — sobrevivem ao fechamento): pendentes E as já PAGAS
    //      (pago_em preenchido pela trigger SQL 167 na baixa).
    //   2) janela: gerado no período = criado_em >= desde;
    //      recebido (baixa) no período = pago_em >= desde (boleto gerado
    //      antes e pago agora conta como recebido NO período atual).
    // ------------------------------------------------------------------
    let boletosTodas: any[] = [];
    const bqCampos = 'id, criado_em, pago_em, valor, cliente, sale_id, detalhe';
    const bqCamposSem = 'id, criado_em, valor, cliente, sale_id, detalhe';
    const bqMonta = (comPago: boolean, comExcluido: boolean) => {
      let bq = supabase
        .from('caixa_pagamentos')
        .select(comPago ? bqCampos : bqCamposSem)
        .is('fechamento_id', null)
        .eq('metodo', 'BOLETO');
      // BLOCO 267: boleto excluído pelo admin NÃO conta.
      if (comExcluido) bq = bq.eq('excluido', false);
      return bq.order('criado_em', { ascending: false }).limit(2000);
    };
    const { data: bqData, error: bqErr } = await bqMonta(pagoEmOkCache !== false, excluidoOkCache !== false);
    if (bqErr && ehErroExcluido(bqErr) && excluidoOkCache !== false) {
      excluidoOkCache = false; // SQL 267 pendente: segue sem o filtro
      const alt = await bqMonta(pagoEmOkCache !== false, false);
      boletosTodas = (alt.data || []).map((r: any) => ({ ...r, pago_em: null }));
    } else if (bqErr && erroColunaFaltando(bqErr) && pagoEmOkCache !== false) {
      pagoEmOkCache = false;
      const alt = await bqMonta(false, excluidoOkCache !== false);
      boletosTodas = (alt.data || []).map((r: any) => ({ ...r, pago_em: null }));
    } else if (!bqErr) {
      boletosTodas = bqData || [];
    }

    const vistaPags = pags.filter((p) => String(p.metodo || '').toUpperCase() !== 'BOLETO');
    const vistaTotal = round2(totais.dinheiro + totais.pix + totais.deposito);

    const gerados = boletosTodas.filter((b) => !desdeISO || String(b.criado_em) >= desdeISO);
    const pagosB = boletosTodas.filter((b) => !!b.pago_em && (!desdeISO || String(b.pago_em) >= desdeISO));
    const pendentesB = boletosTodas.filter((b) => !b.pago_em);
    const soma = (l: any[]) => round2(l.reduce((a, b) => a + Number(b.valor || 0), 0));

    const resumo = {
      desde: desdeISO,
      vista: {
        dinheiro: totais.dinheiro,
        pix: totais.pix,
        deposito: totais.deposito,
        total: vistaTotal,
        qtde: vistaPags.length,
      },
      prazo: {
        geradoNoPeriodo: soma(gerados),
        qtdeGerados: gerados.length,
        recebidoNoPeriodo: soma(pagosB),
        qtdeRecebidos: pagosB.length,
        recebidosLista: pagosB.slice(0, 100).map((b) => ({
          id: String(b.id),
          pagoEm: b.pago_em,
          valor: Number(b.valor || 0),
          cliente: b.cliente || null,
          saleId: b.sale_id || null,
        })),
        pendentes: soma(pendentesB),
        qtdePendentes: pendentesB.length,
      },
      totalGerado: round2(vistaTotal + soma(gerados)),
      // ----------------------------------------------------------------
      // BLOCO 233 — VERDE: o que JÁ ENTROU no caixa do David no período.
      // = à vista (dinheiro + pix + depósito do caixa aberto) + prazo já
      // pago (baixas com pago_em dentro do período — boleto gerado antes
      // e pago agora TAMBÉM entra, "conforme vai entrando vai caindo em
      // recebidos"). É em cima desse número que o dono faz os cálculos.
      // ----------------------------------------------------------------
      recebidoNoCaixa: round2(vistaTotal + soma(pagosB)),
    };

    // ------------------------------------------------------------------
    // BLOCO 232 — REPASSES ao David já registrados (recibos). Tabela nova
    // (SQL 232): se ainda não rodou, devolve lista vazia + flag — a tela
    // continua funcionando e avisa para rodar o SQL.
    // ------------------------------------------------------------------
    let repasses: any[] = [];
    let repassesSqlOk = true;
    try {
      const { data: rp, error: rpErr } = await supabase
        .from('caixa_repasses_david')
        .select('id, recibo_numero, criado_em, valor, forma, observacao, registrado_por_nome')
        .order('criado_em', { ascending: false })
        .limit(30);
      if (rpErr) {
        if (sqlFaltando(rpErr)) repassesSqlOk = false;
        else throw rpErr;
      } else {
        repasses = (rp || []).map((r: any) => ({
          id: String(r.id),
          reciboNumero: Number(r.recibo_numero || 0),
          criadoEm: r.criado_em,
          valor: Number(r.valor || 0),
          forma: String(r.forma || 'DINHEIRO'),
          observacao: r.observacao || null,
          registradoPorNome: r.registrado_por_nome || null,
        }));
      }
    } catch {
      repassesSqlOk = false;
    }

    // Histórico (sem o jsonb pesado). BLOCO 234: janela_inicio + recibo_numero
    // para o RECIBO DE ENTREGA reimprimível do fechamento — se a coluna nova
    // (SQL 234) ainda não existe, retry sem ela (fallback determinístico no id).
    let histRes = await supabase
      .from('caixa_fechamentos_geral')
      .select('id, fechado_em, fechado_por_nome, total_dinheiro, total_pix, total_deposito, total_geral, qtde_pagamentos, observacao, janela_inicio, recibo_numero')
      .order('fechado_em', { ascending: false })
      .limit(60);
    if (histRes.error && erroColunaFaltando(histRes.error)) {
      if (reciboNumOkCache !== false) reciboNumOkCache = false;
      histRes = await supabase
        .from('caixa_fechamentos_geral')
        .select('id, fechado_em, fechado_por_nome, total_dinheiro, total_pix, total_deposito, total_geral, qtde_pagamentos, observacao, janela_inicio')
        .order('fechado_em', { ascending: false })
        .limit(60);
    }
    const { data: hist, error: histErr } = histRes;
    if (histErr && sqlFaltando(histErr)) {
      return NextResponse.json({ ok: false, error: 'Banco desatualizado: rode o SQL do Bloco 118 (fechamento de caixa).' }, { status: 503 });
    }

    return respostaLeve(req, ck, 45_000, {
      ok: true,
      aberto: {
        desde: desdeISO,
        pagamentos: pags.map((p) => ({
          id: p.id,
          criadoEm: p.criado_em,
          origem: p.origem,
          saleId: p.sale_id,
          cliente: p.cliente,
          vendedor: p.vendedor,
          metodo: p.metodo,
          valor: Number(p.valor || 0),
          temComprovante: !!p.comprovante,
          detalhe: p.detalhe,
          usuarioNome: p.usuario_nome,
        })),
        totais,
      },
      // BLOCO 232: contas do David no período + pagamentos (recibos) já feitos
      resumo,
      repasses,
      repassesSqlOk,
      historico: (hist || []).map((f: any) => ({
        id: f.id,
        fechadoEm: f.fechado_em,
        fechadoPorNome: f.fechado_por_nome,
        // BLOCO 234: período do caixa + número do recibo de entrega
        janelaInicio: f.janela_inicio || null,
        reciboNumero: f.recibo_numero ? Number(f.recibo_numero) : null,
        totais: {
          dinheiro: Number(f.total_dinheiro || 0),
          pix: Number(f.total_pix || 0),
          deposito: Number(f.total_deposito || 0),
          total: Number(f.total_geral || 0),
        },
        qtdePagamentos: Number(f.qtde_pagamentos || 0),
        observacao: f.observacao,
      })),
    });
  } catch (e: any) {
    console.error('[api/caixa][GET] erro:', e?.message);
    return NextResponse.json({ ok: false, error: 'Erro ao carregar o caixa.' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  if (!isServerSupabaseConfigured()) {
    const bridged = await devBridge(req);
    if (bridged) return bridged;
    return NextResponse.json({ ok: false, error: 'Servidor nao configurado.' }, { status: 503 });
  }
  const session = sessionFromRequest(req);
  if (!session) return NextResponse.json({ ok: false, error: 'Sessao expirada. Entre novamente.' }, { status: 401 });
  if (!['ADMIN', 'SECRETARIO', 'VENDEDOR'].includes(session.perfil)) {
    return NextResponse.json({ ok: false, error: 'Acesso restrito.' }, { status: 403 });
  }

  const supabase = getServiceClient();
  try {
    const body = await req.json();
    const acao = String(body.acao || '').toUpperCase();
    // BLOCO 248: qualquer mutação (REGISTRAR/EXCLUIR/REPASSE/FECHAR) derruba
    // o cache leve — a próxima leitura do polling traz o estado novo na hora.
    invalidarCacheLeve('cx|');

    // ---------------- REGISTRAR (ledger) ----------------
    if (acao === 'REGISTRAR') {
      const metodo = String(body.metodo || '').toUpperCase() as CaixaMetodo;
      if (!['DINHEIRO', 'PIX', 'DEPOSITO', 'BOLETO'].includes(metodo)) {
        return NextResponse.json({ ok: false, error: 'Metodo invalido (DINHEIRO/PIX/DEPOSITO/BOLETO).' }, { status: 400 });
      }
      const valor = Number(body.valor || 0);
      if (!(valor > 0)) {
        return NextResponse.json({ ok: false, error: 'Valor invalido.' }, { status: 400 });
      }
      const origem = String(body.origem || 'AJUSTE').toUpperCase() as CaixaOrigem;
      // BLOCO 118.3 (regra do dono): a prazo NÃO entra no caixa — contas a
      // receber (boletos/pix do portal/recebimentos manuais) ficam nas telas
      // próprias. Só VENDA/ENTREGA (à vista) e AJUSTE (manual do admin).
      if (!['VENDA', 'ENTREGA', 'AJUSTE'].includes(origem)) {
        return NextResponse.json({ ok: false, error: 'Origem invalida: a prazo (recebimento/portal) NAO entra no caixa.' }, { status: 400 });
      }
      // BLOCO 118.3: VENDA/ENTREGA só do DAVID (Rota 5) — os demais vendedores
      // ganham comissão e não têm caixa. Defesa server-side (protege de front
      // antigo em cache).
      const vendNome118 = String(body.vendedor || '').trim();
      if (origem !== 'AJUSTE' && vendNome118 && !isDavidNome(vendNome118)) {
        return NextResponse.json({ ok: false, error: 'Caixa e exclusivo do vendedor David (Rota 5).' }, { status: 403 });
      }
      const comprovante =
        typeof body.comprovante === 'string' && body.comprovante.startsWith('data:image') && body.comprovante.length > 3_500_000
          ? null
          : typeof body.comprovante === 'string'
            ? body.comprovante
            : null;

      // Nome de quem registrou (só tem o id na sessão)
      let usuarioNome: string | null = null;
      if (session.sub && !/^(ADMIN|ENTREGADOR|SECRETARIO)$/.test(session.sub)) {
        const { data: u } = await supabase.from('app_users').select('nome').eq('id', session.sub).limit(1).maybeSingle();
        usuarioNome = (u as any)?.nome || null;
      }

      const r = await registrarPagamentoCaixa(supabase, {
        origem,
        metodo,
        valor,
        saleId: body.saleId ? String(body.saleId) : null,
        cliente: body.cliente ? String(body.cliente) : null,
        vendedor: body.vendedor ? String(body.vendedor) : null,
        comprovante,
        detalhe: body.detalhe ? String(body.detalhe) : null,
        usuarioId: session.sub,
        usuarioNome,
      });
      if (!r.ok) {
        if (sqlFaltando({ message: r.erro })) {
          return NextResponse.json({ ok: false, error: 'Banco desatualizado: rode o SQL do Bloco 118 (fechamento de caixa).' }, { status: 503 });
        }
        return NextResponse.json({ ok: false, error: 'Nao foi possivel registrar no caixa.' }, { status: 500 });
      }
      return NextResponse.json({ ok: true, id: r.id });
    }

    // ---------------- EXCLUIR (correção do ledger) — BLOCO 124 ----------------
    // ADMIN ou SECRETARIO (mesmo guard das mutações de fila do 114/123). Apaga
    // SOMENTE a linha do caixa aberto: venda, itens, comissão etc. ficam.
    if (acao === 'EXCLUIR') {
      if (!isAdminSession(req) && session.perfil !== 'SECRETARIO') {
        return NextResponse.json({ ok: false, error: 'Somente admin/secretario excluem registro do caixa.' }, { status: 403 });
      }
      const idExcluir = String(body.id || '').trim();
      // Postgres: eq em coluna uuid com texto invalido estoura 22P02 -> valida
      // o formato ANTES da query (id lixo vira 400 limpo, nao 500).
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(idExcluir)) {
        return NextResponse.json({ ok: false, error: 'Registro invalido.' }, { status: 400 });
      }
      const { data: rowEx, error: rowExErr } = await supabase
        .from('caixa_pagamentos')
        .select('id, origem, metodo, valor, cliente, sale_id, fechamento_id')
        .eq('id', idExcluir)
        .limit(1)
        .maybeSingle();
      if (rowExErr && sqlFaltando(rowExErr)) {
        return NextResponse.json({ ok: false, error: 'Banco desatualizado: rode o SQL do Bloco 118 (fechamento de caixa).' }, { status: 503 });
      }
      if (rowExErr) throw rowExErr;
      if (!rowEx) {
        return NextResponse.json({ ok: false, error: 'Registro nao encontrado no caixa.' }, { status: 404 });
      }
      if (rowEx.fechamento_id) {
        return NextResponse.json({ ok: false, error: 'Esse registro já está em um caixa FECHADO — histórico imutável.' }, { status: 409 });
      }
      // BLOCO 267 — exclusão LÓGICA (o bug: apagava e o valor VOLtava, porque
      // as triggers 165/252 e o backfill recriavam o pagamento na próxima
      // leitura). Marca excluido=true (+ quem/quando) em vez de apagar: a
      // chave sale_id+metodo+valor segue no ledger, NADA recria o lançamento
      // e os totais filtram excluido=false — o valor DESCONTA do caixa de vez.
      let nomeQuem: string | null = null;
      if (session.sub && !/^ADMIN$/.test(session.sub)) {
        const { data: uu } = await supabase.from('app_users').select('nome').eq('id', session.sub).limit(1).maybeSingle();
        nomeQuem = (uu as any)?.nome || null;
      }
      const updEx = await supabase
        .from('caixa_pagamentos')
        .update({
          excluido: true,
          excluido_em: new Date().toISOString(),
          excluido_por: nomeQuem || session.sub || 'admin',
        })
        .eq('id', idExcluir)
        .is('fechamento_id', null);
      if (updEx.error && ehErroExcluido(updEx.error)) {
        return NextResponse.json({ ok: false, error: 'Banco desatualizado: rode o SQL do Bloco 267 no Supabase (arquivo /bloco267-caixa-excluir-desconta.sql) e tente de novo — sem ele, excluir não desconta.' }, { status: 503 });
      }
      if (updEx.error) throw updEx.error;
      return NextResponse.json({
        ok: true,
        excluido: {
          id: rowEx.id,
          origem: rowEx.origem,
          metodo: rowEx.metodo,
          valor: Number(rowEx.valor || 0),
          cliente: rowEx.cliente,
          saleId: rowEx.sale_id,
        },
      });
    }

    // ---------------- REPASSE (pagamento do dono ao David) — BLOCO 232 -------
    // ADMIN digita o VALOR que vai pagar ao David e a tela gera o RECIBO
    // numerado (caixa_repasses_david, SQL 232). NÃO é caixa: não entra em
    // caixa_pagamentos e não interfere no fechamento — é o dinheiro que o
    // dono PAGA ao vendedor por cima das contas do caixa dele.
    if (acao === 'REPASSE') {
      if (!isAdminSession(req)) {
        return NextResponse.json({ ok: false, error: 'Somente o admin registra pagamento ao David.' }, { status: 403 });
      }
      const valorRep = round2(Number(body.valor || 0));
      if (!(valorRep > 0)) {
        return NextResponse.json({ ok: false, error: 'Valor do pagamento invalido.' }, { status: 400 });
      }
      const formaRep = String(body.forma || 'DINHEIRO').toUpperCase();
      if (!['DINHEIRO', 'PIX'].includes(formaRep)) {
        return NextResponse.json({ ok: false, error: 'Forma invalida (DINHEIRO/PIX).' }, { status: 400 });
      }

      // Nome do admin que registra (mesma lógica do FECHAR)
      let nomeAdminRep: string | null = null;
      if (session.sub && !/^ADMIN$/.test(session.sub)) {
        const { data: u } = await supabase.from('app_users').select('nome').eq('id', session.sub).limit(1).maybeSingle();
        nomeAdminRep = (u as any)?.nome || null;
      }

      const { data: rep, error: repErr } = await supabase
        .from('caixa_repasses_david')
        .insert({
          valor: valorRep,
          forma: formaRep,
          observacao: String(body.observacao || '').slice(0, 300) || null,
          registrado_por_id: session.sub,
          registrado_por_nome: nomeAdminRep,
        })
        .select('id, recibo_numero, criado_em, valor, forma, observacao, registrado_por_nome')
        .single();
      if (repErr && sqlFaltando(repErr)) {
        return NextResponse.json({ ok: false, error: 'Banco desatualizado: rode o SQL do Bloco 232 (pagamentos ao David).' }, { status: 503 });
      }
      if (repErr) throw repErr;

      return NextResponse.json({
        ok: true,
        repasse: {
          id: String(rep.id),
          reciboNumero: Number(rep.recibo_numero || 0),
          criadoEm: rep.criado_em,
          valor: Number(rep.valor || 0),
          forma: String(rep.forma || 'DINHEIRO'),
          observacao: rep.observacao || null,
          registradoPorNome: rep.registrado_por_nome || null,
        },
      });
    }

    // ---------------- FECHAR (snapshot) — ADMIN ----------------
    // BLOCO 167 (regra do dono): "quando fechar caixa zera e começa tudo
    // denovo. As vendas a prazo só zera quando o pagamento a prazo ocorrer."
    // Fecha SOMENTE o À VISTA (dinheiro/pix/depósito) — os BOLETOS PENDENTES
    // continuam no caixa aberto (só saem com pago_em — trigger SQL 167).
    if (acao === 'FECHAR') {
      if (!isAdminSession(req)) {
        return NextResponse.json({ ok: false, error: 'Somente o admin fecha o caixa.' }, { status: 403 });
      }

      // Leitura com o MESMO filtro do GET (boleto pendente não entra no
      // fechamento; boleto pago não aparece mais na conferência).
      // BLOCO 217: limite 5000 — snapshot precisa bater com o update global.
      let { data: rows, error: rowsErr } = await openLedgerQuery(
        supabase,
        'id, criado_em, origem, sale_id, cliente, vendedor, metodo, valor, detalhe, usuario_nome',
        5000
      );
      if (rowsErr && erroColunaFaltando(rowsErr) && pagoEmOkCache !== false) {
        pagoEmOkCache = false;
        ({ data: rows, error: rowsErr } = await openLedgerQuery(
          supabase,
          'id, criado_em, origem, sale_id, cliente, vendedor, metodo, valor, detalhe, usuario_nome',
          5000
        ));
      } else if (!rowsErr && pagoEmOkCache === null) {
        pagoEmOkCache = true;
      }
      if (rowsErr && sqlFaltando(rowsErr)) {
        return NextResponse.json({ ok: false, error: 'Banco desatualizado: rode o SQL do Bloco 118 (fechamento de caixa).' }, { status: 503 });
      }
      if (rowsErr) throw rowsErr;

      // TRAVA = só o à vista (dinheiro/pix/depósito). Boletos pendentes ficam.
      const trava = ((rows || []) as any[]).filter(
        (p) => String(p.metodo || '').toUpperCase() !== 'BOLETO'
      );
      const totais = { dinheiro: 0, pix: 0, deposito: 0, boleto: 0, total: 0 };
      for (const p of trava) {
        const v = Number(p.valor || 0);
        const m = String(p.metodo || '').toUpperCase();
        if (m === 'DINHEIRO') totais.dinheiro += v;
        else if (m === 'PIX') totais.pix += v;
        else if (m === 'DEPOSITO') totais.deposito += v;
        else if (m === 'BOLETO') totais.boleto += v; // não ocorre (trava sem boleto)
        totais.total += v;
      }
      totais.dinheiro = round2(totais.dinheiro);
      totais.pix = round2(totais.pix);
      totais.deposito = round2(totais.deposito);
      totais.boleto = round2(totais.boleto);
      // BLOCO 167: total_geral = DINHEIRO QUE ENTROU (à vista). Boletos
      // pendentes NÃO são dinheiro no caixa — continuam abertos até o
      // pagamento; o recebido via boleto cai na conta da empresa.
      totais.total = round2(totais.dinheiro + totais.pix + totais.deposito + totais.boleto);

      // Nome do admin que fecha
      let nomeAdmin: string | null = null;
      if (session.sub && !/^ADMIN$/.test(session.sub)) {
        const { data: u } = await supabase.from('app_users').select('nome').eq('id', session.sub).limit(1).maybeSingle();
        nomeAdmin = (u as any)?.nome || null;
      }

      const observacao = String(body.observacao || '').slice(0, 300) || null;
      const janelaInicio = trava.length > 0 ? trava[0].criado_em : null;

      // BLOCO 234: o RECIBO DE ENTREGA é gerado pelo front com os dados do
      // fechamento — precisa do recibo_numero (SQL 234). Probe uma única vez
      // por instância; sem a coluna, o fechamento funciona igual (recibo com
      // número derivado do id). O probe é ANTES do insert (insert é uma vez só).
      if (reciboNumOkCache === null) {
        const probe = await supabase.from('caixa_fechamentos_geral').select('recibo_numero').limit(1);
        reciboNumOkCache = !probe.error;
      }
      const fSel = reciboNumOkCache
        ? 'id, fechado_em, total_geral, recibo_numero, janela_inicio, total_dinheiro, total_pix, total_deposito, qtde_pagamentos'
        : 'id, fechado_em, total_geral';

      const { data: fech, error: fErr } = await supabase
        .from('caixa_fechamentos_geral')
        .insert({
          janela_inicio: janelaInicio,
          fechado_por_id: session.sub,
          fechado_por_nome: nomeAdmin,
          total_dinheiro: totais.dinheiro,
          total_pix: totais.pix,
          total_deposito: totais.deposito,
          total_geral: totais.total,
          qtde_pagamentos: trava.length,
          observacao,
          // Snapshot de rastreio — SOMENTE os pagamentos À VISTA travados (167).
          pagamentos: trava.map((p) => ({
            pid: p.id,
            criado_em: p.criado_em,
            origem: p.origem,
            sale_id: p.sale_id,
            cliente: p.cliente,
            vendedor: p.vendedor,
            metodo: p.metodo,
            valor: Number(p.valor || 0),
            detalhe: p.detalhe,
            usuario_nome: p.usuario_nome,
          })),
        })
        .select(fSel)
        .single();
      if (fErr && sqlFaltando(fErr)) {
        return NextResponse.json({ ok: false, error: 'Banco desatualizado: rode o SQL do Bloco 118 (fechamento de caixa).' }, { status: 503 });
      }
      if (fErr) throw fErr;

      // Prende SOMENTE os pagamentos À VISTA (167): os boletos pendentes
      // continuam com fechamento_id null — sobrevivem ao fechamento até o
      // pagamento a prazo ocorrer.
      // BLOCO 267: excluídos (excluido=true) NÃO são presos — já saíram do
      // caixa e PRECISAM continuar com fechamento_id null, senão as triggers
      // (165: só enxerga linhas abertas) recriariam o lançamento na próxima
      // atualização da venda.
      const prender = async (comExcluido: boolean) => {
        let q = supabase
          .from('caixa_pagamentos')
          .update({ fechamento_id: fech.id })
          .is('fechamento_id', null)
          .neq('metodo', 'BOLETO');
        if (comExcluido) q = q.eq('excluido', false);
        return await q;
      };
      let preRes: any = await prender(excluidoOkCache !== false);
      let upErr: any = preRes.error;
      if (upErr && ehErroExcluido(upErr) && excluidoOkCache !== false) {
        excluidoOkCache = false; // SQL 267 pendente: prende sem o filtro
        preRes = await prender(false);
        upErr = preRes.error;
      }
      if (upErr) throw upErr;

      // Boletos pendentes que ficaram abertos (aviso na resposta/UI).
      // Resiliente: se pago_em ainda não existe (SQL 167 pendente), conta todos.
      // BLOCO 267: boleto excluído (excluido=true) NÃO conta como pendente.
      let pendentesRows: any[] = [];
      const pendMonta = (comPago: boolean, comExcluido: boolean) => {
        let bq = supabase
          .from('caixa_pagamentos')
          .select('valor')
          .is('fechamento_id', null)
          .eq('metodo', 'BOLETO');
        if (comPago) bq = bq.is('pago_em', null);
        if (comExcluido) bq = bq.eq('excluido', false);
        return bq;
      };
      const bqRes = await pendMonta(pagoEmOkCache !== false, excluidoOkCache !== false);
      if (bqRes.error && ehErroExcluido(bqRes.error) && excluidoOkCache !== false) {
        excluidoOkCache = false; // SQL 267 pendente: segue sem o filtro
        const alt = await pendMonta(pagoEmOkCache !== false, false);
        pendentesRows = alt.data || [];
      } else if (bqRes.error && erroColunaFaltando(bqRes.error) && pagoEmOkCache !== false) {
        pagoEmOkCache = false;
        const alt = await pendMonta(false, excluidoOkCache !== false);
        pendentesRows = alt.data || [];
      } else if (!bqRes.error) {
        pendentesRows = bqRes.data || [];
      }
      const boletosPendentes = {
        qtde: pendentesRows.length,
        valor: round2(pendentesRows.reduce((a, b) => a + Number(b.valor || 0), 0)),
      };

      return NextResponse.json({
        ok: true,
        fechamento: {
          id: fech.id,
          fechadoEm: fech.fechado_em,
          totalGeral: Number(fech.total_geral || 0),
          qtde: trava.length,
          // --------------------------------------------------------------
          // BLOCO 234 — dados do RECIBO DE ENTREGA do caixa: comprova que
          // o David ENTREGOU o dinheiro à vista e os contadores zeraram.
          // --------------------------------------------------------------
          reciboNumero: (fech as any).recibo_numero ? Number((fech as any).recibo_numero) : null,
          janelaInicio: (fech as any).janela_inicio || janelaInicio || null,
          dinheiro: totais.dinheiro,
          pix: totais.pix,
          deposito: totais.deposito,
          total: totais.total,
          fechadoPorNome: nomeAdmin,
        },
        boletosPendentes,
      });
    }

    return NextResponse.json({ ok: false, error: 'Acao desconhecida.' }, { status: 400 });
  } catch (e: any) {
    console.error('[api/caixa][POST] erro:', e?.message);
    return NextResponse.json({ ok: false, error: 'Erro no caixa. Tente novamente.' }, { status: 500 });
  }
}
