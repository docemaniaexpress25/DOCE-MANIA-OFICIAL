import { NextRequest, NextResponse } from 'next/server';
import { getServiceClient, isServerSupabaseConfigured, devBridge } from '@/lib/serverSupabase';
import { sessionFromRequest } from '@/lib/session';
import { comissaoPvDeItens } from '@/lib/comissaoPv';
import { hasModoVendaColumn, hasSalesBoletosTable } from '@/lib/serverSchema';
// BLOCO 276 (regra do dono): a reserva da pré-venda fica no kardex (origem
// PRE_VENDA) — a baixa acontece NO ATO da finalização e é rastreada.
import { kardexLog } from '@/lib/kardexLog';

/**
 * POST /api/pre-venda/venda
 * Cria um PEDIDO de pre-venda (vendedor trabalha com o estoque principal,
 * entrega acontece depois na FILA CONTINUA — Bloco 13).
 *
 * - Exige sessao (Bearer token): o vendedor_id vem SEMPRE da sessao.
 * - NAO baixa a carga da van (diferente do RPC processar_venda_v2).
 * - BLOCO 88: RESERVA o estoque principal NA HORA do registro (estoque_baixado
 *  =true na venda) — a entrega NAO baixa de novo (guard do RPC).
 * - A venda nasce tipo_venda='PRE_VENDA', entrega_status='PENDENTE',
 *   status_pagamento='PENDENTE' (pagamento coletado na entrega).
 *
 * BLOCO 13:
 * - trocas: anotacao livre do vendedor (sai impressa no cupom)
 * - condicao: 'AVISTA' (DINHEIRO|PIX) ou 'APRAZO' (DINHEIRO|PIX|BOLETO)
 *   -> regra do dono: a vista nao tem boleto; a prazo aceita boleto
 * - vencimento: data para a prazo (opcional; default = +7 dias)
 * - avisos: estoque principal insuficiente NAO bloqueia o pedido, mas volta
 *   como aviso para o vendedor conferir.
 */

interface ItemPayload { produtoId?: string; produtoid?: string; quantidade?: number; precoVenda?: number; precovenda?: number; }

const TZ = 'America/Sao_Paulo';
const OFF = '-03:00';

export async function POST(req: NextRequest) {
  if (!isServerSupabaseConfigured()) {
    const bridged = await devBridge(req);
    if (bridged) return bridged;
    return NextResponse.json({ ok: false, error: 'Servidor nao configurado.' }, { status: 503 });
  }

  const session = sessionFromRequest(req);
  if (!session) {
    return NextResponse.json({ ok: false, error: 'Sessao expirada. Entre novamente.' }, { status: 401 });
  }
  // So VENDEDOR (e admin, se preciso) geram pre-venda. Entregador/secretario nao vendem.
  if (session.perfil === 'ENTREGADOR' || session.perfil === 'SECRETARIO') {
    return NextResponse.json({ ok: false, error: 'Somente vendedores registram pre-vendas.' }, { status: 403 });
  }

  try {
    const body = await req.json();
    const clientId = String(body.clientId || '');
    const rawItens: ItemPayload[] = Array.isArray(body.itens) ? body.itens : [];
    const valorTotal = Number(body.valorTotal);

    if (!clientId || rawItens.length === 0) {
      return NextResponse.json({ ok: false, error: 'Pedido vazio.' }, { status: 400 });
    }
    if (!isFinite(valorTotal) || valorTotal <= 0) {
      return NextResponse.json({ ok: false, error: 'Valor total invalido.' }, { status: 400 });
    }

    const itens = rawItens.map(i => ({
      produtoId: String(i.produtoId || i.produtoid || ''),
      quantidade: Number(i.quantidade || 0),
      precoVenda: Number(i.precoVenda ?? i.precovenda ?? 0),
    })).filter(i => i.produtoId && i.quantidade > 0 && i.precoVenda >= 0);

    if (itens.length === 0) {
      return NextResponse.json({ ok: false, error: 'Itens do pedido invalidos.' }, { status: 400 });
    }

    // ---------- Forma de pagamento combinada (regra do dono) ----------
    // A VISTA: DINHEIRO | PIX        A PRAZO: DINHEIRO | PIX | BOLETO
    const condicaoRaw = String((body as any).condicao || '').toUpperCase();
    const condicao = condicaoRaw === 'APRAZO' ? 'APRAZO' : 'AVISTA';
    // BLOCO 27 (ROTA 2): pagoNaVisita = cliente JA PAGOU na visita (a vista no
    // wizard) — o pedido nasce PAGO e a entrega nao cobra nada.
    const pagoNaVisita = (body as any).pagoNaVisita === true && condicao === 'AVISTA';
    const formasValidas = condicao === 'APRAZO' ? ['DINHEIRO', 'PIX', 'BOLETO', 'CHEQUE'] : ['DINHEIRO', 'PIX'];
    const metodoRaw = String((body as any).formaPagamento ?? (body as any).metodoEntrega ?? '').toUpperCase();
    const forma = formasValidas.includes(metodoRaw) ? metodoRaw : 'DINHEIRO';

    // Vencimento: a prazo usa a data escolhida (default +7 dias); a vista = hoje
    let vencimentoIso: string;
    if (condicao === 'APRAZO') {
      const vRaw = String((body as any).vencimento || '');
      const vDate = vRaw ? new Date(`${vRaw}T23:59:59${OFF}`) : null;
      if (vDate && isFinite(vDate.getTime())) {
        vencimentoIso = vDate.toISOString();
      } else {
        const d = new Date();
        d.setDate(d.getDate() + 7);
        const dStr = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
        vencimentoIso = new Date(`${dStr}T23:59:59${OFF}`).toISOString();
      }
    } else {
      const dayStr = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
      vencimentoIso = new Date(`${dayStr}T23:59:59${OFF}`).toISOString();
    }

    // Trocas: texto livre do vendedor (impresso no cupom)
    const trocas = String((body as any).trocas || '').trim().slice(0, 500) || null;
    // BLOCO 98: valor das trocas em R$ PRECO DE CUSTO (a entrega devolve
    // produtos que fechem esse valor). Informativo — nao e desconto.
    const tvNum = Number((body as any).trocasValor);
    const trocasValor = isFinite(tvNum) && tvNum > 0 ? Math.round(tvNum * 100) / 100 : null;

    const supabase = getServiceClient();

    // ---------- BLOCO 44: validação + ANTI-DUPLICAÇÃO em UMA onda paralela ----------
    // A demora para finalizar era a cascata de roundtrips ao Supabase (cliente ->
    // 2 sondas -> insert -> itens -> aviso -> comissão, tudo SEQUENCIAL). Agora a
    // validação do cliente, as sondas de schema e a checagem de pedido duplicado
    // saem juntas — uma única latência de rede.
    const sessentaAtras = new Date(Date.now() - 60_000).toISOString();
    const [clientRes, sondas, dedupRes] = await Promise.all([
      supabase.from('clients').select('id').eq('id', clientId).limit(1).maybeSingle(),
      // BLOCO 217: sonda hasEstoquesNotaColumns REMOVIDA com a regra do estoque 1/2
      hasModoVendaColumn(),
      // ANTI-DUPLICAÇÃO: pedido idêntico do MESMO vendedor para o MESMO cliente
      // com o MESMO valor registrado há menos de 60s = duplo clique / retry depois
      // da demora / recarregou a tela achando que travou. Devolve o existente
      // em vez de criar outro (o vendedor NUNCA grava o mesmo pedido 2x).
      supabase.from('sales')
        .select('id, valor_total, valor_pago, metodo_pagamento, detalhe_pagamento, status_pagamento, data_venda, data_vencimento, tipo_venda, entrega_status, trocas')
        .eq('vendedor_id', session.sub)
        .eq('client_id', clientId)
        .eq('valor_total', valorTotal)
        .eq('tipo_venda', 'PRE_VENDA')
        .eq('entrega_status', 'PENDENTE')
        .gte('data_venda', sessentaAtras)
        .order('data_venda', { ascending: false })
        .limit(1)
        .maybeSingle(),
    ]);
    const client = clientRes.data;
    if (clientRes.error) throw clientRes.error;
    if (!client) return NextResponse.json({ ok: false, error: 'Cliente nao encontrado.' }, { status: 404 });
    // BLOCO 217: temEstoquesNota saiu — o aviso consulta sempre o ESTOQUE CENTRAL
    const temModoVenda = sondas;
    if (dedupRes.data) {
      // -----------------------------------------------------------------
      // BLOCO 212 (dedup engolia pedido DIFERENTE): o casamento por
      // vendedor+cliente+VALOR em 60s também casa com um pedido novo e
      // legítimo que só tem o MESMO total (itens diferentes!) — os itens do
      // carrinho novo nunca eram gravados e a entrega saia com o pedido
      // antigo. Agora o dedup só aceita quando os ITENS batem (produto +
      // quantidade + preço). Não bater = pedido de verdade, grava normal.
      // -----------------------------------------------------------------
      const { data: itensDedup } = await supabase
        .from('sale_items')
        .select('product_id, quantidade, preco_venda')
        .eq('sale_id', String(dedupRes.data.id));
      const qtds = (rows: Record<string, unknown>[]) => {
        const m = new Map<string, string>();
        for (const r of rows) {
          const k = `${String(r.product_id)}|${Number(r.quantidade)}|${Number(r.preco_venda)}`;
          m.set(k, String((m.get(k) || 0) + 1));
        }
        return m;
      };
      const pedidos = (itens || []).map(i => ({ product_id: i.produtoId, quantidade: i.quantidade, preco_venda: i.precoVenda }));
      const mOld = qtds((itensDedup as Record<string, unknown>[]) || []);
      const mNew = qtds(pedidos as unknown as Record<string, unknown>[]);
      const itensIguais = mOld.size === mNew.size && [...mOld].every(([k, v]) => mNew.get(k) === v);
      if (itensIguais) {
        console.log('[api/pre-venda/venda] dedup: pedido identico de menos de 60s — devolvendo o existente', dedupRes.data.id);
        return NextResponse.json({ ok: true, sale: dedupRes.data, dedup: true });
      }
      console.log('[api/pre-venda/venda] dedup recusado (itens diferentes) — gravando pedido novo', { valorTotal, antigo: dedupRes.data.id });
    }

    const etiquetaCond = condicao === 'APRAZO' ? 'A PRAZO' : 'A VISTA';

    // ---------- BLOCO 29 (ROTA 2): modo do atendimento ----------
    // NFE | NFCE -> pedido usa o ESTOQUE COM NF | CUPOM -> ESTOQUE SEM NF.
    // Gravado em sales.modo_nota (quando o SQL do bloco 29 ja rodou) e a baixa
    // da entrega cai na coluna certa (baixar_estoque_principal v2).
    const modoRaw = String((body as any).modo || '').toUpperCase();
    const modo = ['NFE', 'NFCE', 'CUPOM'].includes(modoRaw) ? modoRaw : null;

    // BLOCO 27/29: intencao de nota gravada no detalhe (escritorio enxerga).
    // Com modo do atendimento (rota 2), o modo manda; sem modo, notaIntencao legada.
    const notaIntencaoRaw = modo ?? String((body as any).notaIntencao || '').toUpperCase();
    const notaTxt = notaIntencaoRaw === 'NFE'
      ? ' | COM NOTA: NF-e'
      : notaIntencaoRaw === 'NFCE'
        ? ` | COM NOTA: NFC-e${(body as any).nfcCpf ? ` (CPF ${String((body as any).nfcCpf).slice(0, 20)})` : ''}`
        : '';

    const formaLabel = forma === 'PIX' ? 'PIX' : forma === 'BOLETO' ? 'BOLETO' : forma === 'CHEQUE' ? 'CHEQUE' : 'DINHEIRO';

    // ---------------------------------------------------------------
    // BLOCO 199 (BOLETO DUPLICO — rota 5): divisão do a prazo no BOLETO em
    // 2 boletos que JUNTOS fecham o valor (ex.: 1º em 7 dias com parte do
    // valor e o restante no 2º em 14 dias — ou dividido por 2). Lido aqui
    // para: (1) o detalhe do pedido mostrar a divisão e (2) gravar as
    // parcelas depois que a venda existir (source da verdade da cobrança).
    // ---------------------------------------------------------------
    const bruto2 = Array.isArray((body as any).boletos2) ? (body as any).boletos2 : [];
    const detalheBoletos2 = condicao === 'APRAZO' && forma === 'BOLETO' && bruto2.length >= 2
      ? ` — BOLETO 2x: ${bruto2.slice(0, 4).map((b: Record<string, unknown>) => `R$ ${(Number(b.valor) || 0).toFixed(2)} em ${String(b.vencimento || '').slice(0, 10).split('-').reverse().join('/')}`).join(' + ')}`
      : '';

    const basePayload: any = pagoNaVisita
      ? {
          vendedor_id: session.sub,
          client_id: clientId,
          valor_total: valorTotal,
          valor_pago: valorTotal,
          metodo_pagamento: forma === 'PIX' ? 'PIX' : 'DINHEIRO',
          detalhe_pagamento: `PAGO NA VISITA pelo vendedor (${formaLabel}) — entrega sem cobranca${notaTxt}`,
          status_pagamento: 'PAGO',
          data_venda: new Date().toISOString(),
          tipo_venda: 'PRE_VENDA',
          entrega_status: 'PENDENTE',
        }
      : {
          vendedor_id: session.sub,
          client_id: clientId,
          valor_total: valorTotal,
          valor_pago: 0,
          metodo_pagamento: 'A_PRAZO',
          detalhe_pagamento: `PRE-VENDA — cobrar ${forma} na entrega (${etiquetaCond})${detalheBoletos2}${notaTxt}`,
          status_pagamento: 'PENDENTE',
          data_venda: new Date().toISOString(),
          data_vencimento: vencimentoIso,
          tipo_venda: 'PRE_VENDA',
          entrega_status: 'PENDENTE',
        };
    // Bloco 13 (colunas podem nao existir antes do SQL rodado) + Bloco 98 (trocas_valor)
    const bloco13: Record<string, unknown> = { trocas };
    if (trocasValor !== null) bloco13.trocas_valor = trocasValor;
    // BLOCO 187 (regra do dono): CPF/CNPJ do PAGADOR do boleto a prazo —
    // capturado na tela 6 do PDV (obrigatório) e gravado em sales.boleto_cpf
    // (SQL do bloco 187). Coluna ausente = cai no retry sem a coluna.
    const boletoCpfDig = String((body as any).boletoCpf || '').replace(/\D/g, '');
    if (boletoCpfDig) bloco13.boleto_cpf = boletoCpfDig;
    // BLOCO 29: modo do atendimento na venda (quando a coluna existe)
    if (modo && temModoVenda) (basePayload as any).modo_nota = modo;
    // BLOCO 134 (regra do dono: "não podemos esquecer de bater essa nota"):
    // pré-venda sem modo do atendimento mas COM intenção de NF-e/NFC-e também
    // grava modo_nota — o painel de NOTAS PENDENTES lê esta coluna primeiro.
    if (!modo && temModoVenda && ['NFE', 'NFCE'].includes(notaIntencaoRaw)) {
      (basePayload as any).modo_nota = notaIntencaoRaw;
    }
    let payload = { ...basePayload, ...bloco13 };

    // BLOCO 40: devolve modo_nota junto (o cupom do "Pedido Registrado!" mostra
    // o documento certo sem depender so do fallback do detalhe)
    const SEL_COLS = `id, valor_total, valor_pago, metodo_pagamento, detalhe_pagamento, status_pagamento, data_venda, data_vencimento, tipo_venda, entrega_status, trocas${temModoVenda ? ', modo_nota' : ''}`;

    // BLOCO 40: 'as unknown as Promise<any>' — select dinamico (modo_nota so
    // quando a coluna existe); o parser de tipos do supabase-js so infere com
    // string literal e cairia em GenericStringError
    let { data: sale, error: saleErr } = await (supabase
      .from('sales')
      .insert(payload)
      .select(SEL_COLS)
      .single() as unknown as Promise<any>);

    if (saleErr && /trocas|modo_nota|trocas_valor|boleto_cpf/i.test(saleErr.message || '')) {
      const semColunas: any = { ...basePayload, trocas, ...bloco13 };
      if (/modo_nota/i.test(saleErr.message || '')) delete (semColunas as any).modo_nota;
      if (/boleto_cpf/i.test(saleErr.message || '')) delete (semColunas as any).boleto_cpf;
      else if (/trocas_valor/i.test(saleErr.message || '')) { if (!/trocas/i.test(saleErr.message || '')) delete (semColunas as any).trocas; }
      else delete (semColunas as any).trocas;
      ({ data: sale, error: saleErr } = await supabase
        .from('sales')
        .insert(semColunas)
        .select('id, valor_total, valor_pago, metodo_pagamento, detalhe_pagamento, status_pagamento, data_venda, data_vencimento, tipo_venda, entrega_status')
        .single());
    }

    if (saleErr || !sale) {
      const code = (saleErr as any)?.code || '';
      console.error('[api/pre-venda/venda] insert sales falhou:', code, saleErr?.message);
      // Colunas do Bloco 5 ainda nao rodadas?
      if (code === '42703' || code === 'PGRST204') {
        return NextResponse.json({ ok: false, error: 'Banco desatualizado: rode o Bloco 5 do SQL (colunas de pre-venda).' }, { status: 503 });
      }
      // Falha de FK: cliente ou vendedor inexistente
      if (code === '23503') {
        return NextResponse.json({ ok: false, error: 'Registro invalido (cliente/vendedor nao encontrado). Atualize a tela e tente de novo.', detalhe: saleErr?.message }, { status: 400 });
      }
      return NextResponse.json({ ok: false, error: 'Erro ao gravar o pedido no banco.', detalhe: saleErr?.message }, { status: 500 });
    }

    const itemsRows = itens.map(i => ({
      sale_id: sale.id,
      produto_id: i.produtoId,
      // LEGADO: a tabela real tem product_id NOT NULL (o RPC processar_venda_v2
      // sempre preencheu as duas). Sem isso o insert dos itens falha (23502)
      // e o pedido fica orfao.
      product_id: i.produtoId,
      quantidade: i.quantidade,
      preco_venda: i.precoVenda,
    }));
    const { error: itemsErr } = await supabase.from('sale_items').insert(itemsRows);
    if (itemsErr) {
      // Nao deixa pedido orfao sem itens no banco
      console.error('[api/pre-venda/venda] insert sale_items falhou:', itemsErr.code, itemsErr.message);
      await supabase.from('sales').delete().eq('id', sale.id);
      return NextResponse.json({ ok: false, error: 'Erro ao gravar os itens do pedido.', detalhe: itemsErr.message }, { status: 500 });
    }

    // ---------------------------------------------------------------
    // BLOCO 199: GRAVAÇÃO das parcelas (a validação completa está aqui —
    // soma fecha o valor da venda, mínimo R$ 2,50 por boleto, datas AAAA-MM-DD).
    // Degradacao graciosa: SQL 199 pendente = pedido segue com boleto único.
    // ---------------------------------------------------------------
    if (condicao === 'APRAZO' && forma === 'BOLETO' && bruto2.length >= 2) {
      try {
        const saldo = Math.round((valorTotal - 0) * 100) / 100;
        const linhas = bruto2.slice(0, 4).map((b: Record<string, unknown>, idx: number) => ({
          sale_id: sale.id,
          seq: idx + 1,
          valor: Math.round((Number(b.valor) || 0) * 100) / 100,
          vencimento: String(b.vencimento || '').slice(0, 10),
          doc: String(b.doc || '').replace(/\D/g, '').slice(0, 20) || null,
          cep: String(b.cep || '').replace(/\D/g, '').slice(0, 8) || null,
          status: 'NAO_GERADO',
        }));
        const soma = Math.round(linhas.reduce((acc: number, l) => acc + l.valor, 0) * 100) / 100;
        const datasOk = linhas.every(l => /^\d{4}-\d{2}-\d{2}$/.test(l.vencimento));
        const minimosOk = linhas.every(l => l.valor >= 2.5);
        if (datasOk && minimosOk && Math.abs(soma - saldo) <= 0.02 && (await hasSalesBoletosTable())) {
          const { error: plErr } = await supabase.from('sales_boletos').insert(linhas);
          if (plErr) {
            console.warn('[api/pre-venda/venda] divisão dos 2 boletos não gravada (SQL 199?):', plErr.message);
          } else {
            console.log(`[api/pre-venda/venda] boleto duplico gravado — venda ${sale.id}: ${linhas.map(l => `R$ ${l.valor.toFixed(2)} em ${l.vencimento}`).join(' + ')}`);
          }
        } else if (!datasOk || !minimosOk || Math.abs(soma - saldo) > 0.02) {
          console.warn('[api/pre-venda/venda] divisão de boletos descartada (dados inconsistentes — segue boleto único):', { soma, saldo, datasOk, minimosOk });
        }
      } catch (e2: unknown) {
        // A divisão é OPCIONAL — nunca bloqueia o pedido
        console.warn('[api/pre-venda/venda] divisão dos boletos falhou:', (e2 as Error).message);
      }
    }

    // ---------- BLOCO 88: RESERVA DE ESTOQUE no registro do pedido (regra do dono) ----------
    // ANTES: a baixa so acontecia na ENTREGA — o vendedor vendia 15 un com 5
    // em estoque e o saldo real so ficava errado no fim da rota.
    // AGORA: o pedido RESERVA a quantidade na hora (subtrai do Estoque Total
    // no ato do registro) e grava estoque_baixado=true na venda. Com isso o
    // RPC baixar_estoque_principal da entrega vira NO-OP (guard de
    // idempotencia) — ninguem baixa duas vezes.
    // Sem estoque suficiente o pedido NAO e bloqueado (venda por encomenda
    // existe), mas volta o aviso "pediu X, tinha Y" — e o saldo negativo
    // aparece no ato, visivel pra todo mundo.
    // ---------- AVISO + PREVISAO de comissao (BLOCO 44: em PARALELO) ----------
    // BLOCO 21: previsão da comissão de PRÉ-VENDA — mesma regra que GERA a
    // comissão na entrega (lib/comissaoPv); a tela "Pedido Registrado!" mostra
    // ESTE valor (o browser recalculava com a % de PRONTA ENTREGA — errado).
    const avisos: { produto: string; solicitado: number; disponivel: number }[] = [];
    let comissaoPrevista: number | undefined;
    try {
      const prodIds = [...new Set(itens.map(i => i.produtoId))];
      const [prodsRes, prev] = await Promise.all([
        supabase.from('products').select('id, nome, estoque_principal').in('id', prodIds),
        comissaoPvDeItens(supabase, itens.map(i => ({ produto_id: i.produtoId, quantidade: i.quantidade, preco_venda: i.precoVenda }))).catch(() => 0),
      ]);
      const map: Record<string, any> = {};
      (prodsRes.data || []).forEach((p: any) => { map[p.id] = p; });
      for (const i of itens) {
        const p = map[i.produtoId];
        const disp = Number(p?.estoque_principal ?? 0);
        if (p && i.quantidade > disp) {
          avisos.push({ produto: p.nome || 'Produto', solicitado: i.quantidade, disponivel: disp });
        }
      }
      if (isFinite(prev) && prev > 0) comissaoPrevista = prev;

      // RESERVA: guarda o guard ANTES da baixa (se a baixa falhar, a entrega
      // ainda tem o RPC de plano B — mesmo comportamento de hoje).
      const { error: markErr } = await supabase.from('sales').update({ estoque_baixado: true }).eq('id', sale.id);
      if (!markErr) {
        const reservas = new Map<string, number>();
        for (const i of itens) reservas.set(i.produtoId, (reservas.get(i.produtoId) || 0) + i.quantidade);
        await Promise.all([...reservas].map(async ([pid, qtd]) => {
          const p = map[pid];
          if (!p) return;
          // -----------------------------------------------------------
          // BLOCO 212 (read-modify-write perdia reserva): dois vendedores
          // registrando o MESMO produto ao mesmo tempo liam o mesmo saldo e
          // gravavam `lido - qtd` — uma reserva se perdia (oversell
          // silencioso). Agora é CAS: grava CONDICIONAL ao saldo lido
          // (.eq('estoque_principal', atual)); se outro request mudou o
          // saldo no meio, re-le e tenta de novo (3x). NUNCA bloqueia a
          // venda: após 3 tentativas grava best-effort (comportamento de
          // antes), pois a venda por encomenda existe.
          // -----------------------------------------------------------
          let atual = Number(p.estoque_principal) || 0;
          for (let tent = 0; tent < 3; tent++) {
            const { data: ganhou } = await supabase.from('products').update({
              estoque_principal: Math.round((atual - qtd) * 10000) / 10000,
            })
              .eq('id', pid)
              .eq('estoque_principal', atual)
              .select('id');
            if (ganhou && (ganhou as unknown[]).length > 0) {
              // BLOCO 276: reserva (baixa do casa) registrada no kardex no ato
              await kardexLog(supabase, [{ produtoId: pid, tipo: 'SAIDA', origem: 'PRE_VENDA', quantidade: qtd, referencia: `venda ${String(sale.id).slice(0, 8)}` }]);
              return;
            }
            const { data: re } = await supabase.from('products').select('estoque_principal').eq('id', pid).maybeSingle();
            atual = Number((re as Record<string, unknown> | null)?.estoque_principal) || 0;
          }
          await supabase.from('products').update({ estoque_principal: Math.round((atual - qtd) * 10000) / 10000 }).eq('id', pid);
          // BLOCO 276: reserva best-effort (concorrência) também fica no kardex
          await kardexLog(supabase, [{ produtoId: pid, tipo: 'SAIDA', origem: 'PRE_VENDA', quantidade: qtd, referencia: `venda ${String(sale.id).slice(0, 8)} (concorrência)` }]);
          console.warn('[api/pre-venda/venda] reserva por CAS falhou 3x (concorrencia) — gravada best-effort:', pid);
        }));
      } else {
        // Guard falhou (rede/coluna): NAO reserva — a entrega faz a baixa
        // como sempre fez (degradacao graciosa, zero risco de sumir estoque).
        console.error('[api/pre-venda/venda] reserva NAO aplicada (marcacao falhou):', markErr.message);
      }
    } catch (eRes) {
      // reserva/aviso sao best-effort: nunca bloqueiam o pedido
      console.error('[api/pre-venda/venda] reserva de estoque falhou:', (eRes as any)?.message);
    }

    return NextResponse.json({ ok: true, sale, comissaoPrevista, avisos: avisos.length > 0 ? avisos : undefined });
  } catch (e: any) {
    console.error('[api/pre-venda/venda] erro:', e?.message);
    return NextResponse.json({ ok: false, error: 'Erro ao registrar o pedido. Tente novamente.', detalhe: e?.message }, { status: 500 });
  }
}
