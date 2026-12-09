import { supabase } from '@/lib/supabaseClient';
import { fetchAllPages } from '@/lib/supabaseAll';
import { Sale } from '@/lib/types';

const safeNumber = (value: any): number => Number(value || 0);

// BLOCO 30: lembra se a coluna sales.modo_nota existe (true = sim, false = nao)
// para nao pagar um request falho a CADA recarga enquanto o SQL do bloco 29
// nao for rodado no SQL Editor. null = ainda nao sondado.
let modoColCache: boolean | null = null;
// BLOCO 142: lembra se a coluna sales.nota_emitida_em existe (SQL do Bloco 108).
// Ela alimenta o PRAZO SEFAZ de cancelamento (NFC-e 30min / NF-e 24h). null = nao sondado.
let emitidaColCache: boolean | null = null;
// BLOCO 279: lembra se a coluna sales.observacoes existe (SQL do bloco 279 —
// card "OBSERVAÇÃO DESTA VENDA" no cupom). null = ainda não sondado.
let obsColCache: boolean | null = null;

// BLOCO 142: colunas-base das vendas (sem modo_nota / nota_emitida_em — entram
// dinamicamente conforme as sondagens; nota_ref existe desde o SQL do Bloco 10).
const SALES_BASE = 'id, vendedor_id, client_id, valor_total, valor_pago, metodo_pagamento, detalhe_pagamento, status_pagamento, data_vencimento, data_venda, nota_status, nota_tipo, nota_numero, nota_ref, nota_pdf_url, nota_erro, nota_chave, tipo_venda, entrega_status, trocas, prioridade, separado, entregador_id';
const SALES_ITEMS = 'sale_items(produto_id, quantidade, preco_venda)';
const salesCols = () => [SALES_BASE, modoColCache ? 'modo_nota' : '', emitidaColCache ? 'nota_emitida_em' : '', obsColCache === false ? '' : 'observacoes', SALES_ITEMS].filter(Boolean).join(', ');

export const saleService = {
  async getAllSales(): Promise<Sale[]> {
    // BLOCO 20: paginado — o servidor corta em 1000 linhas e as vendas novas
    // sumiam do historico/relatorios/contas a receber (caso Mio Mercato).
    // ECONOMIA DE EGRESS: colunas explicitas SEM comprovante_foto (base64 de
    // ate ~500KB por venda era baixado em TODA recarga por TODOS os aparelhos).
    // A foto agora le sob demanda via getComprovanteFoto(). Fallback '*' caso
    // alguma coluna ainda nao exista (SQL pendente).
    // BLOCO 29/142: modo_nota e nota_emitida_em entram por sondagem dedicada
    // (cada uma tem fallback proprio — uma coluna ausente nao tira a outra).
    let data: any[];
    if (modoColCache !== null && emitidaColCache !== null && obsColCache !== null) {
      data = await fetchAllPages<any>('sales', salesCols());
    } else {
      try {
        data = await fetchAllPages<any>('sales', salesCols());
        if (modoColCache === null) modoColCache = true;
        if (emitidaColCache === null) emitidaColCache = true;
        if (obsColCache === null) obsColCache = true;
      } catch (e: any) {
        // BLOCO 30/142/279: qualquer falha (coluna inexistente antes do SQL, rede, RLS)
        // desliga SO a coluna culpada e tenta de novo — colunas antigas garantidas,
        // SEM comprovante_foto (protege egress). '*' so como ultimo recurso absoluto.
        const msg = String(e?.message || '');
        console.error('[sales] leitura enriquecida falhou, ajustando sondagem:', msg);
        if (/modo_nota/i.test(msg)) modoColCache = false;
        if (/nota_emitida_em/i.test(msg)) emitidaColCache = false;
        if (/observacoes/i.test(msg)) obsColCache = false;
        try {
          data = await fetchAllPages<any>('sales', salesCols());
        } catch (e2: any) {
          console.error('[sales] fallback final com *:', e2?.message);
          data = await fetchAllPages<any>('sales', '*, sale_items(*)');
        }
      }
    }
    return data.map(s => ({
      id: s.id,
      vendedorId: s.vendedor_id,
      clientId: s.client_id,
      valorTotal: safeNumber(s.valor_total),
      valorPago: safeNumber(s.valor_pago),
      metodoPagamento: s.metodo_pagamento,
      detalhePagamento: s.detalhe_pagamento,
      statusPagamento: s.status_pagamento,
      dataVencimento: s.data_vencimento ? new Date(s.data_vencimento) : undefined,
      // EGRESS: foto do comprovante nao vem mais na lista — le sob demanda (getComprovanteFoto)
      comprovanteFoto: undefined,
      data: new Date(s.data_venda),
      itens: (s.sale_items || []).map((i: any) => ({
        produtoId: i.produto_id,
        quantidade: safeNumber(i.quantidade),
        precoVenda: safeNumber(i.preco_venda)
      })),
      // Nota fiscal (Bloco 10) — campos podem nao existir antes do SQL
      notaStatus: s.nota_status || undefined,
      notaNumero: s.nota_numero || undefined,
      // BLOCO 135: tipo do documento (NFE|NFCE) — badge NFC/NF-e certo no historico
      notaTipo: s.nota_tipo || undefined,
      notaPdfUrl: s.nota_pdf_url || undefined,
      notaErro: s.nota_erro || undefined,
      // BLOCO 82: chave de acesso p/ o mini DANFE 80mm
      notaChave: s.nota_chave || undefined,
      // BLOCO 142: ref da Focus + data de autorização — fluxo de CANCELAMENTO
      notaRef: s.nota_ref || undefined,
      notaEmitidaEm: s.nota_emitida_em || undefined,
      // Bloco 13: fila continua de pre-venda (colunas podem nao existir antes do SQL)
      tipoVenda: s.tipo_venda || undefined,
      entregaStatus: s.entrega_status || undefined,
      trocas: s.trocas || undefined,
      prioridade: typeof s.prioridade === 'number' ? s.prioridade : undefined,
      separado: typeof s.separado === 'boolean' ? s.separado : undefined,
      entregadorId: s.entregador_id || undefined,
      // BLOCO 29 (ROTA 2): modo do atendimento (NFE|NFCE|CUPOM) — pre-SQL = undefined
      modoNota: s.modo_nota || undefined,
      // BLOCO 279: observação livre da venda (card no cupom) — pre-SQL = undefined
      observacoes: s.observacoes || undefined,
    })) as Sale[];
  },

  /** Le a foto do comprovante de UMA venda sob demanda (egress: 1 venda, nao todas). */
  async getComprovanteFoto(saleId: string): Promise<string | null> {
    const { data, error } = await supabase
      .from('sales')
      .select('comprovante_foto')
      .eq('id', saleId)
      .maybeSingle();
    if (error) return null;
    return (data as any)?.comprovante_foto || null;
  },

  async insertSale(sale: Omit<Sale, 'id'>): Promise<Sale | null> {
    const rpcItems = sale.itens.map(item => ({
      produtoid: item.produtoId,
      quantidade: item.quantidade,
      precovenda: item.precoVenda
    }));

    // Garante que a data seja um objeto Date válido antes de converter para ISO string
    const saleDate = sale.data instanceof Date ? sale.data : new Date();

    const { data: saleId, error } = await supabase.rpc('processar_venda_v2', {
      p_vendedor_id: sale.vendedorId,
      p_client_id: sale.clientId,
      p_valor_total: sale.valorTotal,
      p_valor_pago: sale.valorPago ?? (sale.statusPagamento === 'PAGO' ? sale.valorTotal : 0),
      p_metodo_pagamento: sale.metodoPagamento,
      p_detalhe_pagamento: sale.detalhePagamento || '',
      p_status_pagamento: sale.statusPagamento,
      p_data_venda: saleDate.toISOString(),
      p_data_vencimento: sale.dataVencimento ? sale.dataVencimento.toISOString() : null,
      p_itens: rpcItems
    });

    if (error) {
      console.error('Erro CRÍTICO no RPC processar_venda_v2:', error);
      return null;
    }

    // BLOCO 29 (ROTA 2): grava o modo do atendimento na venda.
    // O RPC processar_venda_v2 (fora do repo) nao conhece a coluna — o modo
    // entra por update pos-insert (barato: 1 linha). Falha pre-SQL = ignora.
    const modo = (sale as any).modoNota;
    if (modo) {
      try {
        const { error: modoErr } = await supabase.from('sales').update({ modo_nota: modo }).eq('id', saleId);
        if (modoErr && !/modo_nota/i.test(modoErr.message || '')) {
          console.warn('modo_nota nao gravado:', modoErr.message);
        }
      } catch { /* modo e best-effort: nunca quebra a venda */ }
      // BLOCO 217: a regra de ESTOQUE 1/ESTOQUE 2 (contadores estoque_nota/
      // estoque_semnf) foi REMOVIDA — o documento da venda (NFE/NFCE/CUPOM)
      // continua gravado em sales.modo_nota, mas NAO alimenta mais contador
      // algum. O saldo unico e o ESTOQUE CENTRAL (products.estoque_principal).
    }

    // BLOCO 187 (regra do dono): CPF/CNPJ do PAGADOR do boleto a prazo —
    // grava sales.boleto_cpf (SQL do bloco 187). Assim o boleto do Inter nasce
    // com o documento capturado NA VENDA, sem pedir CPF de novo na tela.
    // Best-effort: coluna ausente (SQL pendente)/erro NUNCA quebra a venda.
    const boletoCpf = String((sale as any).boletoCpf || '').replace(/\D/g, '');
    if (boletoCpf) {
      try {
        const { error: cpfErr } = await supabase.from('sales').update({ boleto_cpf: boletoCpf }).eq('id', saleId);
        if (cpfErr && !/boleto_cpf/i.test(cpfErr.message || '')) {
          console.warn('boleto_cpf nao gravado:', cpfErr.message);
        }
      } catch { /* best-effort: nunca quebra a venda */ }
    }

    return { ...sale, id: saleId };
  },

  /**
   * BLOCO 217: registrarContadoresSaida/abaterContadoresSaida REMOVIDOS —
   * a regra de ESTOQUE 1 (saídas COM NF) e ESTOQUE 2 (saídas com cupom) não
   * existe mais. A venda baixa a VAN (processar_venda_v2) e a entrega da
   * pré-venda baixa o ESTOQUE CENTRAL (baixar_estoque_principal) — nada de
   * contadores paralelos.
   */

  async updateSale(id: string, updates: Partial<Sale>): Promise<boolean> {
    const payload: any = {};
    if (updates.valorPago !== undefined) payload.valor_pago = updates.valorPago;
    if (updates.statusPagamento !== undefined) payload.status_pagamento = updates.statusPagamento;
    if (updates.metodoPagamento !== undefined) payload.metodo_pagamento = updates.metodoPagamento;
    if (updates.detalhePagamento !== undefined) payload.detalhe_pagamento = updates.detalhePagamento;
    if ((updates as any).comprovanteFoto !== undefined) payload.comprovante_foto = (updates as any).comprovanteFoto;
    if ((updates as any).modoNota !== undefined) payload.modo_nota = (updates as any).modoNota;
    // BLOCO 172: origem da baixa de pagamento (log automático x manual).
    // Colunas só existem após o SQL 172 — o chamador grava best-effort.
    if ((updates as any).baixaOrigem !== undefined) payload.baixa_origem = (updates as any).baixaOrigem;
    if ((updates as any).baixaEm !== undefined) payload.baixa_em = (updates as any).baixaEm;
    // BLOCO 279: observação livre da venda (card no cupom). A coluna só existe
    // após o SQL do bloco 279 — falha antes disso volta false (o chamador avisa).
    if ((updates as any).observacoes !== undefined) payload.observacoes = String((updates as any).observacoes);
    const { error } = await supabase.from('sales').update(payload).eq('id', id);
    return !error;
  },

  async deleteSale(id: string): Promise<boolean> {
    const { error } = await supabase.rpc('excluir_venda_estornar_estoque', {
      p_sale_id: id
    });
    if (error) console.error('Erro RPC excluir_venda_estornar_estoque:', error);
    // BLOCO 217: não há mais contador de saída para abater — o estorno do
    // estoque é 100% do RPC (van/casa). Nada mais aqui.
    return !error;
  }
};