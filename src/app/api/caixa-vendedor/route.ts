import { NextRequest, NextResponse } from 'next/server';
import { getServiceClient, isServerSupabaseConfigured, devBridge } from '@/lib/serverSupabase';
import { sessionFromRequest, isAdminSession } from '@/lib/session';
import { registrarPagamentoCaixa, type CaixaMetodo } from '@/lib/caixaLedger';
// BLOCO 248: cache leve + Cache-Control max-age (BLOCO 249) para o polling não queimar o plano free
import { chaveCache, lerCacheLeve, respostaDoCacheLeve, respostaLeve, invalidarCacheLeve } from '@/lib/httpLeve';

/**
 * BLOCO 246 — CAIXA POR VENDEDOR (pedido do dono, 29/11/2026):
 *   "imagina que os vendedores trabalham recebendo dinheiro na rua a vista!
 *    quero um caixa para cada vendedor igual ao caixa do deivid, por periodo
 *    ele é fechado e zerado pelo admin! deve aparecer pagamentos a vista,
 *    dinheiro e pix. assim como um possivel venda a prazo recebida. com recibo!"
 *
 * Mesma arquitetura do caixa do Deivid (/api/caixa — blocos 118/165/167/232/
 * 233/234), agora POR vendedor:
 *   - LEDGER: caixa_pagamentos (linhas do vendedor via vendedor_id OU nome —
 *     à prova de renome). Fonte principal: TRIGGER SQL trg_caixa_vendedor_sales
 *     (SQL 246) que grava à vista PAGO (Dinheiro/Pix/Depósito) + Boleto a
 *     prazo. Este módulo ainda roda um BACKFILL idempotente de 90 dias no GET
 *     e no FECHAR — rede de segurança caso a trigger não tenha rodado (a lição
 *     do caixa do Deivid: sem SQL rodado, a tela mostrava R$ 0 pra sempre).
 *   - À VISTA (dinheiro na mão + pix conferido na conta) trava no FECHAMENTO;
 *     os BOLETOS a prazo PENDENTES sobrevivem ao fechamento e só "zeram"
 *     quando o pagamento a prazo ocorrer (pago_em — trigger SQL 167/244).
 *   - FECHAR é EXCLUSIVO do ADMIN: snapshot em caixa_fechamentos_vendedor com
 *     RECIBO DE ENTREGA numerado (SQL 246) — abre sozinho no fechamento e é
 *     reimpressível pelo histórico (mesma via).
 *   - RECIBO INDIVIDUAL de cada recebimento na rua: coluna recibo_numero do
 *     ledger (SQL 246) — o front imprime pela linha.
 *   - REPASSE: pagamento do admin AO vendedor com recibo numerado
 *     (caixa_repasses_vendedor — mesmo padrão do 232 do Deivid).
 *   - RECEBIMENTO MANUAL: o vendedor/admin lança o que recebeu na rua
 *     (venda à vista avulsa ou parcela de venda a prazo recebida em
 *     Dinheiro/Pix) — entra no caixa à vista e trava no fechamento.
 *
 * GET  /api/caixa-vendedor?vendedorId=   [ADMIN | SECRETARIO | VENDEDOR]
 *   ADMIN/SECRETARIO: vendedorId opcional (ausente = primeiro da lista).
 *   VENDEDOR: SEMPRE o próprio caixa (session.sub, ignora query).
 *   Devolve { ok, vendedor, vendedores[], sql246Ok, repassesSqlOk,
 *     aberto: { desde, pagamentos[], totais{dinheiro,pix,deposito,total} },
 *     resumo: { vista, prazo, totalGerado, recebidoNoCaixa },
 *     historico: [fechamentos com reciboNumero], repasses[] }
 *
 * POST /api/caixa-vendedor               body { acao: ... }
 *   REGISTRAR [ADMIN | SECRETARIO | VENDEDOR — vendedor só o próprio]:
 *     { vendedorId?, tipo 'AVISTA'|'PRAZO'|'AJUSTE', metodo 'DINHEIRO'|'PIX'|'DEPOSITO',
 *       valor, cliente?, detalhe?, saleId?, comprovante? }
 *   FECHAR    [ADMIN]: { vendedorId, observacao? } — trava o à vista DO
 *     vendedor, zera os contadores (novo período) e devolve o recibo de entrega.
 *   EXCLUIR   [ADMIN | SECRETARIO]: { id } — apaga linha ABERTA errada (124).
 *   REPASSE   [ADMIN]: { vendedorId, valor, forma 'DINHEIRO'|'PIX', observacao? }
 *
 * SQL: sql/bloco246_caixa_vendedor.sql (idempotente).
 */

const round2 = (v: number) => Math.round(v * 100) / 100;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DIAS_BACKFILL = 90;

// Colunas novas do BLOCO 246 podem ainda não existir (SQL pendente) — o mesmo
// padrão do /api/caixa: cache por instância + fallback automático no 42703.
let reciboIndOkCache: boolean | null = null;
let vendedorIdOkCache: boolean | null = null;

function erroColunaFaltando(e: any): boolean {
  const code = String(e?.code || e?.details?.code || '');
  return code === '42703' || /pago_em|recibo_numero|vendedor_id|does not exist|schema cache/i.test(String(e?.message || ''));
}

function sqlFaltando(e: any): boolean {
  const msg = String(e?.message || '');
  const code = String(e?.code || '');
  return code === '42P01' || code === 'PGRST205' || /caixa_pagamentos|caixa_fechamentos_vendedor|caixa_repasses_vendedor|does not exist|schema cache/i.test(msg);
}

/** Filtro do vendedor: casamento por ID OU nome (à prova de renome — o mesmo
 *  padrão das triggers do caixa). Um único .or por query (PostgREST). */
function filtroVendedor(vid: string, nome: string): string {
  const nomeEsc = String(nome || '').replace(/['"\\()]/g, '');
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

function coalesceNum(a: any, b: any): number {
  const na = Number(a || 0);
  return na !== 0 ? na : Number(b || 0);
}

// ---------------------------------------------------------------------------
// BACKFILL idempotente (rede de segurança — a lição do caixa do Deivid, que
// ficou R$ 0 porque a trigger nunca rodou): garante que TODO à vista PAGO e
// TODO boleto a prazo dos últimos 90 dias do vendedor estejam no ledger.
// Regra de duplicidade idêntica à trigger (sale_id + metodo + valor).
// ---------------------------------------------------------------------------
async function backfillVendedor(supabase: any, vid: string, nome: string): Promise<void> {
  try {
    const desde90 = new Date(Date.now() - DIAS_BACKFILL * 24 * 3600 * 1000).toISOString();

    // 1) Vendas do vendedor na janela (à vista PAGO ou A_PRAZO)
    const { data: sales, error: sErr } = await supabase
      .from('sales')
      .select('id, data_venda, client_id, valor_total, valor_pago, metodo_pagamento, status_pagamento, data_vencimento')
      .eq('vendedor_id', vid)
      .gte('data_venda', desde90)
      .order('data_venda', { ascending: false })
      .limit(400);
    if (sErr || !sales || sales.length === 0) return;

    const util = (sales as any[]).filter((s) => {
      const m = String(s.metodo_pagamento || '').toUpperCase();
      const st = String(s.status_pagamento || '').toUpperCase();
      if (m === 'A_PRAZO') return true;
      return ['DINHEIRO', 'PIX', 'DEPOSITO'].includes(m) && st === 'PAGO';
    });
    if (util.length === 0) return;

    // 2) O que JÁ está no ledger do vendedor (janela igual) — idempotência
    const { data: jaNoLedger } = await supabase
      .from('caixa_pagamentos')
      .select('sale_id, metodo, valor')
      .or(filtroVendedor(vid, nome))
      .gte('criado_em', desde90)
      .limit(2000);
    const chaves = new Set<string>(
      (jaNoLedger || []).map((l: any) => `${l.sale_id}|${String(l.metodo || '').toUpperCase()}|${Number(l.valor || 0).toFixed(2)}`)
    );

    // 3) Nomes dos clientes (1 query só)
    const clientIds = Array.from(new Set(util.map((s) => String(s.client_id || '')).filter(Boolean)));
    const nomes = new Map<string, string>();
    if (clientIds.length > 0) {
      const { data: cl } = await supabase
        .from('clients')
        .select('id, nome_fantasia')
        .in('id', clientIds);
      for (const c of cl || []) nomes.set(String(c.id), String(c.nome_fantasia || ''));
    }

    // 4) Faltantes -> insere em lote
    const faltantes = util
      .map((s) => {
        const m = String(s.metodo_pagamento || '').toUpperCase();
        const metodo = m === 'A_PRAZO' ? 'BOLETO' : m;
        const valor = round2(m === 'A_PRAZO' ? Number(s.valor_total || 0) : Number(coalesceNum(s.valor_pago, s.valor_total)));
        return { s, metodo, valor };
      })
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
        detalhe:
          metodo === 'BOLETO'
            ? 'Boleto gerado na venda (a prazo) — backfill 246'
            : `Venda à vista ${metodo.toLowerCase()} recebida na rua — backfill 246`,
        usuario_nome: 'BACKFILL bloco 246',
      }));
    if (faltantes.length > 0) {
      await supabase.from('caixa_pagamentos').insert(faltantes);
    }
  } catch {
    // best-effort: nunca quebra o GET/FECHAR por causa do backfill
  }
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

    // SQL 246 pendente? A tela continua funcionando (ledger + backfill), só
    // FECHAR/REPASSE/recibos numerados precisam das tabelas novas.
    const probeFec = await supabase.from('caixa_fechamentos_vendedor').select('id').limit(1);
    const sql246Ok = !probeFec.error;
    const probeRep = await supabase.from('caixa_repasses_vendedor').select('id').limit(1);
    const repassesSqlOk = !probeRep.error;

    // BLOCO 248: cache leve 45 s + max-age no browser (BLOCO 249) — mesmo escudo do /api/caixa
    // contra o polling de 20 s (log ingestion + egress do plano free).
    const ck = chaveCache('cxv', session.sub, url.searchParams.get('vendedorId') || '');
    const hit = lerCacheLeve(ck);
    if (hit) return respostaDoCacheLeve(req, hit);

    // Lista de vendedores (seletor do admin/secretario)
    const carregarVendedores = async (): Promise<any[]> => {
      const { data: vs } = await supabase
        .from('app_users')
        .select('id, nome, rota')
        .eq('perfil', 'VENDEDOR')
        .eq('ativo', true)
        .order('nome', { ascending: true });
      return (vs || []).map((v: any) => ({ id: String(v.id), nome: String(v.nome || ''), rota: v.rota || null }));
    };

    const alvo = await resolverVendedorAlvo(supabase, session.perfil, String(session.sub), url.searchParams.get('vendedorId'));
    if (!alvo.ok) {
      // ADMIN/SECRETARIO sem escolha ainda (primeira carga): devolve a lista
      // e o front escolhe — em vez de 400 na cara do usuário.
      if (alvo.status === 400 && session.perfil !== 'VENDEDOR') {
        const vendedores = await carregarVendedores();
        return respostaLeve(req, ck, 45_000, {
          ok: true,
          precisaEscolher: true,
          sql246Ok,
          repassesSqlOk,
          vendedores,
        });
      }
      return NextResponse.json({ ok: false, error: alvo.erro }, { status: alvo.status });
    }
    const vid = alvo.id;
    const vnome = alvo.nome;

    // Rede de segurança: garante ledger completo do vendedor (idempotente)
    await backfillVendedor(supabase, vid, vnome);

    // ------------------------------------------------------------------
    // LEDGER ABERTO do vendedor: à vista (Dinheiro/Pix/Depósito) + boletos.
    // Queries separadas (um .or por query) — o LOG precisa dos boletos
    // PAGOS também (pago_em), não só dos pendentes.
    // ------------------------------------------------------------------
    const camposPg = reciboIndOkCache === false
      ? 'id, criado_em, origem, sale_id, cliente, vendedor, metodo, valor, comprovante, detalhe, usuario_nome, pago_em'
      : 'id, criado_em, origem, sale_id, cliente, vendedor, metodo, valor, comprovante, detalhe, usuario_nome, pago_em, recibo_numero';

    let vistaRes = await supabase
      .from('caixa_pagamentos')
      .select(camposPg)
      .is('fechamento_id', null)
      .in('metodo', ['DINHEIRO', 'PIX', 'DEPOSITO'])
      .or(filtroVendedor(vid, vnome))
      .order('criado_em', { ascending: true })
      .limit(600);
    if (vistaRes.error && erroColunaFaltando(vistaRes.error) && reciboIndOkCache !== false) {
      reciboIndOkCache = false;
      vistaRes = await supabase
        .from('caixa_pagamentos')
        .select('id, criado_em, origem, sale_id, cliente, vendedor, metodo, valor, comprovante, detalhe, usuario_nome, pago_em')
        .is('fechamento_id', null)
        .in('metodo', ['DINHEIRO', 'PIX', 'DEPOSITO'])
        .or(filtroVendedor(vid, vnome))
        .order('criado_em', { ascending: true })
        .limit(600);
    }
    if (vistaRes.error && sqlFaltando(vistaRes.error)) {
      return NextResponse.json({ ok: false, error: 'Banco desatualizado: rode o SQL do Bloco 118 (fechamento de caixa).' }, { status: 503 });
    }
    if (vistaRes.error && erroColunaFaltando(vistaRes.error) && vendedorIdOkCache !== false) {
      // vendedor_id ainda não existe (SQL 246 pendente): retry só pelo nome
      vendedorIdOkCache = false;
      vistaRes = await supabase
        .from('caixa_pagamentos')
        .select('id, criado_em, origem, sale_id, cliente, vendedor, metodo, valor, comprovante, detalhe, usuario_nome, pago_em')
        .is('fechamento_id', null)
        .in('metodo', ['DINHEIRO', 'PIX', 'DEPOSITO'])
        .eq('vendedor', vnome)
        .order('criado_em', { ascending: true })
        .limit(600);
    }
    if (vistaRes.error) throw vistaRes.error;

    let bolRes = await supabase
      .from('caixa_pagamentos')
      .select(camposPg)
      .is('fechamento_id', null)
      .eq('metodo', 'BOLETO')
      .or(filtroVendedor(vid, vnome))
      .order('criado_em', { ascending: false })
      .limit(2000);
    if (bolRes.error && erroColunaFaltando(bolRes.error) && reciboIndOkCache !== false) {
      bolRes = await supabase
        .from('caixa_pagamentos')
        .select('id, criado_em, origem, sale_id, cliente, vendedor, metodo, valor, comprovante, detalhe, usuario_nome, pago_em')
        .is('fechamento_id', null)
        .eq('metodo', 'BOLETO')
        .or(filtroVendedor(vid, vnome))
        .order('criado_em', { ascending: false })
        .limit(2000);
    }
    if (bolRes.error && erroColunaFaltando(bolRes.error) && vendedorIdOkCache !== false) {
      vendedorIdOkCache = false;
      bolRes = await supabase
        .from('caixa_pagamentos')
        .select('id, criado_em, origem, sale_id, cliente, vendedor, metodo, valor, comprovante, detalhe, usuario_nome, pago_em')
        .is('fechamento_id', null)
        .eq('metodo', 'BOLETO')
        .eq('vendedor', vnome)
        .order('criado_em', { ascending: false })
        .limit(2000);
    }
    if (bolRes.error && sqlFaltando(bolRes.error)) {
      return NextResponse.json({ ok: false, error: 'Banco desatualizado: rode o SQL do Bloco 118 (fechamento de caixa).' }, { status: 503 });
    }
    if (bolRes.error) throw bolRes.error;

    const pags = (vistaRes.data || []) as any[];
    const boletos = (bolRes.data || []) as any[];

    const totais = { dinheiro: 0, pix: 0, deposito: 0, total: 0 };
    for (const p of pags) {
      const v = Number(p.valor || 0);
      const m = String(p.metodo || '').toUpperCase();
      if (m === 'DINHEIRO') totais.dinheiro += v;
      else if (m === 'PIX') totais.pix += v;
      else if (m === 'DEPOSITO') totais.deposito += v;
    }
    totais.dinheiro = round2(totais.dinheiro);
    totais.pix = round2(totais.pix);
    totais.deposito = round2(totais.deposito);
    totais.total = round2(totais.dinheiro + totais.pix + totais.deposito);

    // Janela do caixa: último fechamento DO VENDEDOR
    let desdeISO: string | null = null;
    if (sql246Ok) {
      const { data: ultimo } = await supabase
        .from('caixa_fechamentos_vendedor')
        .select('fechado_em')
        .eq('vendedor_id', vid)
        .order('fechado_em', { ascending: false })
        .limit(1);
      desdeISO = ultimo?.[0]?.fechado_em || null;
    }

    // BLOCO 233 (por vendedor) — AZUL / VERDE / A PRAZO
    const gerados = boletos.filter((b) => !desdeISO || String(b.criado_em) >= desdeISO);
    const pagosB = boletos.filter((b) => !!b.pago_em && (!desdeISO || String(b.pago_em) >= desdeISO));
    const pendentesB = boletos.filter((b) => !b.pago_em);
    const soma = (l: any[]) => round2(l.reduce((a, b) => a + Number(b.valor || 0), 0));

    const resumo = {
      desde: desdeISO,
      vista: { dinheiro: totais.dinheiro, pix: totais.pix, deposito: totais.deposito, total: totais.total, qtde: pags.length },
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
          reciboNumero: (b as any).recibo_numero ? Number((b as any).recibo_numero) : null,
        })),
        pendentes: soma(pendentesB),
        qtdePendentes: pendentesB.length,
      },
      totalGerado: round2(totais.total + soma(gerados)),
      recebidoNoCaixa: totais.total, // à vista trava no fechamento; boleto pago cai na conta da empresa
    };

    // Histórico de fechamentos DO VENDEDOR (recibo de entrega reimprimível)
    let historico: any[] = [];
    if (sql246Ok) {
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
            total: Number(f.total_geral || 0),
          },
          qtdePagamentos: Number(f.qtde_pagamentos || 0),
          observacao: f.observacao,
        }));
      }
    }

    // Repasses ao vendedor (pagamentos do admin com recibo)
    let repasses: any[] = [];
    if (repassesSqlOk) {
      const { data: rp, error: rpErr } = await supabase
        .from('caixa_repasses_vendedor')
        .select('id, recibo_numero, criado_em, valor, forma, observacao, registrado_por_nome')
        .eq('vendedor_id', vid)
        .order('criado_em', { ascending: false })
        .limit(30);
      if (!rpErr) {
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
    }

    // Lista de vendedores (seletor do admin/secretario)
    let vendedores: any[] = [];
    if (session.perfil !== 'VENDEDOR') {
      vendedores = await carregarVendedores();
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
      temComprovante: !!p.comprovante,
      detalhe: p.detalhe,
      usuarioNome: p.usuario_nome,
      pagoEm: p.pago_em || null,
      reciboNumero: (p as any).recibo_numero ? Number((p as any).recibo_numero) : null,
    });

    return respostaLeve(req, ck, 45_000, {
      ok: true,
      precisaEscolher: false,
      sql246Ok,
      repassesSqlOk,
      vendedor: { id: vid, nome: vnome, rota: alvo.rota || null },
      vendedores,
      aberto: {
        desde: desdeISO,
        pagamentos: pags.map(mapPag),
        boletosPendentes: pendentesB.map(mapPag),
        totais,
      },
      resumo,
      historico,
      repasses,
    });
  } catch (e: any) {
    console.error('[api/caixa-vendedor][GET] erro:', e?.message);
    return NextResponse.json({ ok: false, error: 'Erro ao carregar o caixa do vendedor.' }, { status: 500 });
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
    // BLOCO 248: mutação do caixa do vendedor derruba o cache (GET e o do
    // /api/caixa não se misturam — prefixos distintos cxv| e cx|).
    invalidarCacheLeve('cxv|');

    // ---------------- REGISTRAR (recebido na rua) ----------------
    if (acao === 'REGISTRAR') {
      const metodo = String(body.metodo || '').toUpperCase() as CaixaMetodo;
      if (!['DINHEIRO', 'PIX', 'DEPOSITO'].includes(metodo)) {
        return NextResponse.json({ ok: false, error: 'Metodo invalido (DINHEIRO/PIX/DEPOSITO).' }, { status: 400 });
      }
      const valor = round2(Number(body.valor || 0));
      if (!(valor > 0)) {
        return NextResponse.json({ ok: false, error: 'Valor invalido.' }, { status: 400 });
      }
      // VENDEDOR lança SOMENTE no próprio caixa; admin/secretario escolhem.
      const vid = session.perfil === 'VENDEDOR' ? String(session.sub) : String(body.vendedorId || '');
      if (!UUID_RE.test(vid)) {
        return NextResponse.json({ ok: false, error: 'Vendedor invalido.' }, { status: 400 });
      }
      const { data: u, error: uErr } = await supabase
        .from('app_users')
        .select('id, nome')
        .eq('id', vid)
        .limit(1)
        .maybeSingle();
      if (uErr || !u) return NextResponse.json({ ok: false, error: 'Vendedor nao encontrado.' }, { status: 404 });
      const vnome = String((u as any).nome || '');

      const tipo = String(body.tipo || 'AVISTA').toUpperCase();
      const origem = tipo === 'PRAZO' ? 'RECEBIMENTO' : tipo === 'AJUSTE' ? 'AJUSTE' : 'VENDA';
      const detalheAuto =
        tipo === 'PRAZO'
          ? 'Venda a prazo recebida na rua'
          : tipo === 'AVISTA'
            ? 'Venda à vista recebida na rua (lançamento manual)'
            : 'Ajuste manual do caixa';
      const detalhe = [detalheAuto, String(body.detalhe || '').trim()].filter(Boolean).join(' — ').slice(0, 220);

      let usuarioNome: string | null = null;
      if (session.sub && !/^(ADMIN|ENTREGADOR|SECRETARIO)$/.test(session.sub)) {
        const { data: uu } = await supabase.from('app_users').select('nome').eq('id', session.sub).limit(1).maybeSingle();
        usuarioNome = (uu as any)?.nome || vnome;
      }

      const comprovante =
        typeof body.comprovante === 'string' && body.comprovante.startsWith('data:image') && body.comprovante.length > 3_500_000
          ? null
          : typeof body.comprovante === 'string'
            ? body.comprovante
            : null;

      const r = await registrarPagamentoCaixa(supabase, {
        origem: origem as any,
        metodo,
        valor,
        saleId: body.saleId ? String(body.saleId) : null,
        cliente: body.cliente ? String(body.cliente) : null,
        vendedor: vnome,
        vendedorId: vid,
        comprovante,
        detalhe,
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
        return NextResponse.json({ ok: false, error: 'Banco desatualizado: rode o SQL do Bloco 118 (fechamento de caixa).' }, { status: 503 });
      }
      if (rowExErr) throw rowExErr;
      if (!rowEx) return NextResponse.json({ ok: false, error: 'Registro nao encontrado no caixa.' }, { status: 404 });
      if (rowEx.fechamento_id) {
        return NextResponse.json({ ok: false, error: 'Esse registro já está em um caixa FECHADO — histórico imutável.' }, { status: 409 });
      }
      const { error: delErr } = await supabase
        .from('caixa_pagamentos')
        .delete()
        .eq('id', idExcluir)
        .is('fechamento_id', null);
      if (delErr) throw delErr;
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

    // ---------------- REPASSE (pagamento do admin ao vendedor) ----------------
    if (acao === 'REPASSE') {
      if (!isAdminSession(req)) {
        return NextResponse.json({ ok: false, error: 'Somente o admin registra pagamento ao vendedor.' }, { status: 403 });
      }
      const vid = String(body.vendedorId || '');
      if (!UUID_RE.test(vid)) return NextResponse.json({ ok: false, error: 'Vendedor invalido.' }, { status: 400 });
      const valorRep = round2(Number(body.valor || 0));
      if (!(valorRep > 0)) return NextResponse.json({ ok: false, error: 'Valor do pagamento invalido.' }, { status: 400 });
      const formaRep = String(body.forma || 'DINHEIRO').toUpperCase();
      if (!['DINHEIRO', 'PIX'].includes(formaRep)) {
        return NextResponse.json({ ok: false, error: 'Forma invalida (DINHEIRO/PIX).' }, { status: 400 });
      }
      const { data: u, error: uErr } = await supabase.from('app_users').select('nome').eq('id', vid).limit(1).maybeSingle();
      if (uErr || !u) return NextResponse.json({ ok: false, error: 'Vendedor nao encontrado.' }, { status: 404 });

      let nomeAdminRep: string | null = null;
      if (session.sub && !/^ADMIN$/.test(session.sub)) {
        const { data: uu } = await supabase.from('app_users').select('nome').eq('id', session.sub).limit(1).maybeSingle();
        nomeAdminRep = (uu as any)?.nome || null;
      }

      const { data: rep, error: repErr } = await supabase
        .from('caixa_repasses_vendedor')
        .insert({
          vendedor_id: vid,
          vendedor_nome: String((u as any).nome || ''),
          valor: valorRep,
          forma: formaRep,
          observacao: String(body.observacao || '').slice(0, 300) || null,
          registrado_por_id: session.sub,
          registrado_por_nome: nomeAdminRep,
        })
        .select('id, recibo_numero, criado_em, valor, forma, observacao, registrado_por_nome, vendedor_nome')
        .single();
      if (repErr && sqlFaltando(repErr)) {
        return NextResponse.json({ ok: false, error: 'Banco desatualizado: rode o SQL do Bloco 246 (caixa por vendedor).' }, { status: 503 });
      }
      if (repErr) throw repErr;

      return NextResponse.json({
        ok: true,
        repasse: {
          id: String(rep.id),
          vendedorNome: rep.vendedor_nome,
          reciboNumero: Number(rep.recibo_numero || 0),
          criadoEm: rep.criado_em,
          valor: Number(rep.valor || 0),
          forma: String(rep.forma || 'DINHEIRO'),
          observacao: rep.observacao || null,
          registradoPorNome: rep.registrado_por_nome || null,
        },
      });
    }

    // ---------------- FECHAR (snapshot POR vendedor) — ADMIN ----------------
    // Regra do caixa do Deivid (167), agora por vendedor: o FECHAR trava
    // SOMENTE o à vista (Dinheiro/Pix/Depósito) do vendedor — os boletos a
    // prazo pendentes sobrevivem (só "zeram" quando o pagamento ocorrer).
    if (acao === 'FECHAR') {
      if (!isAdminSession(req)) {
        return NextResponse.json({ ok: false, error: 'Somente o admin fecha o caixa.' }, { status: 403 });
      }
      const vid = String(body.vendedorId || '');
      if (!UUID_RE.test(vid)) return NextResponse.json({ ok: false, error: 'Vendedor invalido.' }, { status: 400 });
      const { data: u, error: uErr } = await supabase.from('app_users').select('nome').eq('id', vid).limit(1).maybeSingle();
      if (uErr || !u) return NextResponse.json({ ok: false, error: 'Vendedor nao encontrado.' }, { status: 404 });
      const vnome = String((u as any).nome || '');

      const probeFec = await supabase.from('caixa_fechamentos_vendedor').select('id').limit(1);
      if (probeFec.error && sqlFaltando(probeFec.error)) {
        return NextResponse.json({ ok: false, error: 'Banco desatualizado: rode o SQL do Bloco 246 (caixa por vendedor).' }, { status: 503 });
      }
      if (probeFec.error) throw probeFec.error;

      // Backfill ANTES de fechar: o snapshot precisa bater com o real
      await backfillVendedor(supabase, vid, vnome);

      const q = (limite: number, comRecibo: boolean) => {
        const sel = comRecibo
          ? 'id, criado_em, origem, sale_id, cliente, vendedor, metodo, valor, detalhe, usuario_nome, recibo_numero'
          : 'id, criado_em, origem, sale_id, cliente, vendedor, metodo, valor, detalhe, usuario_nome';
        return supabase
          .from('caixa_pagamentos')
          .select(sel)
          .is('fechamento_id', null)
          .in('metodo', ['DINHEIRO', 'PIX', 'DEPOSITO'])
          .or(filtroVendedor(vid, vnome))
          .order('criado_em', { ascending: true })
          .limit(limite);
      };
      let { data: rows, error: rowsErr } = await q(5000, reciboIndOkCache !== false);
      if (rowsErr && erroColunaFaltando(rowsErr) && reciboIndOkCache !== false) {
        reciboIndOkCache = false;
        ({ data: rows, error: rowsErr } = await q(5000, false));
      }
      if (rowsErr && erroColunaFaltando(rowsErr) && vendedorIdOkCache !== false) {
        vendedorIdOkCache = false;
        ({ data: rows, error: rowsErr } = await supabase
          .from('caixa_pagamentos')
          .select('id, criado_em, origem, sale_id, cliente, vendedor, metodo, valor, detalhe, usuario_nome')
          .is('fechamento_id', null)
          .in('metodo', ['DINHEIRO', 'PIX', 'DEPOSITO'])
          .eq('vendedor', vnome)
          .order('criado_em', { ascending: true })
          .limit(5000));
      }
      if (rowsErr) throw rowsErr;

      const trava = ((rows || []) as any[]);
      const totais = { dinheiro: 0, pix: 0, deposito: 0, total: 0 };
      for (const p of trava) {
        const v = Number(p.valor || 0);
        const m = String(p.metodo || '').toUpperCase();
        if (m === 'DINHEIRO') totais.dinheiro += v;
        else if (m === 'PIX') totais.pix += v;
        else if (m === 'DEPOSITO') totais.deposito += v;
      }
      totais.dinheiro = round2(totais.dinheiro);
      totais.pix = round2(totais.pix);
      totais.deposito = round2(totais.deposito);
      totais.total = round2(totais.dinheiro + totais.pix + totais.deposito);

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
          total_deposito: totais.deposito,
          total_geral: totais.total,
          qtde_pagamentos: trava.length,
          observacao,
          // Snapshot rastreável — SOMENTE o à vista travado (boletos ficam)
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
        return NextResponse.json({ ok: false, error: 'Banco desatualizado: rode o SQL do Bloco 246 (caixa por vendedor).' }, { status: 503 });
      }
      if (fErr) throw fErr;

      // Prende SOMENTE o à vista DO VENDEDOR (boletos pendentes continuam)
      const upd = supabase
        .from('caixa_pagamentos')
        .update({ fechamento_id: fech.id })
        .is('fechamento_id', null)
        .in('metodo', ['DINHEIRO', 'PIX', 'DEPOSITO'])
        .or(filtroVendedor(vid, vnome));
      const { error: upErr } = await upd;
      if (upErr && erroColunaFaltando(upErr) && vendedorIdOkCache !== false) {
        vendedorIdOkCache = false;
        const { error: upErr2 } = await supabase
          .from('caixa_pagamentos')
          .update({ fechamento_id: fech.id })
          .is('fechamento_id', null)
          .in('metodo', ['DINHEIRO', 'PIX', 'DEPOSITO'])
          .eq('vendedor', vnome);
        if (upErr2) throw upErr2;
      } else if (upErr) {
        throw upErr;
      }

      // Aviso dos boletos que sobreviveram ao fechamento
      let pendQ = supabase
        .from('caixa_pagamentos')
        .select('valor')
        .is('fechamento_id', null)
        .eq('metodo', 'BOLETO');
      const { data: pendRows, error: pendErr } = vendedorIdOkCache === false
        ? await pendQ.eq('vendedor', vnome)
        : await pendQ.or(filtroVendedor(vid, vnome));
      const pendentes = pendErr ? [] : pendRows || [];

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
          deposito: totais.deposito,
          total: totais.total,
          fechadoPorNome: nomeAdmin,
        },
        boletosPendentes: {
          qtde: pendentes.length,
          valor: round2(pendentes.reduce((a: number, b: any) => a + Number(b.valor || 0), 0)),
        },
      });
    }

    return NextResponse.json({ ok: false, error: 'Acao desconhecida.' }, { status: 400 });
  } catch (e: any) {
    console.error('[api/caixa-vendedor][POST] erro:', e?.message);
    return NextResponse.json({ ok: false, error: 'Erro no caixa do vendedor. Tente novamente.' }, { status: 500 });
  }
}
