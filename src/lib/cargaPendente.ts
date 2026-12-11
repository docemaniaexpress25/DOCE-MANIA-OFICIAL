import type { SupabaseClient } from '@supabase/supabase-js';
import { kardexLog } from '@/lib/kardexLog';

/**
 * BLOCO 283 — CARGA DA VAN DESCONTA O ESTOQUE CENTRAL NO ENVIO (regra do dono):
 * "entenda por favor que toda vez que carrega na van tem que descontar do
 * estoque central, se acaso for devolvido da van retornar ao estoque central".
 *
 * Furo corrigido: a carga enviada como PENDENTE (botao Sincronizar) nao tocava
 * o estoque central — o desconto so acontecia SE o vendedor clicasse em ACEITAR.
 * Vendedor pegou a mercadoria fisicamente e nao aceitou (offline, esqueceu) =>
 * estoque virtual: casa continua com o saldo, van carregada do nada (o caso do
 * amendoim japones: 140 no central, David carregou 120, central continuou 140).
 *
 * Regra nova:
 *  - ENVIAR carga (PENDENTE): o central DESCONTA o delta (desejado - van atual)
 *    NO MOMENTO DO ENVIO, kardex origem CARGA. A pendencia guarda o rastro do
 *    que foi debitado (casa_baixada=true + casa_delta jsonb) para poder devolver
 *    exatamente no cancelamento/recusa.
 *  - APLICAR carga: idem (ja fazia) + CANCELA pendencias abertas do vendedor
 *    (substituicao) devolvendo o que elas debitaram.
 *  - ACEITE do vendedor: quando casa_baixada=true, gravar a van SEM mover o
 *    central de novo (o desconto ja aconteceu no envio).
 *  - CANCELAR/RECUSAR pendencia: devolve ao central o que foi debitado.
 *
 * Compatibilidade: se o SQL 283 ainda nao rodou (colunas casa_baixada/casa_delta
 * ausentes), o insert/select volta ao formato LEGADO (sem as colunas) e o aceite
 * antigo desconta no aceite — nada quebra antes do dono rodar o SQL.
 */

export interface PendenciaCargaRow {
  id: string;
  vendedor_id: string;
  status: string;
  itens: { produtoid?: string; produtoId?: string; quantidade?: number }[];
  casa_baixada?: boolean | null;
  casa_delta?: Record<string, number> | null;
}

export interface DeltaCasa { produtoId: string; delta: number; }

// Cache por processo: colunas do SQL 283 existem? (como obsColCache do saleService)
let colunasCasaOk: boolean | null = null;

const COLUNAS_NOVAS = 'id, vendedor_id, status, itens, casa_baixada, casa_delta';
const COLUNAS_LEGADO = 'id, vendedor_id, status, itens';

function colunaAusente(msg: string): boolean {
  const m = String(msg || '').toLowerCase();
  return m.includes('casa_baixada') || m.includes('casa_delta') || m.includes('pgrst204') || m.includes('42703') || m.includes('could not find');
}

/**
 * BLOCO 284 — sonda as colunas do SQL 283 ANTES de mover o estoque central.
 * O envio PENDENTE só pode descontar o central SE conseguir gravar o rastro
 * (casa_baixada + casa_delta): sem rastro, o aceite antigo descontaria DE NOVO
 * (dupla baixa — o central perdia 2x a carga). Respeita o cache por processo.
 */
export async function sondarColunasCasa(db: SupabaseClient): Promise<boolean> {
  if (colunasCasaOk === true) return true;
  const { error } = await db
    .from('cargas_pendentes')
    .select('id, casa_baixada, casa_delta')
    .limit(1);
  if (!error) {
    colunasCasaOk = true;
    return true;
  }
  if (colunaAusente(error.message)) {
    colunasCasaOk = false;
    return false;
  }
  // erro de rede/permisso (cache true já teria retornado acima): FALSE por
  // seguranca — sem rastro garantido, o envio NÃO desconta (o aceite antigo
  // desconta; nunca dupla baixa)
  return false;
}

/** Le uma pendencia — tenta com as colunas novas (SQL 283), fallback legado. */
export async function lerPendenciaCarga(
  db: SupabaseClient,
  id: string,
): Promise<PendenciaCargaRow | null> {
  if (colunasCasaOk !== false) {
    const { data, error } = await db
      .from('cargas_pendentes')
      .select(COLUNAS_NOVAS)
      .eq('id', id)
      .maybeSingle();
    if (!error) {
      colunasCasaOk = true;
      return (data as unknown as PendenciaCargaRow) || null;
    }
    // PostgREST: coluna ausente (SQL 283 pendente) => cai no legado
    if (colunaAusente(error.message)) {
      colunasCasaOk = false;
    } else {
      throw new Error(error.message);
    }
  }
  const { data } = await db
    .from('cargas_pendentes')
    .select(COLUNAS_LEGADO)
    .eq('id', id)
    .maybeSingle();
  return (data as unknown as PendenciaCargaRow) || null;
}

/** Lista pendencias abertas (status PENDENTE) de um vendedor. */
export async function listarPendentesCarga(
  db: SupabaseClient,
  vendedorId: string,
): Promise<PendenciaCargaRow[]> {
  const cols = colunasCasaOk === false ? COLUNAS_LEGADO : COLUNAS_NOVAS;
  const { data, error } = await db
    .from('cargas_pendentes')
    .select(cols)
    .eq('vendedor_id', vendedorId)
    .eq('status', 'PENDENTE');
  if (error) {
    if (colunasCasaOk !== false && colunaAusente(error.message)) {
      colunasCasaOk = false;
      const { data: d2 } = await db
        .from('cargas_pendentes')
        .select(COLUNAS_LEGADO)
        .eq('vendedor_id', vendedorId)
        .eq('status', 'PENDENTE');
      return ((d2 || []) as unknown as PendenciaCargaRow[]) || [];
    }
    throw new Error(error.message);
  }
  return ((data || []) as unknown as PendenciaCargaRow[]) || [];
}

/** Normaliza o casa_delta jsonb ({ produtoId: deltaAssinado }) em lista segura. */
export function normalizarCasaDelta(casaDelta: unknown): DeltaCasa[] {
  if (!casaDelta || typeof casaDelta !== 'object') return [];
  const out: DeltaCasa[] = [];
  for (const [pid, d] of Object.entries(casaDelta as Record<string, unknown>)) {
    const delta = Number(d);
    if (pid && Number.isFinite(delta) && delta !== 0) out.push({ produtoId: pid, delta });
  }
  return out;
}

/**
 * DESFAZ no estoque central o movimento feito no envio da pendencia
 * (casa_delta assinado): delta>0 o central PERDEU qtd no envio => devolve;
 * delta<0 o central GANHOU qtd no envio (sobra devolvida) => desconta de volta.
 * Kardex origem CARGA com a referencia do cancelamento.
 * Retorna as unidades devolvidas ao central (positivo = entrou).
 */
export async function desfazerCasaDelta(
  db: SupabaseClient,
  casaDelta: unknown,
  referencia: string,
): Promise<number> {
  const deltas = normalizarCasaDelta(casaDelta);
  let devolvido = 0;
  for (const d of deltas) {
    const { data: p } = await db
      .from('products')
      .select('id, nome, estoque_principal')
      .eq('id', d.produtoId)
      .maybeSingle();
    const atual = Number((p as Record<string, unknown> | null)?.estoque_principal ?? 0);
    // desfazer = aplicar o CONTRARIO do delta do envio
    const novo = d.delta > 0
      ? atual + Math.abs(d.delta)                    // devolve o que saiu da casa
      : Math.max(0, atual - Math.abs(d.delta));      // tira de volta a sobra que entrou
    const { error } = await db
      .from('products')
      .update({ estoque_principal: novo })
      .eq('id', d.produtoId);
    if (error) throw new Error(`Falha desfazendo casa_delta (${d.produtoId}): ${error.message}`);
    const unid = Math.abs(d.delta);
    devolvido += d.delta > 0 ? unid : -unid;
    await kardexLog(db, [{
      produtoId: d.produtoId,
      tipo: d.delta > 0 ? 'ENTRADA' : 'SAIDA',
      origem: 'CARGA',
      quantidade: unid,
      referencia,
    }]);
  }
  return devolvido;
}

/** Cancela UMA pendencia (marca CANCELADA + devolve ao central o que debitou). */
export async function cancelarPendenciaCarga(
  db: SupabaseClient,
  pend: PendenciaCargaRow,
  referencia: string,
): Promise<{ devolvido: number }> {
  let devolvido = 0;
  if (pend.casa_baixada === true) {
    devolvido = await desfazerCasaDelta(db, pend.casa_delta, referencia);
  }
  const { error } = await db
    .from('cargas_pendentes')
    .update({ status: 'CANCELADA' })
    .eq('id', pend.id);
  if (error) throw new Error(`Falha cancelando a pendencia: ${error.message}`);
  return { devolvido };
}

/**
 * BLOCO 283: CANCELAR TODAS as pendencias abertas do vendedor (substituicao de
 * carga) — devolve ao central o que cada uma debitou (casa_baixada=true).
 * Pendencias legadas (sem colunas) so sao marcadas CANCELADA (nunca descontaram).
 */
export async function cancelarPendenciasAbertas(
  db: SupabaseClient,
  vendedorId: string,
  referencia: string,
): Promise<{ canceladas: number; devolvido: number }> {
  const pendentes = await listarPendentesCarga(db, vendedorId);
  let devolvido = 0;
  let canceladas = 0;
  for (const pend of pendentes) {
    const r = await cancelarPendenciaCarga(db, pend, referencia);
    devolvido += r.devolvido;
    canceladas += 1;
  }
  return { canceladas, devolvido };
}

/**
 * Grava a pendencia NOVA com o rastro do desconto do central (casa_baixada +
 * casa_delta). Sem as colunas (SQL 283 pendente) grava no formato LEGADO —
 * o aceite antigo desconta no aceite como sempre.
 * Retorna { legado: true } quando gravou sem as colunas (aviso na resposta).
 */
export async function gravarPendenciaCarga(
  db: SupabaseClient,
  vendedorId: string,
  itens: { produtoid: string; quantidade: number }[],
  casaDelta: Record<string, number>,
): Promise<{ ok: boolean; legado: boolean; erro?: string }> {
  if (colunasCasaOk !== false) {
    const { error } = await db.from('cargas_pendentes').insert({
      vendedor_id: vendedorId,
      itens,
      data_criacao: new Date().toISOString(),
      status: 'PENDENTE',
      casa_baixada: true,
      casa_delta: casaDelta,
    });
    if (!error) {
      colunasCasaOk = true;
      return { ok: true, legado: false };
    }
    if (colunaAusente(error.message)) {
      colunasCasaOk = false;
    } else {
      return { ok: false, legado: false, erro: error.message };
    }
  }
  const { error: err2 } = await db.from('cargas_pendentes').insert({
    vendedor_id: vendedorId,
    itens,
    data_criacao: new Date().toISOString(),
    status: 'PENDENTE',
  });
  if (err2) return { ok: false, legado: false, erro: err2.message };
  return { ok: true, legado: true };
}
