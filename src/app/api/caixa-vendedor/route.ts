import { NextRequest, NextResponse } from 'next/server';
import { getServiceClient, isServerSupabaseConfigured, devBridge } from '@/lib/serverSupabase';
import { sessionFromRequest, isAdminSession } from '@/lib/session';
// BLOCO 248: cache leve + Cache-Control max-age (BLOCO 249) para o polling não queimar o plano free
import { chaveCache, lerCacheLeve, respostaDoCacheLeve, respostaLeve, invalidarCacheLeve } from '@/lib/httpLeve';

/**
 * BLOCO 252 — CAIXA POR VENDEDOR: EXCLUSIVO PRONTA ENTREGA (regra reforçada
 * pelo dono, 30/11/2026):
 *   "o caixa do vendedor deve ser EXCLUSIVO de vendas a pronta entrega!
 *    tela caixa do vendedor apenas pronta entrega! venda a vista recebidas
 *    na hora da venda, dinheiro e pix!"
 *
 * REGRAS 252 (reforçam o 251):
 *   - EXCLUSIVO PRONTA ENTREGA: sales.tipo_venda DEVE ser 'PRONTA' — não é
 *     "<> PRE_VENDA"; PRE_VENDA e QUALQUER outro valor NÃO entra. Vazio/
 *     legado conta como PRONTA (venda direta de antes da coluna existir).
 *   - SÓ À VISTA RECEBIDO NA HORA: metodo DINHEIRO ou PIX com status PAGO.
 *     DEPOSITO SAI do caixa por vendedor (não é recebido na hora da venda).
 *   - VENDA A PRAZO (boleto) NÃO entra — nem pendente, nem recebida.
 *   - À vista da PRÉ-VENDA NÃO entra (fecha caixa na pré-venda).
 *   - FECHAR é exclusivo do ADMIN: snapshot em caixa_fechamentos_vendedor com
 *     RECIBO DE ENTREGA numerado, trava o à vista do vendedor e ZERA o
 *     período (novo período começa vazio).
 *   - RECIBO INDIVIDUAL de cada recebimento: recibo_numero do ledger (SQL 252),
 *     clicável na lista — reimpressão é sempre a MESMA via.
 *
 * Fonte dos dados:
 *   - TRIGGER SQL trg_caixa_vendedor_sales v3 (SQL 252) grava o dinheiro/PIX
 *     PAGO de PRONTA ENTREGA de TODOS os vendedores (idempotente por
 *     sale_id+metodo+valor — coexiste com a trigger do Deivid/244).
 *   - BACKFILL idempotente de 90 dias no GET e no FECHAR — rede de segurança
 *     caso a trigger não tenha rodado (a lição do caixa do Deivid: sem SQL
 *     rodado, a tela mostrava R$ 0 pra sempre).
 *   - POST mantém só FECHAR e EXCLUIR (correção do ledger pelo admin) —
 *     lançamento manual e repasse saíram junto com a tela simples (251).
 *
 * SQL pendente (252): banner amigável apontando /bloco252-caixa-vendedor.sql.
 */

const round2 = (v: number) => Math.round(v * 100) / 100;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DIAS_BACKFILL = 90;

// BLOCO 270 (regra do dono): "o caixa dos vendedores deve ser o mesmo para
// todos — mostra as vendas à vista no dinheiro e pix, e as vendas a prazo
// entram automático com o boleto sendo pago ou o cheque sendo descontado".
// As entradas de a prazo liquidado chegam como linhas origem='A_PRAZO' no
// mesmo ledger (trigger SQL 271: boleto pago no banco, cheque descontado,
// recebimento registrado) — o caixa continua sendo um só, com o método
// identificando o tipo de cada entrada.
const METODOS_CAIXA = ['DINHEIRO', 'PIX', 'BOLETO', 'CHEQUE', 'A_PRAZO'];
const ehPrazo = (m: string) => ['BOLETO', 'CHEQUE', 'A_PRAZO'].includes(String(m || '').toUpperCase());

// Colunas novas do BLOCO 246/251/252 podem ainda não existir (SQL pendente) — o
// mesmo padrão do /api/caixa: cache por instância + fallback automático no 42703.
let reciboIndOkCache: boolean | null = null;
let vendedorIdOkCache: boolean | null = null;
// BLOCO 267 — EXCLUSÃO LÓGICA (bug do "diz que excluiu mas não desconta"):
// apagar a linha NÃO resolve — o backfill (GET/FECHAR) e as triggers SQL
// (252/165) recriam o pagamento, porque a venda continua DINHEIRO/PIX PAGO
// PRONTA em sales. Agora EXCLUIR marca excluido=true (+ quem/quando) e a
// linha CONTINUA no ledger: a chave sale_id+metodo+valor segue existindo,
// nada recria — e os totais filtram excluido=false. O valor DESCONTA de vez.
let excluidoOkCache: boolean | null = null;
function filtroExcluido(q: any): any {
  return excluidoOkCache === false ? q : q.eq('excluido', false);
}
function ehErroExcluido(e: any): boolean {
  return /excluido/i.test(String(e?.message || '') + String(e?.details || ''));
}

function erroColunaFaltando(e: any): boolean {
  const code = String(e?.code || e?.details?.code || '');
  return code === '42703' || /pago_em|recibo_numero|vendedor_id|does not exist|schema cache/i.test(String(e?.message || ''));
}

function sqlFaltando(e: any): boolean {
  const msg = String(e?.message || '');
  const code = String(e?.code || '');
  return code === '42P01' || code === 'PGRST205' || /caixa_pagamentos|caixa_fechamentos_vendedor|does not exist|schema cache/i.test(msg);
}

/** Filtro do vendedor: casamento por ID OU nome (à prova de renome).
 *  BLOCO 262: trim (cadastro pode ter 'Selmo ' com espaço final — o espaço
 *  já quebrou o or= do PostgREST em produção) e vírgula fora (quebra or=). */
function filtroVendedor(vid: string, nome: string): string {
  const nomeEsc = String(nome || '').trim().replace(/['"\\(),]/g, '');
  return `vendedor_id.eq.${vid},vendedor.eq.${nomeEsc}`;
}

/** Seleciona o vendedor alvo: ADMIN/SECRETARIO pela query, VENDEDOR o próprio. */
async function resolverVendedorAlvo(
  supabase: any,
  perfil: string,
  sub: string,
  vendedorIdQuery: string | null
): Promise<{ ok: true; id: string; nome: string; rota?: string | null } | { ok: false; erro: string; status: number }> {
  if (perfil === 'VENDEDOR') {
    const { data: u, error } = await supabase
      .from('app_users')
      .select('id, nome, rota')
      .eq('id', sub)
      .limit(1)
      .maybeSingle();
    if (error) return { ok: false, erro: 'Erro ao carregar o vendedor.', status: 500 };
    if (!u) return { ok: false, erro: 'Vendedor nao encontrado.', status: 404 };
    return { ok: true, id: String(u.id), nome: String(u.nome || ''), rota: u.rota || null };
  }
  const alvo = String(vendedorIdQuery || '').trim();
  if (!UUID_RE.test(alvo)) {
    return { ok: false, erro: 'Escolha um vendedor para ver o caixa.', status: 400 };
  }
  const { data: u, error } = await supabase
    .from('app_users')
    .select('id, nome, rota')
    .eq('id', alvo)
    .limit(1)
    .maybeSingle();
  if (error) return { ok: false, erro: 'Erro ao carregar o vendedor.', status: 500 };
  if (!u) return { ok: false, erro: 'Vendedor nao encontrado.', status: 404 };
  return { ok: true, id: String(u.id), nome: String(u.nome || ''), rota: u.rota || null };
}

async function carregarVendedores(supabase: any): Promise<any[]> {
  const { data: vs } = await supabase
    .from('app_users')
    .select('id, nome, rota')
    .eq('perfil', 'VENDEDOR')
    .eq('ativo', true)
    .order('nome', { ascending: true });
  return (vs || []).map((v: any) => ({ id: String(v.id), nome: String(v.nome || ''), rota: v.rota || null }));
}

// ---------------------------------------------------------------------------
// BACKFILL idempotente (REGRAS 252 + BLOCO 261): garante que TODO dinheiro/PIX
// PAGO de PRONTA ENTREGA (tipo_venda = 'PRONTA') dos últimos 90 dias do
// vendedor esteja no ledger. Sem a prazo, sem pré-venda, sem depósito.
// BLOCO 261 ("o metodo que a venda NASCEU é o que conta"): venda que NASCEU
// A PRAZO e foi paga depois em dinheiro/pix NÃO é caixa — o receiveAccount
// troca o metodo na baixa (A_PRAZO -> DINHEIRO/PIX), por isso excluímos as
// vendas com marcador de baixa: baixa_origem (webhook/cron/manual/parcela),
// boleto Inter gerado (inter_boleto_seu_numero) ou parcelas em sales_boletos.
// Regra de duplicidade idêntica à trigger (sale_id + metodo + valor).
// ---------------------------------------------------------------------------
async function backfillVendedor(supabase: any, vid: string, nome: string): Promise<void> {
  try {
    const desde90 = new Date(Date.now() - DIAS_BACKFILL * 24 * 3600 * 1000).toISOString();

    const { data: sales, error: sErr } = await supabase
      .from('sales')
      .select('id, data_venda, client_id, valor_total, valor_pago, metodo_pagamento, status_pagamento, tipo_venda, baixa_origem, inter_boleto_seu_numero')
      .eq('vendedor_id', vid)
      .gte('data_venda', desde90)
      .order('data_venda', { ascending: false })
      .limit(400);
    if (sErr || !sales || sales.length === 0) return;

    // BLOCO 252: EXCLUSIVO PRONTA ENTREGA — tipo_venda DEVE ser 'PRONTA'
    // (vazio/legado = PRONTA); e só DINHEIRO/PIX PAGO (recebido na hora).
    // BLOCO 261: venda que nasceu A PRAZO (baixa_origem/boleto/parcela) sai.
    const util = (sales as any[]).filter((s) => {
      const m = String(s.metodo_pagamento || '').toUpperCase();
      const st = String(s.status_pagamento || '').toUpperCase();
      const tv = String(s.tipo_venda || 'PRONTA').toUpperCase();
      if (tv !== 'PRONTA') return false;
      if (!['DINHEIRO', 'PIX'].includes(m) || st !== 'PAGO') return false;
      // BLOCO 261 — marcadores de "nasceu a prazo" (boleto pago depois):
      if (String(s.baixa_origem || '').trim() !== '') return false;
      if (s.inter_boleto_seu_numero != null && String(s.inter_boleto_seu_numero) !== '') return false;
      return true;
    });
    if (util.length === 0) return;

    // BLOCO 261: boleto duplo — a venda mãe pode não ter marcadores; a
    // presença de PARCELAS em sales_boletos prova que ela nasceu a prazo.
    const idsUtil = util.map((s) => String(s.id));
    const comParcela = new Set<string>();
    try {
      const { data: boletosMae } = await supabase
        .from('sales_boletos')
        .select('sale_id')
        .in('sale_id', idsUtil)
        .limit(1000);
      for (const b of boletosMae || []) comParcela.add(String(b.sale_id));
    } catch { /* tabela ausente (SQL 199 pendente): segue sem o filtro */ }
    const utilSemParcela = util.filter((s) => !comParcela.has(String(s.id)));
    if (utilSemParcela.length === 0) return;

    // O que JÁ está no ledger do vendedor (janela igual) — idempotência
    const { data: jaNoLedger } = await supabase
      .from('caixa_pagamentos')
      .select('sale_id, metodo, valor')
      .or(filtroVendedor(vid, nome))
      .gte('criado_em', desde90)
      .limit(2000);
    const chaves = new Set<string>(
      (jaNoLedger || []).map((l: any) => `${l.sale_id}|${String(l.metodo || '').toUpperCase()}|${Number(l.valor || 0).toFixed(2)}`)
    );

    // Nomes dos clientes (1 query só)
    const clientIds = Array.from(new Set(utilSemParcela.map((s) => String(s.client_id || '')).filter(Boolean)));
    const nomes = new Map<string, string>();
    if (clientIds.length > 0) {
      const { data: cl } = await supabase
        .from('clients')
        .select('id, nome_fantasia')
        .in('id', clientIds);
      for (const c of cl || []) nomes.set(String(c.id), String(c.nome_fantasia || ''));
    }

    const faltantes = utilSemParcela
      .map((s) => {
        const metodo = String(s.metodo_pagamento || '').toUpperCase();
        const valor = round2(Number(Number(s.valor_pago) !== 0 ? s.valor_pago : s.valor_total || 0));
        return { s, metodo, valor };
      })
      // duplicidade idêntica à trigger (sale_id|metodo|valor):
      .filter(({ s, metodo, valor }) => valor > 0 && !chaves.has(`${s.id}|${metodo}|${valor.toFixed(2)}`))
      .map(({ s, metodo, valor }) => ({
        criado_em: s.data_venda,
        origem: 'VENDA',
        metodo,
        valor,
        sale_id: String(s.id),
        cliente: nomes.get(String(s.client_id || '')) || null,
        vendedor: nome,
        vendedor_id: vid,
        detalhe: `Venda a vista de ${metodo.toLowerCase()} recebida na hora, na pronta entrega (backfill 252/261)`,
        usuario_nome: 'BACKFILL bloco 252/261',
      }));
    if (faltantes.length > 0) {
      await supabase.from('caixa_pagamentos').insert(faltantes);
    }
  } catch {
    // best-effort: nunca quebra o GET/FECHAR por causa do backfill
  }
}

// ---------------------------------------------------------------------------
// BLOCO 270 — BACKFILL DO A PRAZO LIQUIDADO (regra do dono: vendas a prazo
// entram no caixa do vendedor automaticamente quando o boleto é pago ou o
// cheque é descontado). O trigger SQL 271 grava a partir do deploy; este
// backfill cobre o histórico dos últimos 90 dias: vendas A_PRAZO com
// valor_pago > 0 que ainda NÃO têm linha origem 'A_PRAZO' no ledger.
// Idempotente: por venda inteira (tem linha A_PRAZO => pula).
// ---------------------------------------------------------------------------
async function backfillPrazoVendedor(supabase: any, vid: string, nome: string): Promise<void> {
  try {
    const desde90 = new Date(Date.now() - DIAS_BACKFILL * 24 * 3600 * 1000).toISOString();
    const pega = (comBaixaEm: boolean) => supabase
      .from('sales')
      .select(`id, data_venda, client_id, valor_total, valor_pago, metodo_pagamento, status_pagamento, baixa_origem, detalhe_pagamento${comBaixaEm ? ', baixa_em' : ''}`)
      .eq('vendedor_id', vid)
      .eq('metodo_pagamento', 'A_PRAZO')
      .gte('data_venda', desde90)
      .order('data_venda', { ascending: false })
      .limit(400);
    let resS = await pega(true);
    if (resS.error && /baixa_em/i.test(String(resS.error.message || ''))) resS = await pega(false);
    if (resS.error) return;
    const sales = (resS.data || []) as any[];
    // Só venda que recebeu dinheiro de verdade (parcial ou quitada)
    const util = sales.filter((s) => Number(s.valor_pago || 0) > 0.005);
    if (util.length === 0) return;

    // Venda que já tem linha A_PRAZO no ledger (do trigger ou de rodada
    // anterior do backfill) fica fora — nada duplica
    const ids = util.map((s) => String(s.id));
    const { data: jaTem } = await supabase
      .from('caixa_pagamentos')
      .select('sale_id')
      .eq('origem', 'A_PRAZO')
      .in('sale_id', ids)
      .limit(2000);
    const temLinha = new Set((jaTem || []).map((l: any) => String(l.sale_id)));
    const faltantes = util.filter((s) => !temLinha.has(String(s.id)));
    if (faltantes.length === 0) return;

    const clientIds = [...new Set(faltantes.map((s) => String(s.client_id || '')).filter(Boolean))];
    const nomes = new Map<string, string>();
    if (clientIds.length > 0) {
      const { data: cl } = await supabase.from('clients').select('id, nome_fantasia').in('id', clientIds);
      for (const c of cl || []) nomes.set(String(c.id), String(c.nome_fantasia || ''));
    }

    const linhas = faltantes.map((s) => {
      const origemBaixa = String(s.baixa_origem || '').toUpperCase();
      const det = String(s.detalhe_pagamento || '').toUpperCase();
      const sufixo = det.split('|').pop() || '';
      let metodo = 'A_PRAZO';
      if (['WEBHOOK_INTER', 'CRON_INTER'].includes(origemBaixa) || sufixo.includes('RECEBIDO (INTER)') || sufixo.includes('BAIXA AUTOMATICA') || sufixo.includes('(BOLETO)')) metodo = 'BOLETO';
      else if (sufixo.includes('CHEQUE')) metodo = 'CHEQUE';
      const detalheTxt = metodo === 'BOLETO'
        ? 'Venda a prazo liquidada — boleto pago no banco (backfill 270)'
        : metodo === 'CHEQUE'
          ? 'Venda a prazo liquidada — cheque descontado (backfill 270)'
          : 'Venda a prazo liquidada — recebimento registrado (backfill 270)';
      return {
        criado_em: (s as any).baixa_em || s.data_venda,
        origem: 'A_PRAZO',
        metodo,
        valor: round2(Number(s.valor_pago || 0)),
        sale_id: String(s.id),
        cliente: nomes.get(String(s.client_id || '')) || null,
        vendedor: nome,
        vendedor_id: vid,
        detalhe: detalheTxt,
        usuario_nome: 'BACKFILL bloco 270',
        pago_em: (s as any).baixa_em || s.data_venda,
      };
    });
    await supabase.from('caixa_pagamentos').insert(linhas);
  } catch {
    // best-effort: nunca quebra o GET/FECHAR por causa do backfill
  }
}

// ---------------------------------------------------------------------------
// VISÃO LISTA (?visao=lista, gestor): totais ABERTOS por vendedor em 1 query
// leve no ledger — alimenta os cards do filtro de vendedores.
// BLOCO 270: cards mostram À VISTA + A PRAZO LIQUIDADO (mesmo caixa para
// todos — boleto pago/cheque descontado entram automaticamente).
// ---------------------------------------------------------------------------
async function visaoLista(supabase: any): Promise<any> {
  const vendedores = await carregarVendedores(supabase);

  // BLOCO 267: excluídos (excluido=true) NÃO contam no card do vendedor.
  const q = (porId: boolean, comExcluido: boolean) => {
    let x = supabase
      .from('caixa_pagamentos')
      .select(porId ? 'vendedor_id, vendedor, metodo, valor' : 'vendedor, metodo, valor')
      .is('fechamento_id', null)
      .in('metodo', METODOS_CAIXA);
    if (comExcluido) x = x.eq('excluido', false);
    return x.limit(5000);
  };
  let { data: linhas, error: lErr } = await q(vendedorIdOkCache !== false, excluidoOkCache !== false);
  if (lErr && ehErroExcluido(lErr) && excluidoOkCache !== false) {
    excluidoOkCache = false; // SQL 267 pendente: segue sem o filtro
    ({ data: linhas, error: lErr } = await q(vendedorIdOkCache !== false, false));
  }
  if (lErr && erroColunaFaltando(lErr) && vendedorIdOkCache !== false) {
    vendedorIdOkCache = false;
    ({ data: linhas, error: lErr } = await q(false, excluidoOkCache !== false));
  }
  // Tabela pode nem existir ainda (SQL 118 pendente) — devolve zeros.
  const idPorNome = new Map(vendedores.map((v: any) => [String(v.nome || '').trim().toLowerCase(), String(v.id)]));
  const acc = new Map<string, { dinheiro: number; pix: number; prazo: number; qtde: number }>();
  for (const l of linhas || []) {
    let vid = (l as any).vendedor_id ? String((l as any).vendedor_id) : '';
    if (!vid && l.vendedor) {
      vid = idPorNome.get(String(l.vendedor).trim().toLowerCase()) || '';
      if (!vid) continue; // linha sem vendedor ativo conhecido — não exibe
    } else if (!vid) {
      continue;
    }
    const a = acc.get(vid) || { dinheiro: 0, pix: 0, prazo: 0, qtde: 0 };
    const v = Number(l.valor || 0);
    const m = String(l.metodo || '').toUpperCase();
    if (m === 'DINHEIRO') a.dinheiro += v;
    else if (m === 'PIX') a.pix += v;
    else if (ehPrazo(m)) a.prazo += v;
    else continue;
    a.qtde += 1;
    acc.set(vid, a);
  }
  const lista = vendedores.map((v: any) => {
    const a = acc.get(String(v.id)) || { dinheiro: 0, pix: 0, prazo: 0, qtde: 0 };
    const dinheiro = round2(a.dinheiro);
    const pix = round2(a.pix);
    const prazo = round2(a.prazo);
    return {
      ...v,
      abertoDinheiro: dinheiro,
      abertoPix: pix,
      abertoPrazo: prazo,
      abertoTotal: round2(dinheiro + pix + prazo),
      qtdeAberta: a.qtde,
    };
  });
  return lista;
}

// ---------------------------------------------------------------------------
// BLOCO 267: LEDGER ABERTO do vendedor em UM lugar (GET e FECHAR usam o mesmo
// filtro) — à vista recebido na hora (Dinheiro/Pix, BLOCO 252) + A PRAZO
// LIQUIDADO (boleto pago/cheque descontado, BLOCO 270), com fallbacks de
// colunas em cadeia: excluido (SQL 267) -> recibo_numero -> vendedor_id (só
// pelo nome). Excluídos (excluido=true) NÃO entram na lista nem nos totais —
// é o que faz a exclusão DESCONTAR do caixa.
// ---------------------------------------------------------------------------
async function buscaLedgerVendedor(
  supabase: any,
  vid: string,
  vnome: string,
  limite: number,
): Promise<any> {
  const monta = (comRecibo: boolean, comVid: boolean, comExcluido: boolean) => {
    const sel = comRecibo
      ? 'id, criado_em, origem, sale_id, cliente, vendedor, metodo, valor, detalhe, usuario_nome, recibo_numero'
      : 'id, criado_em, origem, sale_id, cliente, vendedor, metodo, valor, detalhe, usuario_nome';
    let q = supabase
      .from('caixa_pagamentos')
      .select(sel)
      .is('fechamento_id', null)
      .in('metodo', METODOS_CAIXA); // BLOCO 270: à vista + a prazo liquidado
    if (comExcluido) q = q.eq('excluido', false); // BLOCO 267: excluído não conta
    if (comVid) q = q.or(filtroVendedor(vid, vnome));
    else q = q.eq('vendedor', vnome);
    return q.order('criado_em', { ascending: true }).limit(limite);
  };
  let res: any = null;
  for (let tent = 0; tent < 4; tent++) {
    res = await monta(reciboIndOkCache !== false, vendedorIdOkCache !== false, excluidoOkCache !== false);
    if (!res.error) break;
    if (ehErroExcluido(res.error) && excluidoOkCache !== false) {
      excluidoOkCache = false; // SQL 267 pendente: segue sem o filtro (caminho antigo)
      continue;
    }
    if (erroColunaFaltando(res.error) && reciboIndOkCache !== false) {
      reciboIndOkCache = false;
      continue;
    }
    if (erroColunaFaltando(res.error) && vendedorIdOkCache !== false) {
      vendedorIdOkCache = false;
      continue;
    }
    break; // outro erro: devolve como veio
  }
  return res;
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
    const url = new URL(req.url);
    const visao = String(url.searchParams.get('visao') || '').toLowerCase();

    // SQL 246/251/252 pendente? A tela continua funcionando (ledger + backfill),
    // só FECHAR/recibo de entrega numerado precisa da tabela nova.
    const probeFec = await supabase.from('caixa_fechamentos_vendedor').select('id').limit(1);
    const sqlOk = !probeFec.error;

    // BLOCO 248/249: cache leve 45 s + max-age no browser — mesmo escudo do
    // /api/caixa contra o polling de 60 s (log ingestion + egress do free).
    const ck = chaveCache('cxv', session.sub, (visao || 'caixa') + '|' + (url.searchParams.get('vendedorId') || ''));
    const hit = lerCacheLeve(ck);
    if (hit) return respostaDoCacheLeve(req, hit);

    // ---------------- VISÃO LISTA (gestor, filtro de vendedores) ----------------
    if (visao === 'lista') {
      if (session.perfil === 'VENDEDOR') {
        return NextResponse.json({ ok: false, error: 'Acesso restrito.' }, { status: 403 });
      }
      const vendedores = await visaoLista(supabase);
      return respostaLeve(req, ck, 45_000, { ok: true, visaoLista: true, sqlOk, vendedores });
    }

    // ---------------- CAIXA DE UM VENDEDOR ----------------
    const alvo = await resolverVendedorAlvo(supabase, session.perfil, String(session.sub), url.searchParams.get('vendedorId'));
    if (!alvo.ok) {
      // ADMIN/SECRETARIO sem escolha ainda (primeira carga): devolve a lista
      // COM os totais abertos (cards do filtro) — em vez de 400 na cara.
      if (alvo.status === 400 && session.perfil !== 'VENDEDOR') {
        const vendedores = await visaoLista(supabase);
        return respostaLeve(req, ck, 45_000, { ok: true, precisaEscolher: true, sqlOk, vendedores });
      }
      return NextResponse.json({ ok: false, error: alvo.erro }, { status: alvo.status });
    }
    const vid = alvo.id;
    const vnome = alvo.nome;

    // Rede de segurança: garante ledger completo do vendedor (idempotente)
    await backfillVendedor(supabase, vid, vnome);
    // BLOCO 270: histórico do A PRAZO liquidado (boleto pago/cheque descontado)
    await backfillPrazoVendedor(supabase, vid, vnome);

    // ------------------------------------------------------------------
    // LEDGER ABERTO do vendedor: SOMENTE à vista recebido na hora
    // (Dinheiro/Pix). BLOCO 252: a prazo e depósito NÃO entram.
    // ------------------------------------------------------------------
    // BLOCO 267: leitura do ledger em UM lugar (mesmos fallbacks do FECHAR).
    const vistaRes: any = await buscaLedgerVendedor(supabase, vid, vnome, 600);
    if (vistaRes.error && sqlFaltando(vistaRes.error)) {
      return NextResponse.json({ ok: false, error: 'Banco desatualizado: rode o SQL do Bloco 252 (caixa por vendedor — pronta entrega).' }, { status: 503 });
    }
    if (vistaRes.error) throw vistaRes.error;

    const pags = (vistaRes.data || []) as any[];

    // BLOCO 270: à vista (DINHEIRO/PIX) + A PRAZO LIQUIDADO (BOLETO/CHEQUE/
    // A_PRAZO) — o mesmo caixa para todos, com o total somando tudo.
    const totais = { dinheiro: 0, pix: 0, prazo: 0, total: 0 };
    for (const p of pags) {
      const v = Number(p.valor || 0);
      const m = String(p.metodo || '').toUpperCase();
      if (m === 'DINHEIRO') totais.dinheiro += v;
      else if (m === 'PIX') totais.pix += v;
      else if (ehPrazo(m)) totais.prazo += v;
    }
    totais.dinheiro = round2(totais.dinheiro);
    totais.pix = round2(totais.pix);
    totais.prazo = round2(totais.prazo);
    totais.total = round2(totais.dinheiro + totais.pix + totais.prazo);

    // Janela do caixa: último fechamento DO VENDEDOR
    let desdeISO: string | null = null;
    if (sqlOk) {
      const { data: ultimo } = await supabase
        .from('caixa_fechamentos_vendedor')
        .select('fechado_em')
        .eq('vendedor_id', vid)
        .order('fechado_em', { ascending: false })
        .limit(1);
      desdeISO = ultimo?.[0]?.fechado_em || null;
    }

    // Histórico de fechamentos DO VENDEDOR (recibo de entrega reimprimível)
    let historico: any[] = [];
    if (sqlOk) {
      const { data: hist, error: histErr } = await supabase
        .from('caixa_fechamentos_vendedor')
        .select('id, vendedor_nome, fechado_em, fechado_por_nome, total_dinheiro, total_pix, total_deposito, total_geral, qtde_pagamentos, observacao, janela_inicio, recibo_numero')
        .eq('vendedor_id', vid)
        .order('fechado_em', { ascending: false })
        .limit(60);
      if (!histErr) {
        historico = (hist || []).map((f: any) => ({
          id: f.id,
          vendedorNome: f.vendedor_nome,
          fechadoEm: f.fechado_em,
          fechadoPorNome: f.fechado_por_nome,
          janelaInicio: f.janela_inicio || null,
          reciboNumero: f.recibo_numero ? Number(f.recibo_numero) : null,
          totais: {
            dinheiro: Number(f.total_dinheiro || 0),
            pix: Number(f.total_pix || 0),
            deposito: Number(f.total_deposito || 0),
            // BLOCO 270: a prazo liquidado do fechamento (derivado do geral,
            // a tabela não tem coluna própria)
            prazo: round2(Number(f.total_geral || 0) - Number(f.total_dinheiro || 0) - Number(f.total_pix || 0) - Number(f.total_deposito || 0)),
            total: Number(f.total_geral || 0),
          },
          qtdePagamentos: Number(f.qtde_pagamentos || 0),
          observacao: f.observacao,
        }));
      }
    }

    // Lista de vendedores COM totais abertos (filtro do gestor)
    let vendedores: any[] = [];
    if (session.perfil !== 'VENDEDOR') {
      vendedores = await visaoLista(supabase);
    }

    const mapPag = (p: any) => ({
      id: p.id,
      criadoEm: p.criado_em,
      origem: p.origem,
      saleId: p.sale_id,
      cliente: p.cliente,
      vendedor: p.vendedor,
      metodo: p.metodo,
      valor: Number(p.valor || 0),
      detalhe: p.detalhe,
      usuarioNome: p.usuario_nome,
      reciboNumero: (p as any).recibo_numero ? Number((p as any).recibo_numero) : null,
    });

    return respostaLeve(req, ck, 45_000, {
      ok: true,
      precisaEscolher: false,
      sqlOk,
      vendedor: { id: vid, nome: vnome, rota: alvo.rota || null },
      vendedores,
      aberto: {
        desde: desdeISO,
        pagamentos: pags.map(mapPag),
        totais,
      },
      historico,
    });
  } catch (e: any) {
    // BLOCO 262: causa real no toast em vez de erro genérico.
    console.error('[api/caixa-vendedor][GET] erro:', e?.message);
    return NextResponse.json({ ok: false, error: `Erro ao carregar o caixa do vendedor: ${String(e?.message || 'tente novamente')}` }, { status: 500 });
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
    // BLOCO 248: mutação derruba o cache (GET e o do /api/caixa não se
    // misturam — prefixos distintos cxv| e cx|).
    invalidarCacheLeve('cxv|');

    // ---------------- EXCLUIR (correção do ledger aberto) ----------------
    if (acao === 'EXCLUIR') {
      if (!isAdminSession(req) && session.perfil !== 'SECRETARIO') {
        return NextResponse.json({ ok: false, error: 'Somente admin/secretario excluem registro do caixa.' }, { status: 403 });
      }
      const idExcluir = String(body.id || '').trim();
      if (!UUID_RE.test(idExcluir)) {
        return NextResponse.json({ ok: false, error: 'Registro invalido.' }, { status: 400 });
      }
      const { data: rowEx, error: rowExErr } = await supabase
        .from('caixa_pagamentos')
        .select('id, origem, metodo, valor, cliente, vendedor, sale_id, fechamento_id')
        .eq('id', idExcluir)
        .limit(1)
        .maybeSingle();
      if (rowExErr && sqlFaltando(rowExErr)) {
        return NextResponse.json({ ok: false, error: 'Banco desatualizado: rode o SQL do Bloco 252 (caixa por vendedor — pronta entrega).' }, { status: 503 });
      }
      if (rowExErr) throw rowExErr;
      if (!rowEx) return NextResponse.json({ ok: false, error: 'Registro nao encontrado no caixa.' }, { status: 404 });
      if (rowEx.fechamento_id) {
        return NextResponse.json({ ok: false, error: 'Esse registro já está em um caixa FECHADO — histórico imutável.' }, { status: 409 });
      }
      // BLOCO 267 — exclusão LÓGICA (o bug: apagava e o valor VOLtava, porque
      // o backfill e as triggers recriavam o pagamento na próxima leitura).
      // Marca excluido=true (+ quem/quando) em vez de apagar: a chave
      // sale_id+metodo+valor segue no ledger, NADA recria o lançamento e os
      // totais filtram excluido=false — o valor DESCONTA do caixa de vez.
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
          vendedor: rowEx.vendedor,
          saleId: rowEx.sale_id,
        },
      });
    }

    // ---------------- FECHAR (snapshot POR vendedor) — ADMIN ----------------
    // O FECHAR trava SOMENTE o à vista recebido na hora (Dinheiro/Pix) do
    // vendedor e ZERA o período — regra 252: a prazo e depósito não existem
    // nesse caixa, então o fechamento entrega TUDO que está aberto na tela.
    if (acao === 'FECHAR') {
      if (!isAdminSession(req)) {
        return NextResponse.json({ ok: false, error: 'Somente o admin fecha o caixa.' }, { status: 403 });
      }
      const vid = String(body.vendedorId || '');
      if (!UUID_RE.test(vid)) return NextResponse.json({ ok: false, error: 'Vendedor invalido.' }, { status: 400 });
      const { data: u, error: uErr } = await supabase.from('app_users').select('nome').eq('id', vid).limit(1).maybeSingle();
      if (uErr || !u) return NextResponse.json({ ok: false, error: 'Vendedor nao encontrado.' }, { status: 404 });
      // BLOCO 262: trim — 'Selmo ' com espaço final vira 'Selmo' (recibo/filtro limpos)
      const vnome = String((u as any).nome || '').trim();

      const probeFec = await supabase.from('caixa_fechamentos_vendedor').select('id').limit(1);
      if (probeFec.error && sqlFaltando(probeFec.error)) {
        return NextResponse.json({ ok: false, error: 'Banco desatualizado: rode o SQL do Bloco 252 (caixa por vendedor — pronta entrega).' }, { status: 503 });
      }
      if (probeFec.error) throw probeFec.error;

      // Backfill ANTES de fechar: o snapshot precisa bater com o real
      await backfillVendedor(supabase, vid, vnome);
      await backfillPrazoVendedor(supabase, vid, vnome); // BLOCO 270

      // BLOCO 267: mesma leitura do GET (mesmos fallbacks, excluido=false —
      // o excluído não entra no fechamento).
      const { data: rows, error: rowsErr } = await buscaLedgerVendedor(supabase, vid, vnome, 5000);
      if (rowsErr) throw rowsErr;

      const trava = ((rows || []) as any[]);
      // BLOCO 270: fechamento soma à vista + a prazo liquidado (mesmo caixa)
      const totais = { dinheiro: 0, pix: 0, prazo: 0, total: 0 };
      for (const p of trava) {
        const v = Number(p.valor || 0);
        const m = String(p.metodo || '').toUpperCase();
        if (m === 'DINHEIRO') totais.dinheiro += v;
        else if (m === 'PIX') totais.pix += v;
        else if (ehPrazo(m)) totais.prazo += v;
      }
      totais.dinheiro = round2(totais.dinheiro);
      totais.pix = round2(totais.pix);
      totais.prazo = round2(totais.prazo);
      totais.total = round2(totais.dinheiro + totais.pix + totais.prazo);

      let nomeAdmin: string | null = null;
      if (session.sub && !/^ADMIN$/.test(session.sub)) {
        const { data: uu } = await supabase.from('app_users').select('nome').eq('id', session.sub).limit(1).maybeSingle();
        nomeAdmin = (uu as any)?.nome || null;
      }

      const observacao = String(body.observacao || '').slice(0, 300) || null;

      // Janela: último fechamento DO VENDEDOR -> primeira entrada à vista aberta
      const { data: ultimo } = await supabase
        .from('caixa_fechamentos_vendedor')
        .select('fechado_em')
        .eq('vendedor_id', vid)
        .order('fechado_em', { ascending: false })
        .limit(1);
      const janelaInicio = trava.length > 0 ? trava[0].criado_em : (ultimo?.[0]?.fechado_em || null);

      const { data: fech, error: fErr } = await supabase
        .from('caixa_fechamentos_vendedor')
        .insert({
          vendedor_id: vid,
          vendedor_nome: vnome,
          janela_inicio: janelaInicio,
          fechado_por_id: session.sub,
          fechado_por_nome: nomeAdmin,
          total_dinheiro: totais.dinheiro,
          total_pix: totais.pix,
          total_deposito: 0,
          total_geral: totais.total,
          qtde_pagamentos: trava.length,
          observacao,
          // Snapshot rastreável — tudo que foi travado no fechamento
          pagamentos: trava.map((p) => ({
            pid: p.id,
            criado_em: p.criado_em,
            origem: p.origem,
            sale_id: p.sale_id,
            cliente: p.cliente,
            metodo: p.metodo,
            valor: Number(p.valor || 0),
            detalhe: p.detalhe,
            recibo_numero: (p as any).recibo_numero || null,
            usuario_nome: p.usuario_nome,
          })),
        })
        .select('id, fechado_em, total_geral, recibo_numero, janela_inicio, total_dinheiro, total_pix, total_deposito, qtde_pagamentos')
        .single();
      if (fErr && sqlFaltando(fErr)) {
        return NextResponse.json({ ok: false, error: 'Banco desatualizado: rode o SQL do Bloco 252 (caixa por vendedor — pronta entrega).' }, { status: 503 });
      }
      if (fErr) throw fErr;

      // ZERA: prende o à vista DO VENDEDOR no fechamento (novo período começa vazio)
      // BLOCO 267: excluídos (excluido=true) NÃO são presos — já saíram do
      // caixa e PRECISAM continuar com fechamento_id null, senão a trigger
      // 165 (que só enxerga linhas abertas) recriaria o lançamento na próxima
      // atualização da venda.
      const prender = async (comExcluido: boolean, comVid: boolean) => {
        let q = supabase
          .from('caixa_pagamentos')
          .update({ fechamento_id: fech.id })
          .is('fechamento_id', null)
          .in('metodo', METODOS_CAIXA); // BLOCO 270: trava à vista + a prazo liquidado
        if (comExcluido) q = q.eq('excluido', false);
        if (comVid) q = q.or(filtroVendedor(vid, vnome));
        else q = q.eq('vendedor', vnome);
        return await q;
      };
      let preRes: any = await prender(excluidoOkCache !== false, vendedorIdOkCache !== false);
      let upErr: any = preRes.error;
      if (upErr && ehErroExcluido(upErr) && excluidoOkCache !== false) {
        excluidoOkCache = false; // SQL 267 pendente: prende sem o filtro
        preRes = await prender(false, vendedorIdOkCache !== false);
        upErr = preRes.error;
      }
      if (upErr && erroColunaFaltando(upErr) && vendedorIdOkCache !== false) {
        vendedorIdOkCache = false;
        preRes = await prender(excluidoOkCache !== false, false);
        upErr = preRes.error;
      }
      if (upErr) {
        // BLOCO 262 — CAUSA RAIZ DO "erro ao fechar": a FK antiga do SQL 118
        // (caixa_pagamentos.fechamento_id -> caixa_fechamentos_geral) recusa o
        // id do fechamento POR VENDEDOR (23503). O fechamento era gravado, as
        // linhas não eram presas e cada tentativa criava um recibo duplicado.
        // Agora: ROLLBACK do fechamento órfão (best-effort) + erro REAL com a
        // causa no toast do dono — nunca mais "erro genérico".
        try {
          await supabase.from('caixa_fechamentos_vendedor').delete().eq('id', fech.id);
        } catch { /* best-effort — o órfão é limpo pelo SQL 262 se sobrar */ }
        console.error('[api/caixa-vendedor][FECHAR] falhou ao prender as linhas:', upErr.code, upErr.message, '| details:', upErr.details);
        const ehFkAntiga = String(upErr.code || '') === '23503' || /foreign key|caixa_fechamentos_geral/i.test(String(upErr.message || '') + String(upErr.details || ''));
        return NextResponse.json({
          ok: false,
          fase: 'PRENDENDO_LINHAS',
          error: ehFkAntiga
            ? 'Banco com FK antiga do caixa geral — o fechamento foi gravado e DESFEITO (nada duplicado). Rode o SQL do Bloco 262 no Supabase (arquivo /bloco262-caixa-fechar-fk.sql) e tente fechar de novo.'
            : `Falha ao prender as linhas do fechamento (o recibo foi gravado e desfeito): ${upErr.message || 'erro de banco'}. Tente novamente.`,
          detalheBanco: { code: upErr.code || null, message: upErr.message || null, details: upErr.details || null },
        }, { status: 503 });
      }

      return NextResponse.json({
        ok: true,
        fechamento: {
          id: fech.id,
          vendedorNome: vnome,
          fechadoEm: fech.fechado_em,
          totalGeral: Number(fech.total_geral || 0),
          qtde: trava.length,
          reciboNumero: (fech as any).recibo_numero ? Number((fech as any).recibo_numero) : null,
          janelaInicio: (fech as any).janela_inicio || janelaInicio || null,
          dinheiro: totais.dinheiro,
          pix: totais.pix,
          prazo: totais.prazo,
          total: totais.total,
          fechadoPorNome: nomeAdmin,
        },
      });
    }

    return NextResponse.json({ ok: false, error: 'Acao desconhecida.' }, { status: 400 });
  } catch (e: any) {
    // BLOCO 262: o dono vê a CAUSA REAL no toast (antes era "erro" sem causa
    // e o fechamento gravado ficava órfão sem ninguém saber o porquê).
    console.error('[api/caixa-vendedor][POST] erro:', e?.message);
    return NextResponse.json({ ok: false, error: `Erro no caixa do vendedor: ${String(e?.message || 'tente novamente')}` }, { status: 500 });
  }
}
