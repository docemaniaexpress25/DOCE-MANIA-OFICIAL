'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { authHeaders } from '@/services/userService';
import ConfirmModal from '@/components/doce/ConfirmModal';
import { ArrowLeft, Banknote, Lock, Printer, Receipt, RefreshCw, Smartphone, Trash2 } from 'lucide-react';
// BLOCO 246/251: valor por extenso dos recibos (mesmo padrão do caixa do Deivid)
import { valorPorExtenso } from '@/lib/extenso';

/**
 * BLOCO 251 — CAIXA POR VENDEDOR SIMPLES (regra final do dono, 29/11/2026):
 *   "eu quero um caixa simples fechado de periodo a periodo pelo admin,
 *    onde ele tera o filtro de vendedores e clicando em cima do vendedor
 *    vera seu caixa em dinheiro e pix, quando o admin fechar o caixa gera
 *    um recibo e assim o caixa zera! VENDA A PRAZO NAO ENTRAM nesse sistema!
 *    APENAS VENDAS A VISTA FEITA NA PRONTA ENTREGA porque vendas na
 *    pre-venda fecha caixa na pre-venda!"
 *
 * TELA SIMPLES, só o essencial:
 *   - ADMIN/SECRETARIO: FILTRO DE VENDEDORES (cards com o total aberto de
 *     cada um) -> clique -> CAIXA do vendedor em DINHEIRO e PIX.
 *   - VENDEDOR logado: vê o próprio caixa direto (sem fechar).
 *   - FECHAR (só admin): recibo de ENTREGA numerado abre sozinho e o caixa
 *     ZERA (novo período começa vazio).
 *   - Cada lançamento tem RECIBO individual (clique na linha).
 *   - Histórico de fechamentos com reimpressão da mesma via.
 *   - VENDA A PRAZO NÃO EXISTE aqui; pré-venda também não (fecha lá).
 *
 * SQL pendente (251): banner amigável apontando /bloco251-caixa-vendedor.sql.
 */

interface VendedorLista {
  id: string;
  nome: string;
  rota?: string | null;
  abertoDinheiro: number;
  abertoPix: number;
  abertoDeposito: number;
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
  totais: { dinheiro: number; pix: number; deposito: number; total: number };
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
  DINHEIRO: { txt: 'Dinheiro', cls: 'bg-emerald-600 text-white' },
  PIX: { txt: 'Pix', cls: 'bg-violet-600 text-white' },
  DEPOSITO: { txt: 'Depósito', cls: 'bg-slate-600 text-white' },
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

  // Caixa aberto (só à vista — regra 251)
  const [pagamentos, setPagamentos] = useState<PagamentoCx[]>([]);
  const [totais, setTotais] = useState({ dinheiro: 0, pix: 0, deposito: 0, total: 0 });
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
      setTotais(d.aberto?.totais || { dinheiro: 0, pix: 0, deposito: 0, total: 0 });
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
    const formaTxt = p.metodo === 'PIX' ? 'Pix' : p.metodo === 'DEPOSITO' ? 'Depósito' : 'em dinheiro';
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
  <p>Recebemos de <b>${clienteTxt}</b> a quantia acima, referente à <b>venda à vista de pronta entrega</b> recebida pelo vendedor <b>${vendedorTxt}</b>.</p>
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
    dinheiro: number; pix: number; deposito?: number; total: number; qtde?: number;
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
    ].join(' · ');
    const html = `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><title>Recibo de entrega do caixa nº ${num}</title>
<style>${BASE_RECIBO_CSS}</style></head><body>
<div class="box">
  <div class="topo">
    <div><h1>Recibo de Entrega</h1><p style="margin:2px 0 0;font-size:12px">Fechamento do caixa do vendedor</p></div>
    <div class="num">Nº ${num}<br><span style="font-size:11px;color:#555">${esc(fimBR)}</span></div>
  </div>
  <p class="valor">R$ ${v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</p>
  <p class="ext">(${esc(ext)})</p>
  <p>Recebemos de <b>${quemEntregou}</b> a quantia total acima, referente à <b>ENTREGA DO DINHEIRO DO CAIXA</b> — recebimentos à vista de pronta entrega em Dinheiro e Pix ${esc(periodoTxt)}. Com este fechamento, os contadores do caixa do vendedor ZERAM e o valor passa para o caixa da empresa.</p>
  <div class="ref"><b>Formas recebidas:</b> ${esc(formasTxt)}<br><b>Recebimentos à vista:</b> ${Number(f.qtde || 0)}</div>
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
      showToast?.('Registro excluído do caixa (a venda não é tocada).', 'success');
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
      <div className="flex flex-col items-center justify-center py-20 gap-3 text-slate-500">
        <RefreshCw className="w-6 h-6 animate-spin" />
        <p className="text-sm">Carregando caixa...</p>
      </div>
    );
  }

  if (erro) {
    return (
      <div className="max-w-lg mx-auto mt-10 bg-red-50 border border-red-200 rounded-xl p-6 text-center">
        <p className="text-red-700 text-sm font-medium">{erro}</p>
        <button onClick={() => void carregar(false, eVendedor ? undefined : vendedorSel || undefined, true)} className="mt-4 text-sm text-red-700 underline">Tentar novamente</button>
      </div>
    );
  }

  // Banner do SQL pendente (tabelas de fechamento/recibo ainda não criadas)
  const bannerSql = !sqlOk ? (
    <div className="mb-4 bg-amber-50 border border-amber-300 rounded-xl p-4 text-sm text-amber-800">
      <p className="font-semibold mb-1">Banco pendente de atualização</p>
      <p>Para FECHAR o caixa e gerar o recibo de entrega, rode o SQL do Bloco 251 no Supabase: <a href="/bloco251-caixa-vendedor.sql" target="_blank" rel="noreferrer" className="underline font-medium">abrir /bloco251-caixa-vendedor.sql</a> e cole no SQL Editor. A leitura do caixa já funciona.</p>
    </div>
  ) : null;

  // ===========================================================================
  // FILTRO DE VENDEDORES (gestor sem vendedor escolhido)
  // ===========================================================================
  if (!noCaixa) {
    const totalGeral = vendedores.reduce((a, v) => a + Number(v.abertoTotal || 0), 0);
    return (
      <div className="p-4 max-w-3xl mx-auto">
        {bannerSql}
        <div className="mb-1 flex items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-slate-800">Caixa dos Vendedores</h2>
            <p className="text-xs text-slate-500">À vista da pronta entrega (dinheiro e pix) desde o último fechamento · toque no vendedor para abrir o caixa</p>
          </div>
          <button onClick={() => void carregar(true, undefined, true)} className="p-2 rounded-lg hover:bg-slate-100 text-slate-500" title="Atualizar">
            <RefreshCw className="w-4 h-4" />
          </button>
        </div>
        <p className="text-xs text-slate-500 mb-4">Total aberto de todos os vendedores: <b className="text-slate-700">{fmt(totalGeral)}</b></p>

        {vendedores.length === 0 ? (
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-8 text-center text-sm text-slate-500">
            Nenhum vendedor cadastrado.
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {vendedores.map((v) => (
              <button
                key={v.id}
                onClick={() => setVendedorSel(v.id)}
                className="text-left bg-white border border-slate-200 rounded-xl p-4 hover:border-slate-400 hover:shadow-sm transition active:scale-[0.99]"
              >
                <div className="flex items-center justify-between gap-2 mb-2">
                  <span className="font-bold text-slate-800 text-sm truncate">{v.nome}</span>
                  {v.rota ? <span className="text-[10px] font-semibold bg-slate-100 text-slate-600 rounded px-1.5 py-0.5">ROTA {v.rota}</span> : null}
                </div>
                <div className="flex items-center gap-3 text-xs mb-2">
                  <span className="inline-flex items-center gap-1 text-emerald-700 font-medium"><Banknote className="w-3.5 h-3.5" /> {fmt(v.abertoDinheiro)}</span>
                  <span className="inline-flex items-center gap-1 text-violet-700 font-medium"><Smartphone className="w-3.5 h-3.5" /> {fmt(v.abertoPix)}</span>
                </div>
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-500">{v.qtdeAberta} recebimento(s) em aberto</span>
                  <span className="font-bold text-slate-800">{fmt(v.abertoTotal)}</span>
                </div>
              </button>
            ))}
          </div>
        )}
        <p className="text-[11px] text-slate-400 mt-4 text-center">Venda a prazo e pré-venda não entram neste caixa (o dinheiro da pré-venda é conferido no fechamento da pré-venda).</p>
      </div>
    );
  }

  // ===========================================================================
  // CAIXA DO VENDEDOR
  // ===========================================================================
  const qtdeDinheiro = pagamentos.filter((p) => p.metodo === 'DINHEIRO').length;
  const qtdePix = pagamentos.filter((p) => p.metodo === 'PIX').length;
  const qtdeDeposito = pagamentos.filter((p) => p.metodo === 'DEPOSITO').length;

  return (
    <div className="p-4 max-w-3xl mx-auto">
      {bannerSql}

      {/* Cabeçalho: nome do vendedor + voltar (gestor) + atualizar */}
      <div className="flex items-center justify-between gap-3 mb-4">
        <div className="flex items-center gap-3 min-w-0">
          {eGestor && (
            <button onClick={() => { setVendedorSel(''); setVendedorAtual(null); }} className="p-2 rounded-lg hover:bg-slate-100 text-slate-500 shrink-0" title="Voltar para os vendedores">
              <ArrowLeft className="w-4 h-4" />
            </button>
          )}
          <div className="min-w-0">
            <h2 className="text-lg font-bold text-slate-800 truncate">Caixa — {vendedorAtual?.nome || ''}</h2>
            <p className="text-xs text-slate-500">
              Período: {desde ? `desde ${hora(desde)}` : 'primeiro lançamento'}
              {atualizadoEm ? ` · atualizado ${hora(atualizadoEm.toISOString())}` : ''}
            </p>
          </div>
        </div>
        <button onClick={() => void carregar(true, eVendedor ? undefined : vendedorSel || undefined, true)} className="p-2 rounded-lg hover:bg-slate-100 text-slate-500 shrink-0" title="Atualizar">
          <RefreshCw className="w-4 h-4" />
        </button>
      </div>

      {/* Resumo: DINHEIRO | PIX | (+ Depósito) e TOTAL A ENTREGAR */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-4">
        <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-4">
          <p className="text-[11px] font-semibold text-emerald-700 uppercase tracking-wide mb-1">Dinheiro</p>
          <p className="text-xl font-bold text-emerald-800">{fmt(totais.dinheiro)}</p>
          <p className="text-[11px] text-emerald-600 mt-1">{qtdeDinheiro} recebimento(s)</p>
        </div>
        <div className="bg-violet-50 border border-violet-200 rounded-xl p-4">
          <p className="text-[11px] font-semibold text-violet-700 uppercase tracking-wide mb-1">Pix</p>
          <p className="text-xl font-bold text-violet-800">{fmt(totais.pix)}</p>
          <p className="text-[11px] text-violet-600 mt-1">{qtdePix} recebimento(s)</p>
        </div>
        {totais.deposito > 0 && (
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-4">
            <p className="text-[11px] font-semibold text-slate-600 uppercase tracking-wide mb-1">Depósito</p>
            <p className="text-xl font-bold text-slate-800">{fmt(totais.deposito)}</p>
            <p className="text-[11px] text-slate-500 mt-1">{qtdeDeposito} recebimento(s)</p>
          </div>
        )}
        <div className="bg-slate-800 rounded-xl p-4 col-span-2 sm:col-span-1">
          <p className="text-[11px] font-semibold text-slate-300 uppercase tracking-wide mb-1">Total a entregar</p>
          <p className="text-xl font-bold text-white">{fmt(totais.total)}</p>
          <p className="text-[11px] text-slate-300 mt-1">{pagamentos.length} lançamento(s)</p>
        </div>
      </div>

      {/* FECHAR CAIXA (só admin) */}
      {perfil === 'ADMIN' && (
        <button
          onClick={() => setModalFechar(true)}
          disabled={totais.total <= 0}
          className="w-full mb-6 inline-flex items-center justify-center gap-2 rounded-xl bg-slate-800 text-white font-semibold py-3 disabled:opacity-40 disabled:cursor-not-allowed hover:bg-slate-900 transition"
        >
          <Lock className="w-4 h-4" />
          {totais.total > 0 ? `Fechar caixa e gerar recibo (${fmt(totais.total)})` : 'Caixa zerado — nada a fechar'}
        </button>
      )}

      {/* Lista das entradas do período */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden mb-6">
        <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between">
          <h3 className="text-sm font-bold text-slate-700">Entradas do período</h3>
          <span className="text-[11px] text-slate-400">toque na linha para o recibo</span>
        </div>
        {pagamentos.length === 0 ? (
          <div className="p-8 text-center">
            <Receipt className="w-8 h-8 text-slate-300 mx-auto mb-2" />
            <p className="text-sm text-slate-500">Nenhuma entrada no período — caixa zerado.</p>
            <p className="text-[11px] text-slate-400 mt-1">Vendas à vista de pronta entrega pagas em dinheiro ou pix entram aqui automaticamente.</p>
          </div>
        ) : (
          <ul className="divide-y divide-slate-100 max-h-96 overflow-y-auto">
            {pagamentos.map((p) => {
              const m = METODO[String(p.metodo || '').toUpperCase()] || { txt: p.metodo, cls: 'bg-slate-400 text-white' };
              return (
                <li key={p.id} className="flex items-center gap-3 px-4 py-3 hover:bg-slate-50">
                  <button onClick={() => abrirReciboLancamento(p)} className="flex-1 min-w-0 text-left">
                    <div className="flex items-center gap-2">
                      <span className={`text-[10px] font-bold rounded px-1.5 py-0.5 ${m.cls}`}>{m.txt}</span>
                      <span className="text-sm font-semibold text-slate-800 truncate">{p.cliente || 'Cliente avulso'}</span>
                    </div>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      {hora(p.criadoEm)} · recibo nº {numRecibo(p.reciboNumero, p.id)}
                    </p>
                  </button>
                  <span className="text-sm font-bold text-slate-800 whitespace-nowrap">{fmt(p.valor)}</span>
                  {eGestor && (
                    <button onClick={() => setExcluirAlvo(p)} className="p-1.5 rounded-lg hover:bg-red-50 text-slate-300 hover:text-red-500 shrink-0" title="Excluir lançamento (correção)">
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* Histórico de fechamentos (recibo reimprimível) */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-100">
          <h3 className="text-sm font-bold text-slate-700">Fechamentos anteriores</h3>
        </div>
        {historico.length === 0 ? (
          <p className="p-6 text-center text-sm text-slate-400">Nenhum fechamento ainda.</p>
        ) : (
          <ul className="divide-y divide-slate-100 max-h-80 overflow-y-auto">
            {historico.map((f) => (
              <li key={f.id} className="flex items-center gap-3 px-4 py-3">
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-semibold text-slate-800">
                    Recibo nº {numRecibo(f.reciboNumero, f.id)} · {fmt(f.totais?.total || 0)}
                  </p>
                  <p className="text-[11px] text-slate-500">
                    {hora(f.fechadoEm)} · {f.qtdePagamentos} recebimento(s) · fechado por {f.fechadoPorNome || 'admin'}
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
                  total: f.totais?.total || 0,
                  qtde: f.qtdePagamentos,
                  fechadoPorNome: f.fechadoPorNome,
                  vendedorNome: f.vendedorNome || vendedorAtual?.nome,
                })} className="p-2 rounded-lg hover:bg-slate-100 text-slate-500 shrink-0" title="Reimprimir recibo de entrega">
                  <Printer className="w-4 h-4" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Modal FECHAR (admin) */}
      {modalFechar && vendedorAtual && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="bg-white rounded-2xl w-full max-w-md p-6">
            <h3 className="text-base font-bold text-slate-800 mb-1">Fechar caixa de {vendedorAtual.nome}?</h3>
            <p className="text-xs text-slate-500 mb-4">O dinheiro à vista do período é ENTREGADO ao caixa da empresa, os contadores ZERAM e o RECIBO DE ENTREGA abre sozinho.</p>
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 mb-4 text-sm">
              <div className="flex justify-between py-0.5"><span className="text-slate-500">Dinheiro</span><b className="text-emerald-700">{fmt(totais.dinheiro)}</b></div>
              <div className="flex justify-between py-0.5"><span className="text-slate-500">Pix</span><b className="text-violet-700">{fmt(totais.pix)}</b></div>
              {totais.deposito > 0 && <div className="flex justify-between py-0.5"><span className="text-slate-500">Depósito</span><b className="text-slate-700">{fmt(totais.deposito)}</b></div>}
              <div className="flex justify-between pt-2 mt-2 border-t border-slate-200"><span className="font-semibold text-slate-700">Total a entregar</span><b className="text-slate-900">{fmt(totais.total)}</b></div>
            </div>
            <input
              value={obs}
              onChange={(e) => setObs(e.target.value)}
              placeholder="Observação (opcional)"
              className="w-full mb-4 rounded-lg border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-slate-400"
            />
            <div className="flex gap-2 justify-end">
              <button onClick={() => { setModalFechar(false); setObs(''); }} className="px-4 py-2 rounded-lg text-sm text-slate-600 hover:bg-slate-100">Cancelar</button>
              <button onClick={fecharCaixa} disabled={fechando} className="px-4 py-2 rounded-lg text-sm font-semibold bg-slate-800 text-white hover:bg-slate-900 disabled:opacity-50">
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
