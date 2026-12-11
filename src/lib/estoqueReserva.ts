import type { SupabaseClient } from '@supabase/supabase-js';
import { kardexLog } from '@/lib/kardexLog';

/**
 * BLOCO 281 — RESERVA DO ESTOQUE CENTRAL NA FINALIZAÇÃO DA PRÉ-VENDA (regra do
 * dono): "vendeu na pré venda já desconta do estoque central — tem que ser na
 * hora que finaliza a pré venda e não na hora que entrega essa pré venda".
 *
 * Ponto ÚNICO de reserva usado pelas DUAS portas que criam pré-venda:
 *  - POST /api/pre-venda/venda          (vendedor finaliza o pedido no PDV)
 *  - POST /api/cliente/[codigo]/pedido  (pedido online pelo portal do cliente)
 *
 * Ordem de tentativa:
 *  1) RPC reservar_estoque_venda (SQL 276) — ATÔMICO no banco: marca
 *     estoque_baixado=true e subtrai o estoque_principal por sale_items numa
 *     única transação server-side (sem corrida de leitura/escrita), kardex
 *     incluso. O guard da venda impede dupla baixa (a entrega vira NO-OP).
 *  2) Sem o RPC (SQL 276 pendente ou resposta perdida) → fallback JS: confere o
 *     guard, marca estoque_baixado=true e subtrai por CAS (lê o saldo, grava
 *     condicional ao valor lido, 3 tentativas, best-effort no fim) + kardex
 *     origem PRE_VENDA — mesmo comportamento do BLOCO 88.
 *
 * NUNCA bloqueia o pedido (venda por encomenda existe): o retorno informa se a
 * reserva foi aplicada e por qual caminho, para o log do servidor.
 */

export interface ItemReserva { produtoId: string; quantidade: number; }

export interface ReservaResultado {
  ok: boolean;
  via?: 'rpc' | 'js';
  motivo?: string;
}

export async function reservarEstoquePreVenda(
  db: SupabaseClient,
  saleId: string,
  itens: ItemReserva[],
): Promise<ReservaResultado> {
  // Agrupa por produto (o mesmo produto pode entrar 2x no carrinho)
  const reservas = new Map<string, number>();
  for (const i of itens || []) {
    const q = Number(i.quantidade) || 0;
    if (i.produtoId && q > 0) reservas.set(i.produtoId, (reservas.get(i.produtoId) || 0) + q);
  }
  if (reservas.size === 0) return { ok: false, motivo: 'sem itens para reservar' };

  // -------------------------------------------------------------------
  // 1) RPC ATÔMICO (SQL 276) — guard estoque_baixado + subtração + kardex
  //    em UMA transação no banco. Nenhuma leitura prévia é necessária: o
  //    RPC lê os sale_items da venda direto da base (fonte da verdade).
  // -------------------------------------------------------------------
  try {
    const r = await db.rpc('reservar_estoque_venda', { p_sale_id: saleId });
    if (!r.error) {
      const j = (r.data || {}) as { ok?: boolean; reservado?: boolean; motivo?: string; erro?: string };
      if (j.ok && j.reservado === true) return { ok: true, via: 'rpc' };
      // guard "reserva ja ativa" = a reserva já existe → nada a fazer (nunca
      // subtrai de novo). Outro ok:false cai no fallback abaixo.
      if (j.ok && j.reservado === false && /ja ativa/i.test(String(j.motivo || ''))) {
        return { ok: true, via: 'rpc' };
      }
    }
  } catch { /* RPC ausente (SQL 276 pendente) ou rede → fallback JS */ }

  // -------------------------------------------------------------------
  // 2) FALLBACK JS — proteção ANTES de tocar o estoque: se o guard já está
  //    marcado, a reserva já aconteceu (ex.: RPC executou mas a resposta se
  //    perdeu) → NUNCA subtrai de novo.
  // -------------------------------------------------------------------
  try {
    const { data: eb } = await db.from('sales').select('estoque_baixado').eq('id', saleId).maybeSingle();
    if ((eb as Record<string, unknown> | null)?.estoque_baixado === true) {
      return { ok: true, via: 'rpc' };
    }
    // Marca o guard ANTES da baixa (mesma ordem do BLOCO 88): se a baixa
    // falhar, a entrega ainda tem o RPC baixar_estoque_principal de plano B.
    const { error: markErr } = await db.from('sales').update({ estoque_baixado: true }).eq('id', saleId);
    if (markErr) return { ok: false, motivo: `guard estoque_baixado: ${markErr.message}` };

    const { data: prods } = await db.from('products').select('id, estoque_principal').in('id', [...reservas.keys()]);
    const map: Record<string, { estoque_principal?: number | null }> = {};
    (prods || []).forEach((p: Record<string, unknown>) => { map[String(p.id)] = p as { estoque_principal?: number | null }; });

    const faltando: string[] = [];
    await Promise.all([...reservas].map(async ([pid, qtd]) => {
      const p = map[pid];
      if (!p) {
        // produto apagado do catálogo: não há linha para subtrair
        faltando.push(`${pid}: produto nao encontrado`);
        return;
      }
      // CAS: grava CONDICIONAL ao saldo lido; se outro request mudou o saldo
      // no meio, re-lê e tenta de novo (3x). NUNCA bloqueia a venda: após 3x
      // grava best-effort — o saldo negativo aparece no ato, visível para todos.
      let atual = Number(p.estoque_principal) || 0;
      for (let tent = 0; tent < 3; tent++) {
        const { data: ganhou } = await db.from('products').update({
          estoque_principal: Math.round((atual - qtd) * 10000) / 10000,
        })
          .eq('id', pid)
          .eq('estoque_principal', atual)
          .select('id');
        if (ganhou && (ganhou as unknown[]).length > 0) {
          await kardexLog(db, [{ produtoId: pid, tipo: 'SAIDA', origem: 'PRE_VENDA', quantidade: qtd, referencia: `venda ${String(saleId).slice(0, 8)}` }]);
          return;
        }
        const { data: re } = await db.from('products').select('estoque_principal').eq('id', pid).maybeSingle();
        atual = Number((re as Record<string, unknown> | null)?.estoque_principal) || 0;
      }
      await db.from('products').update({ estoque_principal: Math.round((atual - qtd) * 10000) / 10000 }).eq('id', pid);
      await kardexLog(db, [{ produtoId: pid, tipo: 'SAIDA', origem: 'PRE_VENDA', quantidade: qtd, referencia: `venda ${String(saleId).slice(0, 8)} (concorrência)` }]);
      console.warn('[estoqueReserva] reserva por CAS falhou 3x (concorrencia) — gravada best-effort:', pid);
    }));

    if (faltando.length > 0) return { ok: true, via: 'js', motivo: faltando.join('; ') };
    return { ok: true, via: 'js' };
  } catch (e) {
    // reserva é best-effort: nunca bloqueia o pedido
    return { ok: false, motivo: (e as Error)?.message || 'falha inesperada na reserva' };
  }
}
