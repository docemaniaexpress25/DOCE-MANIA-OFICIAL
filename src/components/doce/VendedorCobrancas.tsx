'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { supabase } from '@/lib/supabaseClient';
import { authHeaders } from '@/services/userService';

/**
 * BLOCO 270 — ABA COBRANÇAS DO VENDEDOR (regra do dono):
 *   "quem cobra boleto atrasado é o vendedor que fez a venda — 3 dias após o
 *    vencimento aparece numa aba para o vendedor cobrar; nessa aba ele pode
 *    ver a venda, compartilhar o boleto A4, imprimir o mini boleto, entre
 *    outras opções — tela organizada para tudo ficar fácil."
 *
 * O que cada cartão oferece:
 *   - BOLETO A4 ......... PDF oficial do Banco Inter (compartilhar/abrir);
 *   - MINI BOLETO ....... via 80mm para impressora térmica (linha digitável);
 *   - LINHA DIGITÁVEL ... copiar o código "copia e cola" do boleto;
 *   - PIX DO BOLETO ..... copiar o BR Code do boleto (quando existir);
 *   - WHATSAPP .......... mensagem pronta para o cliente;
 *   - LIGAR ............. telefone do cadastro;
 *   - VER VENDA ......... resumo completo (itens, pagamentos, saldo).
 *
 * Regra dos 3 dias: a lista ATRASADAS só mostra boleto vencido há 3+ dias.
 * O seletor PENDENTES mostra as que ainda não chegaram lá (a vencer).
 */

interface ItemCobranca {
  chave: string;
  tipo: 'PARCELA' | 'UNICO';
  saleId: string;
  seq: number;
  totalParcelas: number;
  valor: number;
  vencimento: string;
  diasAtraso: number;
  status: string;
  codigo: string | null;
  linha: string | null;
  barras: string | null;
  pix: string | null;
  parcelaId: string | null;
  clienteNome: string;
  clienteWa: string;
  venda: { valorTotal: number; valorPago: number; detalhe: string; dataVenda: string | null; tipoVenda: string | null };
  vendedorNome: string;
}

interface ItemVendaDetalhe {
  produtoId: string;
  nome: string;
  quantidade: number;
  precoVenda: number;
}

interface VendedorCobrancasProps {
  user: { id?: string; nome?: string; role?: string; rota?: string } | any;
  showToast?: (message: string, type?: 'success' | 'error') => void;
}

const fmt = (v: number) => `R$ ${Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const dataBR = (iso: string) => {
  if (!iso) return '—';
  const d = new Date(`${String(iso).slice(0, 10)}T12:00:00Z`);
  return d.toLocaleDateString('pt-BR', { timeZone: 'UTC' });
};

const STATUS_CHIP: Record<string, string> = {
  ATRASADO: 'bg-rose-600 text-white',
  A_RECEBER: 'bg-amber-500 text-white',
  EM_PROCESSAMENTO: 'bg-gray-400 text-white',
};

const VendedorCobrancas: React.FC<VendedorCobrancasProps> = ({ user, showToast }) => {
  const [carregando, setCarregando] = useState(true);
  const [erro, setErro] = useState<string | null>(null);
  const [atrasadas, setAtrasadas] = useState<ItemCobranca[]>([]);
  const [pendentes, setPendentes] = useState<ItemCobranca[]>([]);
  const [filtro, setFiltro] = useState<'ATRASADAS' | 'PENDENTES'>('ATRASADAS');
  const [itensVenda, setItensVenda] = useState<ItemVendaDetalhe[] | null>(null);
  const [vendaModal, setVendaModal] = useState<ItemCobranca | null>(null);
  const [carregandoItens, setCarregandoItens] = useState(false);
  const [pdfEmVoo, setPdfEmVoo] = useState<string | null>(null);

  const carregar = useCallback(async (silencioso = false) => {
    if (!silencioso) setCarregando(true);
    setErro(null);
    try {
      const res = await fetch('/api/cobrancas-vendedor', { headers: { ...authHeaders() } });
      const d = await res.json().catch(() => null);
      if (!res.ok || !d?.ok) {
        setErro(String(d?.error || 'Nao foi possivel carregar as cobranças.'));
        if (!silencioso) setCarregando(false);
        return;
      }
      setAtrasadas(d.atrasadas || []);
      setPendentes(d.pendentes || []);
      if (!silencioso) setCarregando(false);
    } catch {
      setErro('Sem conexao para carregar as cobranças.');
      if (!silencioso) setCarregando(false);
    }
  }, []);

  useEffect(() => { void carregar(false); }, [carregar]);

  const lista = filtro === 'ATRASADAS' ? atrasadas : pendentes;

  // ------------------------------------------------------------------
  // VER A VENDA (itens sob demanda — a lista fica leve)
  // ------------------------------------------------------------------
  const abrirVenda = async (it: ItemCobranca) => {
    setVendaModal(it);
    setItensVenda(null);
    setCarregandoItens(true);
    try {
      // Leitura direta (mesmo padrão do saleService): itens + nomes dos produtos
      const { data: rows } = await supabase
        .from('sale_items')
        .select('product_id, quantidade, preco_venda')
        .eq('sale_id', it.saleId);
      const itensRows = (rows || []) as any[];
      const prodIds = [...new Set(itensRows.map((r: any) => String(r.product_id)).filter(Boolean))];
      const nomes = new Map<string, string>();
      if (prodIds.length > 0) {
        const { data: ps } = await supabase
          .from('products')
          .select('id, nome')
          .in('id', prodIds);
        for (const p of (ps || []) as any[]) nomes.set(String(p.id), String(p.nome || 'Produto'));
      }
      setItensVenda(itensRows.map((r: any) => ({
        produtoId: String(r.product_id || ''),
        nome: nomes.get(String(r.product_id || '')) || 'Produto',
        quantidade: Number(r.quantidade || 0),
        precoVenda: Number(r.preco_venda || 0),
      })));
    } catch { /* modal segue sem itens */ }
    finally { setCarregandoItens(false); }
  };

  // ------------------------------------------------------------------
  // BOLETO A4 — PDF do Inter: compartilha (Web Share) ou abre em nova aba
  // ------------------------------------------------------------------
  const compartilharPdf = async (it: ItemCobranca) => {
    setPdfEmVoo(it.chave);
    try {
      const res = await fetch('/api/cobrancas-vendedor', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify(it.parcelaId ? { acao: 'PDF', parcelaId: it.parcelaId } : { acao: 'PDF', saleId: it.saleId }),
      });
      const d = await res.json().catch(() => null);
      if (!res.ok || !d?.ok || !d.pdf) {
        showToast?.(String(d?.error || 'Nao foi possivel buscar o PDF agora.'), 'error');
        return;
      }
      const bytes = Uint8Array.from(atob(d.pdf), (c) => c.charCodeAt(0));
      const file = new File([bytes], String(d.nome || 'boleto.pdf'), { type: 'application/pdf' });
      const nav: any = navigator;
      if (nav.canShare?.({ files: [file] })) {
        await nav.share({ files: [file], title: 'Boleto DOCE MANIA', text: `Boleto ${fmt(it.valor)} — vencimento ${dataBR(it.vencimento)}` });
        showToast?.('Boleto A4 compartilhado!', 'success');
      } else {
        const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
        const w = window.open(url, '_blank');
        if (!w) showToast?.('Libere o pop-up para abrir o PDF.', 'error');
      }
    } catch {
      showToast?.('Sem conexao para buscar o PDF do boleto.', 'error');
    } finally {
      setPdfEmVoo(null);
    }
  };

  // ------------------------------------------------------------------
  // MINI BOLETO 80mm (via para impressora térmica — linha digitável)
  // ------------------------------------------------------------------
  const imprimirMiniBoleto = (it: ItemCobranca) => {
    const esc = (s: unknown) => String(s ?? '').replace(/</g, '&lt;');
    const atrasadoTxt = it.diasAtraso > 0 ? ` (ATRASADA ${it.diasAtraso} dia(s))` : '';
    const html = `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><title>Mini boleto</title>
<style>
 @page { size: 80mm auto; margin: 3mm; }
 * { font-family: 'Courier New', Courier, monospace; box-sizing: border-box; }
 body { margin: 0; font-size: 11px; line-height: 1.5; color: #000; }
 .c { text-align: center; } .b { font-weight: bold; }
 .hr { border-top: 1px dashed #000; margin: 6px 0; }
 .linha { font-size: 12.5px; font-weight: bold; letter-spacing: 0.5px; word-break: break-all; }
 .vl { font-size: 15px; font-weight: bold; }
</style></head><body>
<div class="c b">DOCE MANIA DISTRIBUIDORA</div>
<div class="c">2ª VIA — BOLETO PARA COBRANÇA</div>
<div class="hr"></div>
<div><span class="b">Cliente:</span> ${esc(it.clienteNome || '—')}</div>
<div><span class="b">Pedido:</span> ${esc(String(it.saleId).slice(0, 8).toUpperCase())}</div>
<div><span class="b">Parcela:</span> ${it.seq}/${it.totalParcelas}</div>
<div><span class="b">Vencimento:</span> ${dataBR(it.vencimento)}${esc(atrasadoTxt)}</div>
<div class="hr"></div>
<div class="c">VALOR A PAGAR</div>
<div class="c vl">R$ ${Number(it.valor || 0).toFixed(2)}</div>
<div class="hr"></div>
${it.linha ? `<div class="c b">LINHA DIGITÁVEL</div><div class="c linha">${esc(it.linha)}</div>
<div class="c">Pague em qualquer banco, lotérica ou app</div>` : '<div class="c">Linha digitavel indisponivel — solicite a 2a via no escritorio</div>'}
${it.pix ? `<div class="hr"></div><div class="c">Boleto tambem aceita PIX (copia e cola no sistema)</div>` : ''}
<div class="hr"></div>
<div class="c">Emitido em ${new Date().toLocaleString('pt-BR')} — DOCE MANIA</div>
<script>window.onload = () => { try { window.print(); } catch (e) {} };</script>
</body></html>`;
    const w = window.open('', '_blank');
    if (!w) {
      showToast?.('Libere o pop-up para imprimir o mini boleto.', 'error');
      return;
    }
    w.document.write(html);
    w.document.close();
  };

  const copiar = async (texto: string, rotulo: string) => {
    if (!texto) {
      showToast?.(`Sem ${rotulo} registrado para esse boleto.`, 'error');
      return;
    }
    try {
      await navigator.clipboard.writeText(texto);
      showToast?.(`${rotulo} copiado!`, 'success');
    } catch {
      showToast?.('Nao foi possivel copiar — copie manualmente.', 'error');
    }
  };

  const abrirWhats = (it: ItemCobranca) => {
    if (!it.clienteWa) {
      showToast?.('Cliente sem telefone no cadastro — use LIGAR depois de atualizar.', 'error');
      return;
    }
    const msg = `Ola ${it.clienteNome}! Aqui e da DOCE MANIA. Identifiquei que o boleto da sua compra (pedido ${String(it.saleId).slice(0, 8).toUpperCase()}, parcela ${it.seq}/${it.totalParcelas}) no valor de ${fmt(it.valor)} venceu em ${dataBR(it.vencimento)} e segue em aberto. Quer que eu te mande a 2a via atualizada para pagar?`;
    window.open(`https://wa.me/${it.clienteWa}?text=${encodeURIComponent(msg)}`, '_blank');
  };

  const abrirLigar = (it: ItemCobranca) => {
    if (!it.clienteWa) {
      showToast?.('Cliente sem telefone no cadastro.', 'error');
      return;
    }
    window.open(`tel:+${it.clienteWa}`, '_self');
  };

  // ------------------------------------------------------------------
  // RENDER
  // ------------------------------------------------------------------
  if (carregando) {
    return (
      <div className="bg-white rounded-3xl border border-gray-100 shadow-sm p-8 text-center mx-1 mt-4">
        <i className="fa-solid fa-circle-notch fa-spin text-2xl text-gray-300"></i>
        <p className="text-[9px] font-black uppercase text-gray-400 mt-3 tracking-widest">Carregando cobranças...</p>
      </div>
    );
  }

  if (erro) {
    return (
      <div className="bg-rose-50 border border-rose-100 rounded-2xl p-4 mx-1 mt-4">
        <p className="text-[9px] font-bold text-rose-600 leading-relaxed uppercase">{erro}</p>
        <button onClick={() => void carregar(false)} className="mt-2 bg-rose-600 text-white px-4 py-2 rounded-xl text-[9px] font-black uppercase active:scale-95">Tentar de novo</button>
      </div>
    );
  }

  const totalAtrasado = atrasadas.reduce((a, i) => a + Number(i.valor || 0), 0);

  return (
    <div className="pt-4 pb-8 space-y-4">
      <header className="px-1">
        <h2 className="text-2xl font-black text-gray-800 tracking-tight">Cobranças</h2>
        <p className="text-[10px] text-gray-400 font-bold uppercase mt-1">
          Boletos atrasados das SUAS vendas — cobre você mesmo
        </p>
        <p className="text-[8px] text-gray-300 font-bold uppercase mt-0.5">
          aparece aqui 3 dias após o vencimento · regra do dono
        </p>
      </header>

      {/* Resumo das atrasadas */}
      <div className={`rounded-3xl p-5 shadow-md mx-1 ${atrasadas.length > 0 ? 'bg-gradient-to-r from-rose-600 to-orange-500 text-white' : 'bg-white border border-gray-100'}`}>
        <p className={`text-[9px] font-black uppercase ${atrasadas.length > 0 ? 'opacity-80' : 'text-gray-400'}`}>
          <i className="fa-solid fa-bullhorn mr-1.5"></i>Boletos atrasados para cobrar
        </p>
        <h3 className={`text-2xl sm:text-3xl font-black mt-0.5 tabular-nums ${atrasadas.length > 0 ? '' : 'text-gray-300'}`}>
          {atrasadas.length > 0 ? fmt(totalAtrasado) : 'R$ 0,00'}
        </h3>
        <p className={`text-[9px] font-bold uppercase mt-1 ${atrasadas.length > 0 ? 'opacity-90' : 'text-gray-300'}`}>
          {atrasadas.length} boleto(s) com 3+ dias de atraso
        </p>
      </div>

      {/* Seletor ATRASADAS x PENDENTES */}
      <div className="flex bg-gray-100 p-1 rounded-2xl mx-1 shadow-inner">
        {(['ATRASADAS', 'PENDENTES'] as const).map((f) => (
          <button key={f} onClick={() => setFiltro(f)} className={`flex-1 py-2.5 rounded-xl text-[9px] font-black uppercase tracking-wider ${filtro === f ? 'bg-white text-rose-600 shadow-sm' : 'text-gray-400'}`}>
            {f}{f === 'ATRASADAS' ? ` (${atrasadas.length})` : ` (${pendentes.length})`}
          </button>
        ))}
      </div>

      {/* Lista */}
      {lista.length === 0 ? (
        <div className="bg-white rounded-3xl border border-gray-100 shadow-sm p-8 text-center mx-1">
          <i className="fa-solid fa-circle-check text-2xl text-emerald-400"></i>
          <p className="text-[9px] font-black uppercase text-gray-400 mt-3 tracking-widest">
            {filtro === 'ATRASADAS' ? 'Nada atrasado — suas cobranças estão em dia' : 'Nenhum boleto pendente no período'}
          </p>
        </div>
      ) : (
        <div className="space-y-3 px-1">
          {lista.map((it) => {
            const chip = STATUS_CHIP[it.status] || 'bg-gray-400 text-white';
            const urgente = it.diasAtraso >= 15;
            return (
              <div key={it.chave} className={`bg-white rounded-3xl border shadow-sm p-4 ${urgente ? 'border-rose-200' : 'border-gray-100'}`}>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className={`text-[8px] font-black rounded-lg px-2 py-1 uppercase ${chip}`}>{it.status.replace('_', ' ')}</span>
                      {it.diasAtraso > 0 && (
                        <span className={`text-[8px] font-black rounded-lg px-2 py-1 uppercase ${urgente ? 'bg-rose-600 text-white' : 'bg-rose-50 text-rose-600'}`}>
                          {it.diasAtraso} dia(s) de atraso
                        </span>
                      )}
                      <span className="text-[8px] font-black bg-gray-100 text-gray-500 rounded-lg px-2 py-1 uppercase">
                        Parcela {it.seq}/{it.totalParcelas}
                      </span>
                    </div>
                    <h4 className="text-sm font-black text-gray-800 uppercase mt-2 break-words">{it.clienteNome || 'Cliente'}</h4>
                    <p className="text-[9px] text-gray-400 font-bold uppercase mt-0.5">
                      Venceu em {dataBR(it.vencimento)} · Pedido {String(it.saleId).slice(0, 8).toUpperCase()}
                    </p>
                  </div>
                  <div className="text-right shrink-0">
                    <p className="text-lg font-black text-gray-800 tabular-nums">{fmt(it.valor)}</p>
                    <p className="text-[8px] font-bold text-gray-400 uppercase">saldo venda {fmt(it.venda.valorTotal - it.venda.valorPago)}</p>
                  </div>
                </div>

                {/* Ações — tudo a um toque */}
                <div className="grid grid-cols-4 gap-2 mt-3">
                  <button onClick={() => void compartilharPdf(it)} disabled={pdfEmVoo === it.chave}
                    className="flex flex-col items-center gap-1 bg-rose-50 text-rose-600 rounded-2xl py-2.5 active:scale-95 transition-transform disabled:opacity-50">
                    <i className={`fa-solid ${pdfEmVoo === it.chave ? 'fa-spinner fa-spin' : 'fa-file-pdf'} text-sm`}></i>
                    <span className="text-[7px] font-black uppercase">Boleto A4</span>
                  </button>
                  <button onClick={() => imprimirMiniBoleto(it)}
                    className="flex flex-col items-center gap-1 bg-gray-100 text-gray-700 rounded-2xl py-2.5 active:scale-95 transition-transform">
                    <i className="fa-solid fa-print text-sm"></i>
                    <span className="text-[7px] font-black uppercase">Mini boleto</span>
                  </button>
                  <button onClick={() => void copiar(it.linha || '', 'Linha digitável')}
                    className="flex flex-col items-center gap-1 bg-amber-50 text-amber-600 rounded-2xl py-2.5 active:scale-95 transition-transform">
                    <i className="fa-solid fa-barcode text-sm"></i>
                    <span className="text-[7px] font-black uppercase">Linha</span>
                  </button>
                  <button onClick={() => void copiar(it.pix || '', 'Pix do boleto')}
                    className="flex flex-col items-center gap-1 bg-violet-50 text-violet-600 rounded-2xl py-2.5 active:scale-95 transition-transform">
                    <i className="fa-solid fa-qrcode text-sm"></i>
                    <span className="text-[7px] font-black uppercase">Pix</span>
                  </button>
                </div>
                <div className="grid grid-cols-3 gap-2 mt-2">
                  <button onClick={() => abrirWhats(it)}
                    className="flex items-center justify-center gap-1.5 bg-emerald-600 text-white rounded-2xl py-2.5 active:scale-95 transition-transform">
                    <i className="fa-brands fa-whatsapp text-sm"></i>
                    <span className="text-[7px] font-black uppercase">Whatsapp</span>
                  </button>
                  <button onClick={() => abrirLigar(it)}
                    className="flex items-center justify-center gap-1.5 bg-emerald-50 text-emerald-700 rounded-2xl py-2.5 active:scale-95 transition-transform">
                    <i className="fa-solid fa-phone text-sm"></i>
                    <span className="text-[7px] font-black uppercase">Ligar</span>
                  </button>
                  <button onClick={() => void abrirVenda(it)}
                    className="flex items-center justify-center gap-1.5 bg-blue-50 text-blue-700 rounded-2xl py-2.5 active:scale-95 transition-transform">
                    <i className="fa-solid fa-eye text-sm"></i>
                    <span className="text-[7px] font-black uppercase">Ver venda</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Modal VER VENDA */}
      {vendaModal && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/40 p-3" onClick={() => setVendaModal(null)}>
          <div className="bg-white rounded-3xl w-full max-w-md p-6 shadow-2xl max-h-[85vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-lg font-black text-gray-800 tracking-tight break-words">{vendaModal.clienteNome || 'Cliente'}</h3>
                <p className="text-[9px] font-bold text-gray-400 uppercase mt-0.5">
                  Pedido {String(vendaModal.saleId).slice(0, 8).toUpperCase()} · {vendaModal.venda.dataVenda ? new Date(vendaModal.venda.dataVenda).toLocaleDateString('pt-BR') : '—'}
                </p>
              </div>
              <button onClick={() => setVendaModal(null)} className="w-9 h-9 bg-gray-100 rounded-xl flex items-center justify-center shrink-0 active:scale-90">
                <i className="fa-solid fa-xmark text-gray-500"></i>
              </button>
            </div>

            <div className="grid grid-cols-3 gap-2 mt-4">
              <div className="bg-gray-50 rounded-2xl p-3 text-center">
                <p className="text-[8px] font-black text-gray-400 uppercase">Total</p>
                <p className="text-sm font-black text-gray-800 tabular-nums">{fmt(vendaModal.venda.valorTotal)}</p>
              </div>
              <div className="bg-emerald-50 rounded-2xl p-3 text-center">
                <p className="text-[8px] font-black text-emerald-500 uppercase">Pago</p>
                <p className="text-sm font-black text-emerald-600 tabular-nums">{fmt(vendaModal.venda.valorPago)}</p>
              </div>
              <div className="bg-rose-50 rounded-2xl p-3 text-center">
                <p className="text-[8px] font-black text-rose-500 uppercase">Saldo</p>
                <p className="text-sm font-black text-rose-600 tabular-nums">{fmt(vendaModal.venda.valorTotal - vendaModal.venda.valorPago)}</p>
              </div>
            </div>

            <p className="text-[9px] font-black text-gray-400 uppercase mt-4 mb-1.5">Itens da venda</p>
            <div className="bg-gray-50 rounded-2xl divide-y divide-gray-100 max-h-48 overflow-y-auto">
              {carregandoItens && <p className="p-3 text-[9px] font-black uppercase text-gray-400 text-center">Carregando itens...</p>}
              {!carregandoItens && (!itensVenda || itensVenda.length === 0) && <p className="p-3 text-[9px] font-black uppercase text-gray-400 text-center">Sem itens no registro.</p>}
              {!carregandoItens && (itensVenda || []).map((iv) => (
                <div key={iv.produtoId + String(iv.quantidade)} className="p-3 flex justify-between items-center gap-2">
                  <span className="text-[10px] font-bold text-gray-700 break-words min-w-0">{iv.quantidade}x {iv.nome}</span>
                  <span className="text-[10px] font-black text-gray-800 tabular-nums shrink-0">{fmt(iv.quantidade * iv.precoVenda)}</span>
                </div>
              ))}
            </div>

            <p className="text-[9px] font-black text-gray-400 uppercase mt-4 mb-1.5">Histórico da cobrança</p>
            <div className="bg-gray-50 rounded-2xl p-3 max-h-32 overflow-y-auto">
              <p className="text-[9px] text-gray-600 font-semibold break-words leading-relaxed">
                {vendaModal.venda.detalhe ? vendaModal.venda.detalhe.split(' | ').slice(-4).join('\n') : 'Sem registro.'}
              </p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default VendedorCobrancas;
