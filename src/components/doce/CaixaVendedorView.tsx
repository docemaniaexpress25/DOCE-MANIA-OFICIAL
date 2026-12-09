'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { authHeaders } from '@/services/userService';
import ConfirmModal from '@/components/doce/ConfirmModal';
// BLOCO 246/251: valor por extenso dos recibos (mesmo padrão do caixa do Deivid)
import { valorPorExtenso } from '@/lib/extenso';

/**
 * BLOCO 254 — CAIXA UNIFICADO (esta é A tela de caixa do app, sem outra):
 * o dono: "tela caixa do David e caixa dos vendedores devem ser a mesma tela
 * pq são funções iguais... lembre somente a vista dinheiro e Pix e se for
 * venda pronta entrega."
 *   - A tela exclusiva do David (CaixaFechamento) SAIU do app — o David é só
 *     mais um vendedor no filtro; vendedor logado vê o próprio caixa.
 *   - REGRA ÚNICA (252): ENTRA apenas venda à vista de PRONTA ENTREGA
 *     recebida na hora em DINHEIRO ou PIX; NÃO entra a prazo (boleto),
 *     pré-venda nem depósito.
 *   - ADMIN: filtro de vendedores (cards) -> caixa do vendedor -> FECHAR por
 *     período: recibo de entrega numerado abre sozinho e os contadores ZERAM.
 *   - Cada lançamento tem RECIBO individual (toque na linha).
 *
 * BLOCO 252 — CAIXA DO VENDEDOR: EXCLUSIVO PRONTA ENTREGA (regra do dono):
 *   "o caixa do vendedor deve ser EXCLUSIVO de vendas a pronta entrega!
 *    tela caixa do vendedor apenas pronta entrega! venda a vista recebidas
 *    na hora da venda, dinheiro e pix!"
 *
 * SQL pendente (252): banner apontando /bloco252-caixa-vendedor.sql.
 */

interface VendedorLista {
  id: string;
  nome: string;
  rota?: string | null;
  abertoDinheiro: number;
  abertoPix: number;
  /** BLOCO 270: a prazo liquidado (boleto pago / cheque descontado) */
  abertoPrazo?: number;
  abertoTotal: number;
  qtdeAberta: number;
}

interface PagamentoCx {
  id: string;
  criadoEm: string;
  origem: string;
  saleId?: string | null;
  cliente?: string | null;
  vendedor?: string | null;
  metodo: string;
  valor: number;
  detalhe?: string | null;
  usuarioNome?: string | null;
  reciboNumero?: number | null;
}

interface FechamentoCx {
  id: string;
  vendedorNome?: string | null;
  fechadoEm: string;
  fechadoPorNome?: string | null;
  janelaInicio?: string | null;
  reciboNumero?: number | null;
  totais: { dinheiro: number; pix: number; deposito?: number; prazo?: number; total: number };
  qtdePagamentos: number;
  observacao?: string | null;
}

interface CaixaVendedorViewProps {
  user: { id?: string; nome?: string; role?: string; rota?: string } | any;
  showToast?: (message: string, type?: 'success' | 'error') => void;
}

// Formato BR
const fmt = (v: number) => `R$ ${Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const hora = (iso: string) => {
  const d = new Date(iso);
  return `${d.toLocaleDateString('pt-BR')} ${d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`;
};

const METODO: Record<string, { txt: string; cls: string }> = {
  DINHEIRO: { txt: 'DINHEIRO', cls: 'bg-emerald-600 text-white' },
  PIX: { txt: 'PIX', cls: 'bg-violet-600 text-white' },
  DEPOSITO: { txt: 'DEPOSITO', cls: 'bg-gray-400 text-white' },
  // BLOCO 270: entradas de A PRAZO LIQUIDADO (boleto pago / cheque descontado)
  BOLETO: { txt: 'BOLETO PAGO', cls: 'bg-amber-500 text-white' },
  CHEQUE: { txt: 'CHEQUE', cls: 'bg-teal-600 text-white' },
  A_PRAZO: { txt: 'A PRAZO', cls: 'bg-slate-600 text-white' },
};

// ---------------------------------------------------------------------------
// RECIBOS (imprimíveis em nova aba — mesmo padrão dos recibos do caixa do
// Deivid/232/234). A reimpressão é sempre a MESMA via (número sequencial do
// banco; sem a coluna, fallback determinístico pelo id).
// ---------------------------------------------------------------------------
const BASE_RECIBO_CSS = `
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

const abrirReciboHtml = (html: string, showToast?: (m: string, t?: 'success' | 'error') => void) => {
  const w = window.open('', '_blank');
  if (!w) {
    showToast?.('Libere o pop-up para imprimir o recibo.', 'error');
    return;
  }
  w.document.write(html);
  w.document.close();
};

const numRecibo = (reciboNumero?: number | null, id?: string | null): string => {
  if (reciboNumero) return String(reciboNumero).padStart(6, '0');
  const seed = String(id || '').replace(/\D/g, '');
  return (seed || '0').slice(0, 6).padStart(6, '0');
};

const CaixaVendedorView: React.FC<CaixaVendedorViewProps> = ({ user, showToast }) => {
  const perfil = String(user?.role || '').toUpperCase();
  const eGestor = perfil === 'ADMIN' || perfil === 'SECRETARIO';
  const eVendedor = perfil === 'VENDEDOR';

  const [carregando, setCarregando] = useState(true);
  const [erro, setErro] = useState<string | null>(null);

  // Filtro de vendedores (gestor) + vendedor atual do caixa
  const [vendedores, setVendedores] = useState<VendedorLista[]>([]);
  const [vendedorSel, setVendedorSel] = useState<string>(''); // '' = lista (gestor)
  const [vendedorAtual, setVendedorAtual] = useState<{ id: string; nome: string; rota?: string | null } | null>(null);

  // Caixa aberto: à vista (dinheiro/pix) + a prazo liquidado (BLOCO 270)
  const [pagamentos, setPagamentos] = useState<PagamentoCx[]>([]);
  const [totais, setTotais] = useState({ dinheiro: 0, pix: 0, prazo: 0, total: 0 });
  const [desde, setDesde] = useState<string | null>(null);
  const [atualizadoEm, setAtualizadoEm] = useState<Date | null>(null);

  // Histórico de fechamentos (recibo reimprimível)
  const [historico, setHistorico] = useState<FechamentoCx[]>([]);
  const [sqlOk, setSqlOk] = useState(true);

  // FECHAR (admin)
  const [modalFechar, setModalFechar] = useState(false);
  const [obs, setObs] = useState('');
  const [fechando, setFechando] = useState(false);

  // EXCLUIR (admin/secretario) — correção do ledger aberto
  const [excluirAlvo, setExcluirAlvo] = useState<PagamentoCx | null>(null);
  const [excluindo, setExcluindo] = useState(false);

  const noCaixa = eVendedor || !!vendedorSel;

  // -------------------------------------------------------------------------
  // CARGA: gestor na lista = visao=lista (cards com totais); caixa = vendedorId.
  // -------------------------------------------------------------------------
  const carregar = useCallback(async (silencioso = false, alvoId?: string, forcar = false) => {
    if (!silencioso) setCarregando(true);
    setErro(null);
    try {
      const modoLista = !eVendedor && !alvoId;
      const qs = modoLista ? '?visao=lista' : alvoId ? `?vendedorId=${encodeURIComponent(alvoId)}` : '';
      const res = await fetch(`/api/caixa-vendedor${qs}`, { headers: { ...authHeaders() }, ...(forcar ? { cache: 'reload' as const } : {}) });
      const d = await res.json().catch(() => null);
      if (!res.ok || !d?.ok) {
        setErro(String(d?.error || 'Nao foi possivel carregar o caixa do vendedor.'));
        if (!silencioso) setCarregando(false);
        return;
      }
      setSqlOk(d.sqlOk !== false);
      if (Array.isArray(d.vendedores)) setVendedores(d.vendedores as VendedorLista[]);

      // Primeira carga do gestor (sem vendedor escolhido): só a lista
      if (d.precisaEscolher || modoLista) {
        setVendedorAtual(null);
        if (!silencioso) setCarregando(false);
        setAtualizadoEm(new Date());
        return;
      }

      setVendedorAtual(d.vendedor || null);
      setPagamentos((d.aberto?.pagamentos as PagamentoCx[]) || []);
      setTotais(d.aberto?.totais || { dinheiro: 0, pix: 0, prazo: 0, total: 0 });
      setDesde(d.aberto?.desde || null);
      setHistorico((d.historico as FechamentoCx[]) || []);
      setAtualizadoEm(new Date());
      if (!silencioso) setCarregando(false);
    } catch {
      setErro('Sem conexao para carregar o caixa do vendedor.');
      if (!silencioso) setCarregando(false);
    }
  }, [eVendedor]);

  useEffect(() => {
    void carregar(false, eVendedor ? undefined : vendedorSel || undefined);
  }, [vendedorSel, carregar, eVendedor]);

  // "O caixa deve sempre atualizar": polling 60s + recarrega ao voltar pra aba.
  // BLOCO 248/249: pula aba em background; cache leve + max-age tornam a rodada quase gratuita.
  useEffect(() => {
    const id = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void carregar(true, eVendedor ? undefined : vendedorSel || undefined);
    }, 60_000);
    const aoVoltar = () => {
      if (document.visibilityState === 'visible') void carregar(true, eVendedor ? undefined : vendedorSel || undefined);
    };
    document.addEventListener('visibilitychange', aoVoltar);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', aoVoltar);
    };
  }, [carregar, eVendedor, vendedorSel]);

  // -------------------------------------------------------------------------
  // RECIBO 1 — individual do recebimento (por linha do caixa)
  // -------------------------------------------------------------------------
  const abrirReciboLancamento = (p: PagamentoCx) => {
    const esc = (s: unknown) => String(s ?? '').replace(/</g, '&lt;');
    const v = Number(p.valor || 0);
    const ext = valorPorExtenso(v);
    const dataBR = hora(p.criadoEm);
    const num = numRecibo(p.reciboNumero, p.id);
    const formaTxt = p.metodo === 'PIX' ? 'Pix' : p.metodo === 'BOLETO' ? 'boleto pago no banco' : p.metodo === 'CHEQUE' ? 'cheque descontado' : p.metodo === 'A_PRAZO' ? 'recebimento de venda a prazo' : 'dinheiro';
    const clienteTxt = esc(p.cliente || 'cliente avulso');
    const vendedorTxt = esc(p.vendedor || vendedorAtual?.nome || '');
    const html = `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><title>Recibo nº ${num} — Recebimento</title>
<style>${BASE_RECIBO_CSS}</style></head><body>
<div class="box">
  <div class="topo">
    <div><h1>RECIBO</h1><p style="margin:2px 0 0;font-size:12px">Recebimento — caixa do vendedor</p></div>
    <div class="num">Nº ${num}<br><span style="font-size:11px;color:#555">${esc(dataBR)}</span></div>
  </div>
  <p class="valor">R$ ${v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</p>
  <p class="ext">(${esc(ext)})</p>
  <p>Recebemos de <b>${clienteTxt}</b> a quantia acima, referente à <b>venda à vista de pronta entrega</b> recebida na hora da venda pelo vendedor <b>${vendedorTxt}</b>.</p>
  <div class="ref"><b>Forma:</b> ${esc(formaTxt)}${p.saleId ? `<br><b>Venda:</b> ${esc(String(p.saleId).slice(0, 8).toUpperCase())}` : ''}</div>
</div>
<div class="assin"><div>Quem recebeu<br><b>${vendedorTxt}</b></div><div>Quem pagou<br><b>${clienteTxt}</b></div></div>
<p class="rodape">Recibo registrado no sistema (caixa por vendedor). Reimpressão desta via é sempre a mesma do recibo nº ${num}.</p>
<script>window.onload = () => { try { window.print(); } catch (e) {} };</script>
</body></html>`;
    abrirReciboHtml(html, showToast);
  };

  // -------------------------------------------------------------------------
  // RECIBO 2 — de ENTREGA do fechamento (abre sozinho ao FECHAR; histórico
  // reimprime a MESMA via)
  // -------------------------------------------------------------------------
  const abrirReciboEntrega = (f: {
    id?: string; reciboNumero?: number | null; fechadoEm: string; janelaInicio?: string | null;
    dinheiro: number; pix: number; deposito?: number; prazo?: number; total: number; qtde?: number;
    fechadoPorNome?: string | null; vendedorNome?: string | null;
  }) => {
    const esc = (s: unknown) => String(s ?? '').replace(/</g, '&lt;');
    const num = numRecibo(f.reciboNumero, f.id);
    const v = Number(f.total || 0);
    const ext = valorPorExtenso(v);
    const fim = new Date(f.fechadoEm);
    const fimBR = `${fim.toLocaleDateString('pt-BR')} ${fim.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`;
    const ini = f.janelaInicio ? new Date(f.janelaInicio) : null;
    const iniBR = ini ? `${ini.toLocaleDateString('pt-BR')} ${ini.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}` : null;
    const periodoTxt = iniBR ? `no período de ${iniBR} até ${fimBR}` : `até ${fimBR}`;
    const recebidoPor = esc(f.fechadoPorNome || user?.nome || 'Admin');
    const quemEntregou = esc(f.vendedorNome || vendedorAtual?.nome || 'Vendedor');
    const formasTxt = [
      `Dinheiro ${fmt(Number(f.dinheiro || 0))}`,
      `Pix ${fmt(Number(f.pix || 0))}`,
      ...(Number(f.deposito || 0) > 0 ? [`Depósito ${fmt(Number(f.deposito || 0))}`] : []),
      // BLOCO 270: a prazo liquidado entra no recibo quando existiu no período
      ...(Number(f.prazo || 0) > 0 ? [`A prazo liquidado ${fmt(Number(f.prazo || 0))}`] : []),
    ].join(' · ');
    const temPrazo = Number(f.prazo || 0) > 0;
    const html = `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><title>Recibo de entrega do caixa nº ${num}</title>
<style>${BASE_RECIBO_CSS}</style></head><body>
<div class="box">
  <div class="topo">
    <div><h1>Recibo de Entrega</h1><p style="margin:2px 0 0;font-size:12px">Fechamento do caixa do vendedor</p></div>
    <div class="num">Nº ${num}<br><span style="font-size:11px;color:#555">${esc(fimBR)}</span></div>
  </div>
  <p class="valor">R$ ${v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</p>
  <p class="ext">(${esc(ext)})</p>
  <p>Recebemos de <b>${quemEntregou}</b> a quantia total acima, referente à <b>ENTREGA DO DINHEIRO DO CAIXA</b>${temPrazo ? '' : ' — vendas à vista de pronta entrega recebidas na hora, em Dinheiro e Pix'}, ${esc(periodoTxt)}. Com este fechamento, os contadores do caixa do vendedor ZERAM e o valor passa para o caixa da empresa.${temPrazo ? ' Inclui liquidações de vendas a prazo (boleto pago no banco / cheque descontado) conferidas no período.' : ''}</p>
  <div class="ref"><b>Formas recebidas:</b> ${esc(formasTxt)}<br><b>Recebimentos no período:</b> ${Number(f.qtde || 0)}</div>
</div>
<div class="assin"><div>Quem entregou<br><b>${quemEntregou}</b></div><div>Quem recebeu<br><b>${recebidoPor}</b></div></div>
<p class="rodape">Recibo gerado pelo fechamento do caixa no sistema. Reimpressão desta via é sempre a mesma do recibo nº ${num}.</p>
<script>window.onload = () => { try { window.print(); } catch (e) {} };</script>
</body></html>`;
    abrirReciboHtml(html, showToast);
  };

  // -------------------------------------------------------------------------
  // AÇÕES
  // -------------------------------------------------------------------------
  const fecharCaixa = async () => {
    if (!vendedorAtual) return;
    setFechando(true);
    try {
      const res = await fetch('/api/caixa-vendedor', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ acao: 'FECHAR', vendedorId: vendedorAtual.id, observacao: obs }),
      });
      const d = await res.json().catch(() => null);
      if (!res.ok || !d?.ok) {
        showToast?.(String(d?.error || 'Nao foi possivel fechar o caixa.'), 'error');
        return;
      }
      showToast?.(`Caixa de ${vendedorAtual.nome} fechado — ${fmt(d.fechamento?.totalGeral || 0)} entregues ao caixa da empresa. Contadores ZERADOS.`, 'success');
      setModalFechar(false);
      setObs('');
      // O RECIBO DE ENTREGA abre sozinho no fechamento
      if (d.fechamento) abrirReciboEntrega(d.fechamento);
      void carregar(true, vendedorAtual.id, true); // fresco, sem cache
    } catch {
      showToast?.('Sem conexao para fechar o caixa.', 'error');
    } finally {
      setFechando(false);
    }
  };

  const excluirLancamento = async () => {
    if (!excluirAlvo) return;
    setExcluindo(true);
    try {
      const res = await fetch('/api/caixa-vendedor', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ acao: 'EXCLUIR', id: excluirAlvo.id }),
      });
      const d = await res.json().catch(() => null);
      if (!res.ok || !d?.ok) {
        showToast?.(String(d?.error || 'Nao foi possivel excluir o registro.'), 'error');
        return;
      }
      showToast?.('Registro excluído do caixa — o valor já DESCONTA do total.', 'success');
      setExcluirAlvo(null);
      void carregar(true, eVendedor ? undefined : vendedorAtual?.id, true);
    } catch {
      showToast?.('Sem conexao para excluir o registro.', 'error');
    } finally {
      setExcluindo(false);
    }
  };

  // -------------------------------------------------------------------------
  // RENDER
  // -------------------------------------------------------------------------
  if (carregando) {
    return (
      <div className="bg-white rounded-3xl border border-gray-100 shadow-sm p-8 text-center mx-1 mt-4">
        <i className="fa-solid fa-circle-notch fa-spin text-2xl text-gray-300"></i>
        <p className="text-[9px] font-black uppercase text-gray-400 mt-3 tracking-widest">Carregando caixa...</p>
      </div>
    );
  }

  if (erro) {
    return (
      <div className="bg-rose-50 border border-rose-100 rounded-2xl p-4 mx-1 mt-4">
        <p className="text-[9px] font-bold text-rose-600 leading-relaxed uppercase">{erro}</p>
        <button onClick={() => void carregar(false, eVendedor ? undefined : vendedorSel || undefined, true)} className="mt-2 bg-rose-600 text-white px-4 py-2 rounded-xl text-[9px] font-black uppercase active:scale-95">Tentar de novo</button>
      </div>
    );
  }

  // Banner do SQL pendente (tabelas de fechamento/recibo ainda não criadas)
  const bannerSql = !sqlOk ? (
    <div className="bg-rose-50 border border-rose-100 rounded-2xl p-4 mx-1 mb-3">
      <p className="text-[9px] font-bold text-rose-600 leading-relaxed uppercase">
        Banco pendente de atualização — para FECHAR o caixa e gerar o recibo de entrega, rode o SQL do Bloco 252 no Supabase:{' '}
        <a href="/bloco252-caixa-vendedor.sql" target="_blank" rel="noreferrer" className="underline">abrir /bloco252-caixa-vendedor.sql</a> e cole no SQL Editor. A leitura do caixa já funciona.
      </p>
    </div>
  ) : null;

  // ===========================================================================
  // FILTRO DE VENDEDORES (gestor sem vendedor escolhido)
  // ===========================================================================
  if (!noCaixa) {
    const totalGeral = vendedores.reduce((a, v) => a + Number(v.abertoTotal || 0), 0);
    return (
      <div className="pt-4 pb-8">
        {bannerSql}
        <div className="px-4 flex items-center justify-between gap-3">
          <div>
            <h2 className="text-2xl font-black text-gray-800 tracking-tight">Caixa dos Vendedores</h2>
            <p className="text-[10px] text-gray-400 font-bold uppercase mt-1">
              Somente pronta entrega · à vista recebido na hora · dinheiro e pix
            </p>
            <p className="text-[8px] text-gray-300 font-bold uppercase mt-0.5">
              + vendas a prazo entrando automatico quando o boleto é pago ou o cheque desconta
            </p>
          </div>
          <button onClick={() => void carregar(true, undefined, true)} className="w-10 h-10 bg-gray-100 rounded-xl flex items-center justify-center active:scale-90 shrink-0">
            <i className="fa-solid fa-rotate-right text-gray-500 text-sm"></i>
          </button>
        </div>

        {/* Total aberto de todos os vendedores */}
        <div className="bg-white rounded-3xl p-5 border border-gray-100 shadow-md mx-1 mt-3">
          <p className="text-[8px] font-black text-gray-400 uppercase tracking-widest">Total aberto de todos os vendedores</p>
          <p className="text-4xl font-black text-gray-800 mt-1 tabular-nums leading-tight">{fmt(totalGeral)}</p>
          <p className="text-[8px] font-bold text-gray-400 uppercase mt-1.5">à vista + a prazo liquidado · {vendedores.reduce((a, v) => a + Number(v.qtdeAberta || 0), 0)} entrada(s) em aberto</p>
        </div>

        {vendedores.length === 0 ? (
          <div className="bg-white rounded-3xl border border-gray-100 shadow-sm p-8 text-center mx-1 mt-3">
            <i className="fa-solid fa-user-slash text-2xl text-gray-300"></i>
            <p className="text-[9px] font-black uppercase text-gray-400 mt-3 tracking-widest">Nenhum vendedor cadastrado</p>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 px-1 mt-3">
            {vendedores.map((v) => (
              <button
                key={v.id}
                onClick={() => setVendedorSel(v.id)}
                className="text-left bg-white rounded-3xl p-5 border border-gray-100 shadow-md active:scale-[0.98] transition-transform"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-black text-gray-800 uppercase truncate">{v.nome}</span>
                  {v.rota ? <span className="text-[8px] font-black bg-gray-100 text-gray-500 rounded-lg px-2 py-1 uppercase shrink-0">Rota {v.rota}</span> : null}
                </div>
                <div className="grid grid-cols-2 gap-2 mt-3">
                  <div className="bg-emerald-50 rounded-2xl p-3 text-center">
                    <p className="text-[8px] font-black text-emerald-500 uppercase"><i className="fa-solid fa-money-bill-wave mr-1"></i>Dinheiro</p>
                    <p className="text-base font-black text-emerald-600 mt-0.5 tabular-nums">{fmt(v.abertoDinheiro)}</p>
                  </div>
                  <div className="bg-violet-50 rounded-2xl p-3 text-center">
                    <p className="text-[8px] font-black text-violet-500 uppercase"><i className="fa-solid fa-mobile-screen mr-1"></i>Pix</p>
                    <p className="text-base font-black text-violet-600 mt-0.5 tabular-nums">{fmt(v.abertoPix)}</p>
                  </div>
                </div>
                {/* BLOCO 270: a prazo liquidado (boleto pago/cheque descontado) */}
                {Number(v.abertoPrazo || 0) > 0 && (
                  <div className="bg-amber-50 rounded-2xl p-2.5 text-center mt-2">
                    <p className="text-[8px] font-black text-amber-600 uppercase"><i className="fa-solid fa-barcode mr-1"></i>A prazo liquidado (boleto/cheque)</p>
                    <p className="text-sm font-black text-amber-700 tabular-nums">{fmt(Number(v.abertoPrazo || 0))}</p>
                  </div>
                )}
                <div className="flex items-center justify-between mt-3 pt-2 border-t border-gray-100">
                  <span className="text-[8px] font-bold text-gray-400 uppercase">{v.qtdeAberta} recebimento(s) em aberto</span>
                  <span className="text-sm font-black text-gray-800 tabular-nums">{fmt(v.abertoTotal)}</span>
                </div>
              </button>
            ))}
          </div>
        )}
        <p className="text-[8px] font-bold text-gray-300 uppercase text-center mt-4 px-4 leading-relaxed">
          Regra do caixa: à vista de PRONTA ENTREGA recebido na hora (dinheiro e pix) + vendas a prazo entrando AUTOMÁTICO quando o boleto é pago no banco ou o cheque é descontado (bloco 270). Pré-venda e depósito não entram.
        </p>
      </div>
    );
  }

  // ===========================================================================
  // CAIXA DO VENDEDOR
  // ===========================================================================
  const qtdeDinheiro = pagamentos.filter((p) => p.metodo === 'DINHEIRO').length;
  const qtdePix = pagamentos.filter((p) => p.metodo === 'PIX').length;

  return (
    <div className="pt-4 pb-8">
      {bannerSql}

      {/* Cabeçalho: nome do vendedor + voltar (gestor) + atualizar */}
      <div className="px-4 flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          {eGestor && (
            <button onClick={() => { setVendedorSel(''); setVendedorAtual(null); }} className="w-10 h-10 bg-gray-100 rounded-xl flex items-center justify-center active:scale-90 shrink-0" title="Voltar para os vendedores">
              <i className="fa-solid fa-arrow-left text-gray-500 text-sm"></i>
            </button>
          )}
          <div className="min-w-0">
            <h2 className="text-2xl font-black text-gray-800 tracking-tight truncate">Caixa — {vendedorAtual?.nome || ''}</h2>
            <p className="text-[10px] text-gray-400 font-bold uppercase mt-1">
              Período: {desde ? `desde ${hora(desde)}` : 'primeiro lançamento'}
            </p>
            <p className="text-[8px] text-gray-300 font-bold uppercase mt-0.5">
              à vista na hora + a prazo liquidado (boleto pago / cheque descontado)
            </p>
          </div>
        </div>
        <div className="shrink-0 flex flex-col items-center gap-1">
          <button onClick={() => void carregar(true, eVendedor ? undefined : vendedorSel || undefined, true)} className="w-10 h-10 bg-gray-100 rounded-xl flex items-center justify-center active:scale-90">
            <i className="fa-solid fa-rotate-right text-gray-500 text-sm"></i>
          </button>
          {atualizadoEm ? <span className="text-[7px] font-bold text-gray-300 uppercase">{hora(atualizadoEm.toISOString())}</span> : null}
        </div>
      </div>

      {/* Resumo: À VISTA | A PRAZO LIQUIDADO | TOTAL DO CAIXA */}
      <div className="px-1 mt-3">
        <div className="bg-white rounded-3xl p-5 border border-gray-100 shadow-md">
          <p className="text-[8px] font-black text-gray-400 uppercase tracking-widest">Total do caixa (à vista + a prazo liquidado)</p>
          <p className="text-4xl font-black text-gray-800 mt-1 tabular-nums leading-tight">{fmt(totais.total)}</p>
          <p className="text-[8px] font-bold text-gray-400 uppercase mt-1.5">{pagamentos.length} entrada(s) desde o último fechamento</p>
          <div className="grid grid-cols-3 gap-2 mt-4">
            <div className="bg-emerald-50 rounded-2xl p-3 text-center">
              <p className="text-[8px] font-black text-emerald-500 uppercase"><i className="fa-solid fa-money-bill-wave mr-1"></i>Dinheiro</p>
              <p className="text-sm font-black text-emerald-600 mt-0.5 tabular-nums">{fmt(totais.dinheiro)}</p>
              <p className="text-[7px] font-bold text-emerald-500/80 uppercase mt-0.5">{qtdeDinheiro} à vista</p>
            </div>
            <div className="bg-violet-50 rounded-2xl p-3 text-center">
              <p className="text-[8px] font-black text-violet-500 uppercase"><i className="fa-solid fa-mobile-screen mr-1"></i>Pix</p>
              <p className="text-sm font-black text-violet-600 mt-0.5 tabular-nums">{fmt(totais.pix)}</p>
              <p className="text-[7px] font-bold text-violet-500/80 uppercase mt-0.5">{qtdePix} à vista</p>
            </div>
            <div className="bg-amber-50 rounded-2xl p-3 text-center">
              <p className="text-[8px] font-black text-amber-600 uppercase"><i className="fa-solid fa-barcode mr-1"></i>A prazo</p>
              <p className="text-sm font-black text-amber-700 mt-0.5 tabular-nums">{fmt(totais.prazo)}</p>
              <p className="text-[7px] font-bold text-amber-500/80 uppercase mt-0.5">boleto/cheque</p>
            </div>
          </div>
        </div>
      </div>

      {/* FECHAR CAIXA (só admin) */}
      {perfil === 'ADMIN' && (
        <div className="px-4 mt-3">
          <button
            onClick={() => setModalFechar(true)}
            disabled={totais.total <= 0}
            className={`w-full inline-flex items-center justify-center gap-2 font-black py-4 rounded-2xl uppercase text-[10px] tracking-widest transition-all ${totais.total > 0 ? 'bg-gray-900 text-white shadow-lg active:scale-95' : 'bg-gray-100 text-gray-400 cursor-not-allowed'}`}
          >
            <i className="fa-solid fa-lock"></i>
            {totais.total > 0 ? `Fechar caixa e gerar recibo · ${fmt(totais.total)}` : 'Caixa zerado — nada a fechar'}
          </button>
        </div>
      )}

      {/* Lista das entradas do período */}
      <div className="bg-white rounded-3xl border border-gray-100 shadow-sm overflow-hidden mx-1 mt-4">
        <div className="px-5 py-3 border-b border-gray-100 flex items-center justify-between">
          <p className="text-[9px] font-black text-gray-700 uppercase"><i className="fa-solid fa-list mr-1.5 text-gray-400"></i>Entradas do período — à vista + a prazo liquidado</p>
          <span className="text-[8px] font-bold text-gray-300 uppercase">toque na linha = recibo</span>
        </div>
        {pagamentos.length === 0 ? (
          <div className="p-8 text-center">
            <i className="fa-solid fa-box-open text-2xl text-gray-300"></i>
            <p className="text-[9px] font-black uppercase text-gray-400 mt-3 tracking-widest">Nenhuma entrada no período — caixa zerado</p>
            <p className="text-[8px] font-bold text-gray-300 uppercase mt-1">à vista de pronta entrega (dinheiro/pix) e a prazo liquidado (boleto pago/cheque) entram aqui automaticamente</p>
          </div>
        ) : (
          <ul className="divide-y divide-gray-100 max-h-96 overflow-y-auto">
            {pagamentos.map((p) => {
              const m = METODO[String(p.metodo || '').toUpperCase()] || { txt: p.metodo, cls: 'bg-gray-400 text-white' };
              return (
                <li key={p.id} className="flex items-center gap-3 px-4 py-3 hover:bg-gray-50">
                  <button onClick={() => abrirReciboLancamento(p)} className="flex-1 min-w-0 text-left">
                    <div className="flex items-center gap-2">
                      <span className={`text-[8px] font-black rounded-lg px-2 py-1 uppercase ${m.cls}`}>{m.txt}</span>
                      {p.cliente && <span className="text-[9px] font-black text-gray-700 uppercase break-words">{p.cliente}</span>}
                    </div>
                    <p className="text-[8px] text-gray-400 font-semibold mt-0.5 break-words">
                      {hora(p.criadoEm)} · recibo nº {numRecibo(p.reciboNumero, p.id)}
                    </p>
                  </button>
                  <span className="text-sm font-black text-gray-800 whitespace-nowrap tabular-nums">{fmt(p.valor)}</span>
                  {eGestor && (
                    <button onClick={() => setExcluirAlvo(p)} className="w-8 h-8 bg-gray-50 rounded-xl flex items-center justify-center active:scale-90 shrink-0" title="Excluir lançamento (correção)">
                      <i className="fa-solid fa-trash-can text-gray-300 text-xs"></i>
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* Histórico de fechamentos (recibo reimprimível) */}
      <div className="bg-white rounded-3xl border border-gray-100 shadow-sm overflow-hidden mx-1 mt-4">
        <div className="px-5 py-3 border-b border-gray-100">
          <p className="text-[9px] font-black text-gray-700 uppercase"><i className="fa-solid fa-clock-rotate-left mr-1.5 text-gray-400"></i>Fechamentos anteriores</p>
        </div>
        {historico.length === 0 ? (
          <p className="p-6 text-center text-[9px] font-black uppercase text-gray-300 tracking-widest">Nenhum fechamento ainda</p>
        ) : (
          <ul className="divide-y divide-gray-100 max-h-80 overflow-y-auto">
            {historico.map((f) => (
              <li key={f.id} className="flex items-center gap-3 px-4 py-3">
                <div className="flex-1 min-w-0">
                  <p className="text-[10px] font-black text-gray-800 uppercase">
                    Recibo nº {numRecibo(f.reciboNumero, f.id)} · <span className="tabular-nums">{fmt(f.totais?.total || 0)}</span>
                  </p>
                  <p className="text-[8px] text-gray-400 font-bold uppercase mt-0.5 break-words">
                    {hora(f.fechadoEm)} · {f.qtdePagamentos} recebimento(s) · fechado por {f.fechadoPorNome || 'admin'}
                    {Number(f.totais?.deposito || 0) > 0 ? ` · incluía depósito ${fmt(Number(f.totais?.deposito || 0))}` : ''}
                  </p>
                </div>
                <button onClick={() => abrirReciboEntrega({
                  id: f.id,
                  reciboNumero: f.reciboNumero,
                  fechadoEm: f.fechadoEm,
                  janelaInicio: f.janelaInicio,
                  dinheiro: f.totais?.dinheiro || 0,
                  pix: f.totais?.pix || 0,
                  deposito: f.totais?.deposito || 0,
                  prazo: Number(f.totais?.prazo || 0),
                  total: f.totais?.total || 0,
                  qtde: f.qtdePagamentos,
                  fechadoPorNome: f.fechadoPorNome,
                  vendedorNome: f.vendedorNome || vendedorAtual?.nome,
                })} className="w-10 h-10 bg-gray-100 rounded-xl flex items-center justify-center active:scale-90 shrink-0" title="Reimprimir recibo de entrega">
                  <i className="fa-solid fa-print text-gray-500 text-sm"></i>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Modal FECHAR (admin) */}
      {modalFechar && vendedorAtual && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/40 p-3">
          <div className="bg-white rounded-3xl w-full max-w-md p-6 shadow-2xl">
            <h3 className="text-lg font-black text-gray-800 tracking-tight">Fechar caixa de {vendedorAtual.nome}?</h3>
            <p className="text-[9px] font-bold text-gray-400 uppercase mt-1 leading-relaxed">
              O dinheiro à vista do período é ENTREGADO ao caixa da empresa, os contadores ZERAM e o RECIBO DE ENTREGA abre sozinho.
            </p>
            <div className="bg-gray-50 rounded-2xl p-4 mt-4 text-sm">
              <div className="flex justify-between py-1">
                <span className="text-[9px] font-black text-emerald-500 uppercase"><i className="fa-solid fa-money-bill-wave mr-1"></i>Dinheiro</span>
                <b className="text-sm font-black text-emerald-600 tabular-nums">{fmt(totais.dinheiro)}</b>
              </div>
              <div className="flex justify-between py-1">
                <span className="text-[9px] font-black text-violet-500 uppercase"><i className="fa-solid fa-mobile-screen mr-1"></i>Pix</span>
                <b className="text-sm font-black text-violet-600 tabular-nums">{fmt(totais.pix)}</b>
              </div>
              {Number(totais.prazo || 0) > 0 && (
                <div className="flex justify-between py-1">
                  <span className="text-[9px] font-black text-amber-600 uppercase"><i className="fa-solid fa-barcode mr-1"></i>A prazo liquidado</span>
                  <b className="text-sm font-black text-amber-700 tabular-nums">{fmt(totais.prazo)}</b>
                </div>
              )}
              <div className="flex justify-between pt-2 mt-2 border-t border-gray-200">
                <span className="text-[9px] font-black text-gray-700 uppercase">Total do fechamento</span>
                <b className="text-base font-black text-gray-900 tabular-nums">{fmt(totais.total)}</b>
              </div>
            </div>
            <input
              value={obs}
              onChange={(e) => setObs(e.target.value)}
              placeholder="Observação (opcional)"
              className="w-full mt-3 rounded-2xl border border-gray-200 px-4 py-3 text-sm font-semibold text-gray-700 focus:outline-none focus:ring-2 focus:ring-gray-300"
            />
            <div className="flex gap-2 mt-4">
              <button onClick={() => { setModalFechar(false); setObs(''); }} disabled={fechando} className="flex-1 bg-gray-100 text-gray-500 font-black py-3.5 rounded-2xl uppercase text-[10px] tracking-widest active:scale-95">Não, voltar</button>
              <button onClick={fecharCaixa} disabled={fechando} className="flex-1 bg-gray-900 text-white font-black py-3.5 rounded-2xl uppercase text-[10px] tracking-widest shadow-lg active:scale-95">
                {fechando ? 'Fechando...' : 'Fechar e gerar recibo'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal EXCLUIR (correção do lançamento) */}
      {excluirAlvo && (
        <ConfirmModal
          title="Excluir lançamento do caixa?"
          message={`${excluirAlvo.cliente || 'Cliente avulso'} — ${fmt(excluirAlvo.valor)} (${METODO[excluirAlvo.metodo]?.txt || excluirAlvo.metodo}). A venda não é tocada; só sai do caixa.`}
          confirmLabel="Excluir"
          cancelLabel="Cancelar"
          type="danger"
          icon="fa-solid fa-trash"
          onConfirm={excluirLancamento}
          onCancel={() => setExcluirAlvo(null)}
        />
      )}
    </div>
  );
};

export default CaixaVendedorView;
