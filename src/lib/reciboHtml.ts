/**
 * BLOCO 270 — RECIBOS IMPRIMÍVEIS COMPARTILHADOS (mesma estética dos recibos
 * do caixa dos vendedores — CaixaVendedorView 254):
 *   - BASE_RECIBO_CSS: folha de estilo única dos recibos em nova aba;
 *   - abrirReciboHtml: abre a janela de impressão;
 *   - gerarReciboComissaoHtml: RECIBO DE PAGAMENTO DE COMISSÃO numerado, no
 *     MESMO padrão visual do recibo do caixa (pedido do dono: "quando o admin
 *     paga a comissão ele gera um recibo igual ao recibo do caixa dos
 *     vendedores — um comprovante de pagamento de comissões aos vendedores").
 *
 * O recibo de comissão é gerado 2x:
 *   1. Na hora do pagamento (API /api/comissoes PAGAR devolve `recibo`) — o
 *      admin imprime/compartilha ali mesmo;
 *   2. Reimpressão pelo vendedor (Financeiro > Meus recibos) e pelo admin —
 *      os dados completos voltam do snapshot (commission_payment_logs.detalhe,
 *      SQL 271). Sem snapshot (log antigo), o recibo sai simplificado com a
 *      observação gravada no log.
 */
import { valorPorExtenso } from '@/lib/extenso';

export const BASE_RECIBO_CSS = `
  * { font-family: Arial, Helvetica, sans-serif; box-sizing: border-box; }
  body { margin: 0; padding: 32px; color: #111; font-size: 14px; line-height: 1.6; }
  .box { border: 2px solid #111; border-radius: 10px; padding: 18px 22px; max-width: 720px; margin: 0 auto; }
  .topo { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 1px solid #999; padding-bottom: 10px; }
  h1 { font-size: 18px; margin: 0; text-transform: uppercase; letter-spacing: 2px; }
  .num { font-size: 16px; font-weight: bold; text-align: right; }
  .valor { font-size: 22px; font-weight: bold; margin: 16px 0 4px; }
  .ext { font-style: italic; font-size: 13px; color: #333; }
  p { margin: 10px 0; text-align: justify; }
  .ref { background: #f6f6f6; border-radius: 8px; padding: 10px 12px; font-size: 13px; }
  .assin { display: flex; gap: 60px; margin-top: 60px; max-width: 720px; margin-left: auto; margin-right: auto; }
  .assin div { flex: 1; border-top: 1px solid #111; padding-top: 6px; text-align: center; font-size: 12px; }
  .rodape { max-width: 720px; margin: 26px auto 0; font-size: 10px; color: #777; text-align: center; }
  @media print { body { padding: 12mm; } }
`;

/** Abre o HTML do recibo em nova aba e dispara a impressão. */
export function abrirReciboHtml(html: string, showToast?: (m: string, t?: 'success' | 'error') => void): void {
  const w = window.open('', '_blank');
  if (!w) {
    showToast?.('Libere o pop-up para imprimir o recibo.', 'error');
    return;
  }
  w.document.write(html);
  w.document.close();
}

/** Número de 6 dígitos: sequencial gravado quando existir; fallback pelo id. */
export function numRecibo(reciboNumero?: number | null, id?: string | null): string {
  if (reciboNumero) return String(reciboNumero).padStart(6, '0');
  const seed = String(id || '').replace(/\D/g, '');
  return (seed || '0').slice(0, 6).padStart(6, '0');
}

const esc = (s: unknown) => String(s ?? '').replace(/</g, '&lt;');

export interface ReciboComissaoDados {
  /** id do log (número do recibo — sempre a MESMA via na reimpressão) */
  numero: string;
  data: string; // ISO
  vendedorNome: string;
  adminNome?: string | null;
  valor: number;
  despesas?: number;
  /** comissões consumidas pelo FIFO (snapshot do pagamento) */
  comissoes?: Array<{ valor: number; percentual?: number | null; saleId?: string | null }>;
  obs?: string | null;
}

export function gerarReciboComissaoHtml(d: ReciboComissaoDados): string {
  const v = Number(d.valor || 0);
  const ext = valorPorExtenso(v);
  const dataBR = (() => {
    const dt = new Date(d.data);
    return `${dt.toLocaleDateString('pt-BR')} ${dt.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`;
  })();
  const num = numRecibo(null, d.numero);
  const vendedorTxt = esc(d.vendedorNome || 'vendedor');
  const adminTxt = esc(d.adminNome || 'Admin');
  const despesas = Number(d.despesas || 0);

  // Lista das comissões consumidas (quando temos o snapshot do log)
  const linhasComissao = Array.isArray(d.comissoes) && d.comissoes.length > 0
    ? d.comissoes
      .map((c) => {
        const pct = Number(c.percentual) > 0 ? ` (${Number(c.percentual).toFixed(2).replace('.', ',')}%)` : '';
        const venda = c.saleId ? ` — venda ${esc(String(c.saleId).slice(0, 8).toUpperCase())}` : '';
        return `<li>R$ ${Number(c.valor || 0).toFixed(2)}${pct}${venda}</li>`;
      })
      .join('')
    : '';

  const blocoDetalhe = linhasComissao
    ? `<div class="ref"><b>Comissões pagas neste recibo:</b><ul style="margin:6px 0 0;padding-left:20px;text-align:left">${linhasComissao}</ul>${despesas > 0 ? `<b>Despesas do vendedor descontadas:</b> R$ ${despesas.toFixed(2)}` : ''}</div>`
    : `<div class="ref"><b>Referência:</b> pagamento de comissões de vendas do vendedor${despesas > 0 ? ` · despesas descontadas R$ ${despesas.toFixed(2)}` : ''}${d.obs ? `<br>${esc(d.obs)}` : ''}</div>`;

  return `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><title>Recibo de comissão nº ${num}</title>
<style>${BASE_RECIBO_CSS}</style></head><body>
<div class="box">
  <div class="topo">
    <div><h1>Recibo de Comissão</h1><p style="margin:2px 0 0;font-size:12px">Pagamento de comissões ao vendedor</p></div>
    <div class="num">Nº ${num}<br><span style="font-size:11px;color:#555">${esc(dataBR)}</span></div>
  </div>
  <p class="valor">R$ ${v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</p>
  <p class="ext">(${esc(ext)})</p>
  <p>Pagamos ao vendedor <b>${vendedorTxt}</b> a quantia acima, referente ao <b>PAGAMENTO DE COMISSÕES</b> de vendas quitadas do sistema DOCE MANIA, liberadas pelo administrador <b>${adminTxt}</b>.</p>
  ${blocoDetalhe}
</div>
<div class="assin"><div>Quem recebeu<br><b>${vendedorTxt}</b></div><div>Quem pagou<br><b>${adminTxt}</b></div></div>
<p class="rodape">Recibo registrado no sistema (pagamento de comissões). Reimpressão desta via é sempre a mesma do recibo nº ${num}.</p>
<script>window.onload = () => { try { window.print(); } catch (e) {} };</script>
</body></html>`;
}
