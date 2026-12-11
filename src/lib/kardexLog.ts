import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * BLOCO 276 — KARDEX UNIVERSAL: TODO movimento de estoque do lado do servidor
 * fica registrado na tabela estoque_movimentos (BLOCO 108) com a ORIGEM.
 *
 * Regra do dono: nada mais "aparece do nada" no estoque — cada unidade que
 * volta (ou sai) tem rastro legível no painel Movimentações de Estoque.
 *
 * Linhas aceitas:
 *  { produtoId, tipo: 'ENTRADA'|'SAIDA'|'ESTORNO', origem: 'CARGA'|'PRE_VENDA'
 *    |'NAO_ENTREGUE'|'NOTA_CANCELADA'|'ESTORNO'|'PEDIDO_EDITADO'|'MANUAL'|'XML',
 *    quantidade, referencia?, custoUnitario? }
 *
 * Best-effort: kardex ausente (SQL 108 pendente) ou qualquer falha NUNCA
 * trava o fluxo de negócio (carga, venda, exclusão).
 */
export interface KardexLinha {
  produtoId: string;
  tipo: 'ENTRADA' | 'SAIDA' | 'ESTORNO';
  origem: 'CARGA' | 'PRE_VENDA' | 'NAO_ENTREGUE' | 'NOTA_CANCELADA' | 'ESTORNO' | 'PEDIDO_EDITADO' | 'MANUAL' | 'XML';
  quantidade: number;
  referencia?: string | null;
  custoUnitario?: number | null;
}

export async function kardexLog(
  db: SupabaseClient,
  linhas: KardexLinha[],
): Promise<void> {
  try {
    const rows = (linhas || [])
      .filter(l => l && l.produtoId && Number(l.quantidade) > 0)
      .map(l => ({
        produto_id: l.produtoId,
        tipo: l.tipo,
        origem: l.origem,
        referencia: (l.referencia || null) as string | null,
        quantidade: Number(l.quantidade),
        custo_unitario: l.custoUnitario ?? null,
      }));
    if (rows.length === 0) return;
    const { error } = await db.from('estoque_movimentos').insert(rows);
    if (error) {
      // 42P01/205 = tabela ausente (SQL 108 pendente) — silencioso de propósito
      console.warn('[kardex] movimento nao registrado:', error.message);
    }
  } catch (e) {
    console.warn('[kardex] falha best-effort:', (e as Error).message);
  }
}
