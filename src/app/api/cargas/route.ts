import { NextRequest, NextResponse } from 'next/server';
import { getServiceClient, isServerSupabaseConfigured, devBridge } from '@/lib/serverSupabase';
import { sessionFromRequest } from '@/lib/session';
// BLOCO 276 (regra do dono): todo movimento de carga fica no kardex — a casa
// SAI quando a van carrega e VOLTA quando a carga diminui, com rastro.
import { kardexLog } from '@/lib/kardexLog';
// BLOCO 283: carga PENDENTE desconta o central NO ENVIO + substituição de pendências
import { cancelarPendenciasAbertas, gravarPendenciaCarga, sondarColunasCasa } from '@/lib/cargaPendente';

/**
 * BLOCO 217 — POST /api/cargas (unifica o fluxo do Bloco 29 sem MODO)
 * A regra de ESTOQUE 1/ESTOQUE 2 (COM_NF | SEM_NF) foi REMOVIDA: existe UM
 * só saldo — o ESTOQUE CENTRAL (products.estoque_principal) — que abastece
 * a van (pronta entrega) e o próprio central (pré-venda).
 *
 * body: { vendedorId, itens: [{produtoId|produtoid, quantidade}], acao }
 *   acao 'APLICAR'   -> aplica AGORA: calcula o DELTA da van (desejado - atual),
 *                       move CASA no estoque central e substitui a carga.
 *   acao 'PENDENTE'  -> BLOCO 283: o central DESCONTA o delta NO ENVIO (regra do
 *                       dono: "toda vez que carrega na van tem que descontar do
 *                       estoque central") e grava cargas_pendentes com o rastro
 *                       (casa_baixada + casa_delta); o ACEITE em /api/cargas/aceitar
 *                       NÃO move o central de novo — só consolida a van.
 *
 * BLOCO 283 (substituição de pendências): enviar/aplicar uma carga NOVA cancela
 * as pendências abertas anteriores do vendedor e DEVOLVE ao central o que elas
 * debitaram — o central sempre reflete o ÚLTIMO estado desejado da van.
 *
 * Regras do dono:
 * - CASA SEM SALDO SUFICIENTE -> 409 com a lista do que falta.
 * - So ADMIN carrega.
 */

interface ItemPayload { produtoId?: string; produtoid?: string; quantidade?: number; }

export async function POST(req: NextRequest) {
  if (!isServerSupabaseConfigured()) {
    const bridged = await devBridge(req);
    if (bridged) return bridged;
    return NextResponse.json({ ok: false, erro: 'Servidor nao configurado.' }, { status: 503 });
  }

  const session = sessionFromRequest(req);
  if (!session) {
    return NextResponse.json({ ok: false, erro: 'Sessao expirada. Entre novamente.' }, { status: 401 });
  }
  if (session.perfil !== 'ADMIN') {
    return NextResponse.json({ ok: false, erro: 'Somente o admin carrega a van.' }, { status: 403 });
  }

  const body = await req.json().catch(() => null);
  if (!body) return NextResponse.json({ ok: false, erro: 'Payload invalido.' }, { status: 400 });

  const vendedorId = String(body.vendedorId || '');
  const acao = String(body.acao || '').toUpperCase() === 'PENDENTE' ? 'PENDENTE' : 'APLICAR';
  const rawItens: ItemPayload[] = Array.isArray(body.itens) ? body.itens : [];

  if (!vendedorId || rawItens.length === 0) {
    return NextResponse.json({ ok: false, erro: 'Carga vazia (vendedor ou itens ausentes).' }, { status: 400 });
  }

  const itens = rawItens
    .map(i => ({
      produtoId: String(i.produtoId || i.produtoid || ''),
      quantidade: Math.max(0, Math.floor(Number(i.quantidade) || 0)),
    }))
    .filter(i => i.produtoId);

  if (itens.length === 0) {
    return NextResponse.json({ ok: false, erro: 'Itens da carga invalidos.' }, { status: 400 });
  }

  try {
    const supabase = getServiceClient();

    // BLOCO 75/217: a casa é UNICA — o ESTOQUE CENTRAL (estoque_principal).
    const colCasa = 'estoque_principal';

    // ---------- ACAO PENDENTE: BLOCO 283 — o central desconta NO ENVIO ----------
    if (acao === 'PENDENTE') {
      // Substituição: pendências abertas anteriores são canceladas e o que elas
      // debitaram do central é DEVOLVIDO (o novo envio reflete a carga atual).
      await cancelarPendenciasAbertas(supabase, vendedorId, 'carga pendente substituída (novo envio)');

      // Delta = desejado (van) - atual (van): delta>0 tira de casa; delta<0 devolve.
      const { data: cargaAtual, error: cargaErr } = await supabase
        .from('cargas').select('produto_id, quantidade').eq('vendedor_id', vendedorId);
      if (cargaErr) throw cargaErr;
      const atualMap = new Map<string, number>((cargaAtual || []).map((c: any) => [c.produto_id, Number(c.quantidade) || 0]));

      const idsP = [...new Set(itens.map(i => i.produtoId))];
      const { data: prodsP, error: prodErrP } = await supabase
        .from('products').select('id, nome, estoque_principal').in('id', idsP);
      if (prodErrP) throw prodErrP;
      const prodMapP = new Map<string, any>((prodsP || []).map((p: any) => [p.id, p]));

      const deltasP: { produtoId: string; delta: number }[] = [];
      const faltasP: { produto: string; falta: number }[] = [];
      for (const i of itens) {
        const atual = atualMap.get(i.produtoId) ?? 0;
        const delta = i.quantidade - atual;
        if (delta === 0) continue;
        const p = prodMapP.get(i.produtoId);
        if (!p) return NextResponse.json({ ok: false, erro: 'Produto nao encontrado no cadastro.' }, { status: 404 });
        if (delta > 0) {
          const casaSaldo = Number(p[colCasa] ?? 0);
          if (casaSaldo < delta) {
            faltasP.push({ produto: p.nome || i.produtoId, falta: delta - casaSaldo });
          }
        }
        deltasP.push({ produtoId: i.produtoId, delta });
      }
      if (faltasP.length > 0) {
        const lista = faltasP.map(f => `${f.produto} (falta ${f.falta})`).join(', ');
        return NextResponse.json({ ok: false, erro: `ESTOQUE TOTAL INSUFICIENTE: ${lista}. Fa a entrada primeiro.` }, { status: 409 });
      }

      // BLOCO 283: movimento da CASA no ENVIO (não no aceite) — kardex origem CARGA
      // BLOCO 284 (correção da dupla baixa): o desconto NO ENVIO só acontece
      // quando as colunas do rastro existem (SQL 283 rodado). Sem rastro, a
      // pendência sai LEGADA e o ACEITE antigo desconta — se o envio também
      // descontasse, o central perderia 2x a carga (era o "estoque sumindo do
      // nada" mesmo depois do deploy: envio + aceite ambos debitavam).
      const rastroOk = await sondarColunasCasa(supabase);
      if (!rastroOk) {
        const gravL = await gravarPendenciaCarga(supabase, vendedorId, itens.map(i => ({ produtoid: i.produtoId, quantidade: i.quantidade })), {});
        if (!gravL.ok) {
          return NextResponse.json({ ok: false, erro: 'Erro ao gravar a carga pendente.', detalhe: gravL.erro }, { status: 500 });
        }
        return NextResponse.json({ ok: true, acao, casaBaixada: false, legado: true });
      }

      for (const d of deltasP) {
        if (d.delta === 0) continue;
        const p = prodMapP.get(d.produtoId);
        const novo = Math.max(0, Number(p[colCasa] ?? 0) - d.delta);
        const { error: e2 } = await supabase.from('products').update({ [colCasa]: novo }).eq('id', d.produtoId);
        if (e2) throw e2;
      }
      await kardexLog(supabase, deltasP
        .filter(d => d.delta !== 0)
        .map(d => ({
          produtoId: d.produtoId,
          tipo: d.delta > 0 ? 'SAIDA' : 'ENTRADA',
          origem: 'CARGA',
          quantidade: Math.abs(d.delta),
          referencia: `van ${String(vendedorId).slice(0, 8)} (carga pendente enviada)`,
        })));

      // Grava a pendência com o RASTRO do que foi debitado (casa_baixada + casa_delta)
      // para poder devolver EXATAMENTE no cancelamento/recusa.
      const casaDelta: Record<string, number> = {};
      for (const d of deltasP) {
        if (d.delta !== 0) casaDelta[d.produtoId] = d.delta;
      }
      const grav = await gravarPendenciaCarga(
        supabase,
        vendedorId,
        itens.map(i => ({ produtoid: i.produtoId, quantidade: i.quantidade })),
        casaDelta,
      );
      if (!grav.ok) {
        // BLOCO 284: gravação do rastro falhou DEPOIS do desconto — devolve o
        // que foi debitado (undo) para nunca descontar sem rastro e reenvia no
        // formato legado (o aceite antigo desconta).
        console.error('[api/cargas] rastro da pendencia falhou apos o desconto — desfazendo:', grav.erro);
        for (const d of deltasP) {
          if (d.delta === 0) continue;
          const { data: pU } = await supabase.from('products').select('estoque_principal').eq('id', d.produtoId).maybeSingle();
          const atualU = Number((pU as Record<string, unknown> | null)?.estoque_principal ?? 0);
          await supabase.from('products').update({ [colCasa]: Math.max(0, atualU + d.delta) }).eq('id', d.produtoId);
        }
        await kardexLog(supabase, deltasP
          .filter(d => d.delta !== 0)
          .map(d => ({
            produtoId: d.produtoId,
            tipo: d.delta > 0 ? 'ENTRADA' : 'SAIDA',
            origem: 'CARGA',
            quantidade: Math.abs(d.delta),
            referencia: `van ${String(vendedorId).slice(0, 8)} (desconto do envio desfeito — rastro falhou)`,
          })));
        const gravL2 = await gravarPendenciaCarga(supabase, vendedorId, itens.map(i => ({ produtoid: i.produtoId, quantidade: i.quantidade })), {});
        if (!gravL2.ok) {
          return NextResponse.json({ ok: false, erro: 'Erro ao gravar a carga pendente.', detalhe: gravL2.erro }, { status: 500 });
        }
        return NextResponse.json({ ok: true, acao, casaBaixada: false, legado: true });
      }
      return NextResponse.json({ ok: true, acao, casaBaixada: true, legado: grav.legado });
    }

    // ---------- ACAO APLICAR: delta da van + movimento de casa ----------
    // BLOCO 283: pendências abertas anteriores são canceladas (e o que elas
    // debitaram é devolvido) ANTES do aplicar — a carga aplicada vira a verdade.
    await cancelarPendenciasAbertas(supabase, vendedorId, 'carga pendente cancelada (aplicar)');
    const { data: cargaAtual, error: cargaErr } = await supabase
      .from('cargas').select('produto_id, quantidade').eq('vendedor_id', vendedorId);
    if (cargaErr) throw cargaErr;
    const atualMap = new Map<string, number>((cargaAtual || []).map((c: any) => [c.produto_id, Number(c.quantidade) || 0]));

    const ids = [...new Set(itens.map(i => i.produtoId))];
    // BLOCO 75: casa unica = Estoque Total
    const { data: prods, error: prodErr } = await supabase
      .from('products').select(`id, nome, estoque_principal`).in('id', ids);
    if (prodErr) throw prodErr;
    const prodMap = new Map<string, any>((prods || []).map((p: any) => [p.id, p]));

    // Delta por produto: desejado (van) - atual (van). Delta>0 tira de casa; delta<0 devolve.
    const deltas: { produtoId: string; delta: number }[] = [];
    const faltas: { produto: string; falta: number }[] = [];
    for (const i of itens) {
      const atual = atualMap.get(i.produtoId) ?? 0;
      const delta = i.quantidade - atual;
      if (delta === 0) continue;
      const p = prodMap.get(i.produtoId);
      if (!p) return NextResponse.json({ ok: false, erro: 'Produto nao encontrado no cadastro.' }, { status: 404 });
      if (delta > 0) {
        const casaSaldo = Number(p[colCasa] ?? 0);
        if (casaSaldo < delta) {
          faltas.push({ produto: p.nome || i.produtoId, falta: delta - casaSaldo });
        }
      }
      deltas.push({ produtoId: i.produtoId, delta });
    }
    if (faltas.length > 0) {
      const lista = faltas.map(f => `${f.produto} (falta ${f.falta})`).join(', ');
      return NextResponse.json({ ok: false, erro: `ESTOQUE TOTAL INSUFICIENTE: ${lista}. Fa a entrada primeiro.` }, { status: 409 });
    }

    // Move casa (Estoque Total) — update direto server-side (1 admin, janela de corrida irrelevante)
    // BLOCO 276: delta>0 = a casa ABASTECE a van (SAIDA); delta<0 = sobra da van
    // devolve para a casa (ENTRADA). Tudo registrado no kardex origem CARGA.
    for (const d of deltas) {
      if (d.delta === 0) continue;
      const p = prodMap.get(d.produtoId);
      const novo = Math.max(0, Number(p[colCasa] ?? 0) - d.delta);
      const { error: e2 } = await supabase.from('products').update({ [colCasa]: novo }).eq('id', d.produtoId);
      if (e2) throw e2;
    }
    await kardexLog(supabase, deltas
      .filter(d => d.delta !== 0)
      .map(d => ({
        produtoId: d.produtoId,
        tipo: d.delta > 0 ? 'SAIDA' : 'ENTRADA',
        origem: 'CARGA',
        quantidade: Math.abs(d.delta),
        referencia: `van ${String(vendedorId).slice(0, 8)}`,
      })));

    // Substitui a carga da van pelo estado desejado
    const { error: delErr } = await supabase.from('cargas').delete().eq('vendedor_id', vendedorId);
    if (delErr) throw delErr;
    const rows = itens.filter(i => i.quantidade > 0).map(i => ({
      vendedor_id: vendedorId,
      produto_id: i.produtoId,
      quantidade: i.quantidade,
    }));
    if (rows.length > 0) {
      const { error: insErr } = await supabase.from('cargas').insert(rows);
      if (insErr) throw insErr;
    }

    return NextResponse.json({ ok: true, acao });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error('[api/cargas] erro:', msg);
    return NextResponse.json({ ok: false, erro: 'Erro ao gravar a carga. Tente novamente.', detalhe: msg }, { status: 500 });
  }
}
